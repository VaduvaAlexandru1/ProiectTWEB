import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { setupTestDb, teardownTestDb, startServer, createUser, createEvent, newKey } from '../helpers.js';
import { Roles, Reservation, Ticket, Payment, AuditLog } from '../../src/models/index.js';
import { paymentGateway } from '../../src/integrations/paymentGateway.js';
import { sweepExpiredHolds } from '../../src/services/reservationService.js';
import { reconcilePayments } from '../../src/services/paymentService.js';

let storage;
let srv;
let api;
let organizer;
let alice;

beforeAll(async () => {
  storage = await setupTestDb('payments');
  srv = startServer();
  api = srv.api;
  organizer = await createUser(Roles.ORGANIZER);
  alice = await createUser(Roles.USER);
});

afterAll(async () => {
  await srv.close();
  await teardownTestDb(storage);
});

beforeEach(() => paymentGateway.reset());

async function newHold(quantity = 1) {
  const event = await createEvent(organizer.user.id, { priceCents: 2500 });
  const res = await api
    .post(`/api/events/${event.id}/reservations`)
    .set(alice.auth)
    .set('Idempotency-Key', newKey())
    .send({ quantity });
  return res.body.reservation.id;
}
const confirm = (id) => api.post(`/api/reservations/${id}/confirm`).set(alice.auth);
const cancel = (id) => api.post(`/api/reservations/${id}/cancel`).set(alice.auth);
const paymentOf = (reservationId) => Payment.findOne({ where: { reservationId } });
const chargeOf = (reservationId) => paymentGateway.getChargeByKey(`reservation-${reservationId}`);
const auditOf = async (reservationId) => {
  const logs = await AuditLog.findAll({
    where: { entityType: 'Payment', entityId: (await paymentOf(reservationId)).id },
    order: [['id', 'ASC']],
  });
  return logs.map((l) => l.action);
};

async function expire(reservationId) {
  await Reservation.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: reservationId } });
  await sweepExpiredHolds();
}

describe('payment record', () => {
  it('follows the reservation: SUCCEEDED on confirm, REFUNDED on cancel', async () => {
    const id = await newHold(2);
    expect(await paymentOf(id)).toBeNull();

    const { body } = await confirm(id);
    expect(await paymentOf(id)).toMatchObject({
      status: 'SUCCEEDED',
      amountCents: 5000,
      externalRef: body.reservation.paymentRef,
    });

    await cancel(id);
    expect((await paymentOf(id)).status).toBe('REFUNDED');
    expect(await auditOf(id)).toEqual(['PAYMENT_SUCCEEDED', 'PAYMENT_REFUNDED']);
  });

  it('10 parallel confirms leave one payment, charged once', async () => {
    const id = await newHold();
    await Promise.all(Array.from({ length: 10 }, () => confirm(id)));
    expect(await Payment.count({ where: { reservationId: id } })).toBe(1);
    expect((await paymentOf(id)).status).toBe('SUCCEEDED');
    expect(chargeOf(id).status).toBe('SUCCEEDED');
  });

  it('the database refuses a second payment for the same reservation', async () => {
    const id = await newHold();
    await confirm(id);
    await expect(Payment.create({ reservationId: id, amountCents: 1 })).rejects.toThrow();
  });
});

describe('provider failures keep the reservation HELD and can be retried', () => {
  it.each([
    ['decline', 402, 'PAYMENT_DECLINED', 'FAILED'],
    ['error', 502, 'PAYMENT_UNAVAILABLE', 'PENDING'],
    ['timeout', 504, 'PAYMENT_TIMEOUT', 'PENDING'],
    ['lost-response', 504, 'PAYMENT_TIMEOUT', 'PENDING'],
  ])('%s -> %i %s, payment %s', async (mode, httpStatus, code, paymentStatus) => {
    const id = await newHold();
    paymentGateway.configure({ mode, timeoutMs: 50 });

    const failed = await confirm(id);
    expect(failed.status).toBe(httpStatus);
    expect(failed.body.error.code).toBe(code);
    expect((await Reservation.findByPk(id)).status).toBe('HELD');
    expect(await Ticket.count({ where: { reservationId: id } })).toBe(0);
    expect(await paymentOf(id)).toMatchObject({ status: paymentStatus, failureCode: code });

    paymentGateway.configure({ mode: 'success' });
    expect((await confirm(id)).status).toBe(200);
    expect(await paymentOf(id)).toMatchObject({ status: 'SUCCEEDED', failureCode: null });
    expect(await auditOf(id)).toEqual(['PAYMENT_FAILED', 'PAYMENT_SUCCEEDED']);
  });

  it('retrying after a lost response reuses the first charge instead of charging again', async () => {
    const id = await newHold();
    paymentGateway.configure({ mode: 'lost-response', timeoutMs: 50 });
    await confirm(id);
    const { ref } = chargeOf(id);

    paymentGateway.configure({ mode: 'success' });
    expect((await confirm(id)).body.reservation.paymentRef).toBe(ref);
  });
});

describe('reconciliation', () => {
  it('refunds a charge whose answer was lost, if the hold then expired', async () => {
    const id = await newHold();
    paymentGateway.configure({ mode: 'lost-response', timeoutMs: 50 });
    expect((await confirm(id)).status).toBe(504);
    await expire(id);
    expect(chargeOf(id).status).toBe('SUCCEEDED'); // money taken, no ticket

    expect(await reconcilePayments()).toBe(1);
    expect(chargeOf(id).status).toBe('REFUNDED');
    expect((await paymentOf(id)).status).toBe('REFUNDED');
    expect(await reconcilePayments()).toBe(0); // nothing left to do
  });

  it('marks the payment FAILED if the provider never received it', async () => {
    const id = await newHold();
    paymentGateway.configure({ mode: 'timeout', timeoutMs: 50 });
    await confirm(id);
    await cancel(id);

    paymentGateway.configure({ mode: 'success' });
    expect(await reconcilePayments()).toBe(1);
    expect((await paymentOf(id)).status).toBe('FAILED');
  });

  it('cancelling works while the provider is down; the refund is retried later', async () => {
    const id = await newHold();
    await confirm(id);
    paymentGateway.configure({ mode: 'error' });

    expect((await cancel(id)).body.reservation.status).toBe('CANCELLED');
    expect((await paymentOf(id)).status).toBe('SUCCEEDED');
    expect(await reconcilePayments()).toBe(0); // still down

    paymentGateway.configure({ mode: 'success' });
    expect(await reconcilePayments()).toBe(1);
    expect((await paymentOf(id)).status).toBe('REFUNDED');
  });

  it('leaves alone payments that can still be confirmed and recently touched ones', async () => {
    const id = await newHold();
    paymentGateway.configure({ mode: 'lost-response', timeoutMs: 50 });
    await confirm(id);
    paymentGateway.configure({ mode: 'success' });
    expect(await reconcilePayments()).toBe(0); // reservation is still HELD

    await expire(id);
    expect(await reconcilePayments({ before: new Date(Date.now() - 60_000) })).toBe(0); // too recent
    expect(chargeOf(id).status).toBe('SUCCEEDED');
    expect(await reconcilePayments()).toBe(1);
  });
});
