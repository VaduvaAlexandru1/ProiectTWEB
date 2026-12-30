import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  setupTestDb,
  teardownTestDb,
  startServer,
  createUser,
  createEvent,
  newKey,
} from '../helpers.js';
import { Roles, Event, EventStatus, Reservation, Ticket, AuditLog, db } from '../../src/models/index.js';
import { paymentGateway } from '../../src/integrations/paymentGateway.js';
import { sweepExpiredHolds } from '../../src/services/reservationService.js';

let storage;
let srv;
let api;
let organizer;
let alice;
let bob;
let admin;

beforeAll(async () => {
  storage = await setupTestDb('reservations');
  srv = startServer();
  api = srv.api;
  organizer = await createUser(Roles.ORGANIZER);
  alice = await createUser(Roles.USER);
  bob = await createUser(Roles.USER);
  admin = await createUser(Roles.ADMIN);
});

afterAll(async () => {
  await srv.close();
  await teardownTestDb(storage);
});

beforeEach(() => paymentGateway.reset());

const hold = (who, eventId, body = {}, key = newKey()) =>
  api.post(`/api/events/${eventId}/reservations`).set(who.auth).set('Idempotency-Key', key).send(body);

const confirm = (who, id) => api.post(`/api/reservations/${id}/confirm`).set(who.auth);
const cancel = (who, id) => api.post(`/api/reservations/${id}/cancel`).set(who.auth);

async function seats(eventId) {
  return (await Event.findByPk(eventId)).seatsAvailable;
}

async function expireNow(reservationId) {
  // Simulate the passage of time by moving expiresAt into the past.
  await Reservation.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: reservationId } });
}

describe('happy path: hold -> confirm -> tickets', () => {
  it('holds seats, confirms with payment and issues one ticket per seat', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 10, priceCents: 2500 });

    const held = await hold(alice, event.id, { quantity: 3 });
    expect(held.status).toBe(201);
    expect(held.headers['idempotent-replayed']).toBe('false');
    expect(held.body.reservation).toMatchObject({ status: 'HELD', quantity: 3, eventId: event.id });
    expect(new Date(held.body.reservation.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(await seats(event.id)).toBe(7);

    const confirmed = await confirm(alice, held.body.reservation.id);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.reservation.status).toBe('CONFIRMED');
    expect(confirmed.body.reservation.paymentRef).toMatch(/^pay_/);
    expect(confirmed.body.reservation.tickets).toHaveLength(3);
    expect(confirmed.body.reservation.tickets.map((t) => t.seq)).toEqual([1, 2, 3]);
    expect(new Set(confirmed.body.reservation.tickets.map((t) => t.code)).size).toBe(3);
    expect(await seats(event.id)).toBe(7);

    const charge = paymentGateway.getCharge(confirmed.body.reservation.paymentRef);
    expect(charge).toMatchObject({ amountCents: 7500, status: 'SUCCEEDED' });
  });

  it('defaults quantity to 1', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 2 });
    const res = await hold(alice, event.id);
    expect(res.status).toBe(201);
    expect(res.body.reservation.quantity).toBe(1);
  });
});

describe('validation', () => {
  it('requires a well-formed Idempotency-Key header', async () => {
    const event = await createEvent(organizer.user.id);
    const missing = await api.post(`/api/events/${event.id}/reservations`).set(alice.auth).send({});
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('VALIDATION_ERROR');

    const bad = await hold(alice, event.id, {}, 'bad key!');
    expect(bad.status).toBe(400);
  });

  it.each([[{ quantity: 0 }], [{ quantity: 11 }], [{ quantity: 'abc' }], [{ quantity: 1, extra: true }]])(
    'rejects invalid body %j',
    async (body) => {
      const event = await createEvent(organizer.user.id);
      const res = await hold(alice, event.id, body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(await seats(event.id)).toBe(10);
    },
  );

  it('rejects non-numeric ids', async () => {
    expect((await hold(alice, 'abc')).status).toBe(400);
    expect((await confirm(alice, 'abc')).status).toBe(400);
    expect((await api.get('/api/tickets/xyz').set(alice.auth)).status).toBe(400);
  });

  it('rejects malformed JSON', async () => {
    const event = await createEvent(organizer.user.id);
    const res = await api
      .post(`/api/events/${event.id}/reservations`)
      .set(alice.auth)
      .set('Idempotency-Key', newKey())
      .set('Content-Type', 'application/json')
      .send('{"quantity": ');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('validates list query parameters', async () => {
    expect((await api.get('/api/reservations/me?pageSize=1000').set(alice.auth)).status).toBe(400);
    expect((await api.get('/api/reservations/me?status=NOPE').set(alice.auth)).status).toBe(400);
  });
});

describe('business rules on hold', () => {
  it('404 for unknown event', async () => {
    const res = await hold(alice, 999999);
    expect(res.status).toBe(404);
  });

  it.each([EventStatus.DRAFT, EventStatus.CANCELLED])('409 for %s event', async (status) => {
    const event = await createEvent(organizer.user.id, { status });
    const res = await hold(alice, event.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EVENT_NOT_AVAILABLE');
  });

  it('409 for an event that already started', async () => {
    const event = await createEvent(organizer.user.id, { startsAt: new Date(Date.now() - 60_000) });
    const res = await hold(alice, event.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EVENT_STARTED');
  });

  it('409 SOLD_OUT when not enough seats, with availability details', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 2 });
    const res = await hold(alice, event.id, { quantity: 3 });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'SOLD_OUT', details: { requested: 3, available: 2 } });
    expect(await seats(event.id)).toBe(2);
  });

  it('frees seats of stale holds lazily before declaring sold out', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 1 });
    const first = await hold(alice, event.id);
    expect(first.status).toBe(201);
    expect((await hold(bob, event.id)).status).toBe(409);

    await expireNow(first.body.reservation.id);
    const second = await hold(bob, event.id);
    expect(second.status).toBe(201);
    expect((await Reservation.findByPk(first.body.reservation.id)).status).toBe('EXPIRED');
    expect(await seats(event.id)).toBe(0);
  });
});

describe('idempotency', () => {
  it('replays the same reservation for the same key and body', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const key = newKey('idem');
    const a = await hold(alice, event.id, { quantity: 2 }, key);
    const b = await hold(alice, event.id, { quantity: 2 }, key);
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(b.body.reservation.id).toBe(a.body.reservation.id);
    expect(await seats(event.id)).toBe(3);
    expect(await Reservation.count({ where: { eventId: event.id } })).toBe(1);
  });

  it('409 when the key is reused for a different request', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const key = newKey('idem');
    expect((await hold(alice, event.id, { quantity: 1 }, key)).status).toBe(201);
    const res = await hold(alice, event.id, { quantity: 2 }, key);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('the same key from different users creates independent reservations', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const key = newKey('shared');
    expect((await hold(alice, event.id, {}, key)).status).toBe(201);
    expect((await hold(bob, event.id, {}, key)).status).toBe(201);
    expect(await seats(event.id)).toBe(3);
  });
});

describe('state transitions', () => {
  it('cancel HELD releases seats and blocks later confirmation', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 4 });
    const { body } = await hold(alice, event.id, { quantity: 2 });
    const res = await cancel(alice, body.reservation.id);
    expect(res.status).toBe(200);
    expect(res.body.reservation.status).toBe('CANCELLED');
    expect(res.body.reservation.cancelledAt).toBeTruthy();
    expect(await seats(event.id)).toBe(4);

    const again = await confirm(alice, body.reservation.id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('cancel CONFIRMED cancels tickets, releases seats and refunds', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 4 });
    const { body } = await hold(alice, event.id, { quantity: 2 });
    const confirmed = await confirm(alice, body.reservation.id);
    const ref = confirmed.body.reservation.paymentRef;

    const res = await cancel(alice, body.reservation.id);
    expect(res.status).toBe(200);
    expect(res.body.reservation.status).toBe('CANCELLED');
    expect(res.body.reservation.tickets.every((t) => t.status === 'CANCELLED')).toBe(true);
    expect(await seats(event.id)).toBe(4);
    expect(paymentGateway.getCharge(ref).status).toBe('REFUNDED');
  });

  it('repeated confirm is rejected and does not duplicate tickets', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 4 });
    const { body } = await hold(alice, event.id, { quantity: 2 });
    expect((await confirm(alice, body.reservation.id)).status).toBe(200);
    const second = await confirm(alice, body.reservation.id);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('INVALID_TRANSITION');
    expect(await Ticket.count({ where: { reservationId: body.reservation.id } })).toBe(2);
  });

  it('repeated cancel is rejected', async () => {
    const event = await createEvent(organizer.user.id);
    const { body } = await hold(alice, event.id);
    expect((await cancel(alice, body.reservation.id)).status).toBe(200);
    const res = await cancel(alice, body.reservation.id);
    expect(res.status).toBe(409);
    expect(await seats(event.id)).toBe(10); // released only once
  });

  it('confirming an expired hold returns 409 RESERVATION_EXPIRED and releases seats', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 3 });
    const { body } = await hold(alice, event.id, { quantity: 3 });
    await expireNow(body.reservation.id);

    const res = await confirm(alice, body.reservation.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RESERVATION_EXPIRED');
    expect((await Reservation.findByPk(body.reservation.id)).status).toBe('EXPIRED');
    expect(await seats(event.id)).toBe(3);
    expect(await Ticket.count({ where: { reservationId: body.reservation.id } })).toBe(0);

    expect((await cancel(alice, body.reservation.id)).status).toBe(409);
  });

  it('sweeper expires due holds only, and is idempotent', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const due = await hold(alice, event.id, { quantity: 2 });
    const notDue = await hold(bob, event.id, { quantity: 1 });
    await expireNow(due.body.reservation.id);

    expect(await sweepExpiredHolds()).toBeGreaterThanOrEqual(1);
    expect(await sweepExpiredHolds()).toBe(0);
    expect((await Reservation.findByPk(due.body.reservation.id)).status).toBe('EXPIRED');
    expect((await Reservation.findByPk(notDue.body.reservation.id)).status).toBe('HELD');
    expect(await seats(event.id)).toBe(4);
  });
});

describe('payment failures', () => {
  it.each([
    ['decline', 402, 'PAYMENT_DECLINED'],
    ['timeout', 504, 'PAYMENT_TIMEOUT'],
  ])('%s keeps the reservation HELD and issues no tickets', async (mode, status, code) => {
    const event = await createEvent(organizer.user.id, { capacity: 2 });
    const { body } = await hold(alice, event.id);
    paymentGateway.configure({ mode });

    const res = await confirm(alice, body.reservation.id);
    expect(res.status).toBe(status);
    expect(res.body.error.code).toBe(code);
    expect((await Reservation.findByPk(body.reservation.id)).status).toBe('HELD');
    expect(await Ticket.count({ where: { reservationId: body.reservation.id } })).toBe(0);

    paymentGateway.configure({ mode: 'success' });
    expect((await confirm(alice, body.reservation.id)).status).toBe(200);
  });
});

describe('authentication & authorization', () => {
  it('401 without or with an invalid token', async () => {
    const event = await createEvent(organizer.user.id);
    expect((await api.post(`/api/events/${event.id}/reservations`).send({})).status).toBe(401);
    expect((await api.get('/api/reservations/me')).status).toBe(401);
    expect((await api.get('/api/tickets/me')).status).toBe(401);
    const bad = await api.get('/api/reservations/me').set('Authorization', 'Bearer not.a.jwt');
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('403 for organizers and admins creating holds', async () => {
    const event = await createEvent(organizer.user.id);
    expect((await hold(organizer, event.id)).status).toBe(403);
    expect((await hold(admin, event.id)).status).toBe(403);
    expect(await seats(event.id)).toBe(10);
  });

  it("users cannot see, confirm or cancel another user's reservation (404, no leak)", async () => {
    const event = await createEvent(organizer.user.id);
    const { body } = await hold(alice, event.id);
    const id = body.reservation.id;

    expect((await api.get(`/api/reservations/${id}`).set(bob.auth)).status).toBe(404);
    expect((await confirm(bob, id)).status).toBe(404);
    expect((await cancel(bob, id)).status).toBe(404);
    expect((await Reservation.findByPk(id)).status).toBe('HELD');
  });

  it('organizer cannot cancel a reservation', async () => {
    const event = await createEvent(organizer.user.id);
    const { body } = await hold(alice, event.id);
    expect((await cancel(organizer, body.reservation.id)).status).toBe(403);
  });

  it('admin can view and cancel any reservation but cannot confirm (pay) for a user', async () => {
    const event = await createEvent(organizer.user.id);
    const { body } = await hold(alice, event.id);
    const id = body.reservation.id;

    expect((await api.get(`/api/reservations/${id}`).set(admin.auth)).status).toBe(200);
    expect((await confirm(admin, id)).status).toBe(403);
    const res = await cancel(admin, id);
    expect(res.status).toBe(200);
    expect(res.body.reservation.status).toBe('CANCELLED');

    const log = await AuditLog.findOne({ where: { entityType: 'Reservation', entityId: id, action: 'RESERVATION_CANCELLED' } });
    expect(log.actorId).toBe(admin.user.id);
    expect(log.metadata).toEqual({ byRole: 'ADMIN' });
  });

  it("users cannot read another user's ticket", async () => {
    const event = await createEvent(organizer.user.id);
    const { body } = await hold(alice, event.id);
    const confirmed = await confirm(alice, body.reservation.id);
    const ticketId = confirmed.body.reservation.tickets[0].id;

    expect((await api.get(`/api/tickets/${ticketId}`).set(alice.auth)).status).toBe(200);
    expect((await api.get(`/api/tickets/${ticketId}`).set(bob.auth)).status).toBe(404);
    expect((await api.get(`/api/tickets/${ticketId}`).set(admin.auth)).status).toBe(200);
    expect((await api.get('/api/tickets/999999').set(alice.auth)).status).toBe(404);
  });

  it('a token for a deleted user is rejected', async () => {
    const ghost = await createUser(Roles.USER);
    await ghost.user.destroy();
    expect((await api.get('/api/reservations/me').set(ghost.auth)).status).toBe(401);
  });
});

describe('listing (pagination & filtering)', () => {
  it('lists only my reservations and tickets, paginated and filtered', async () => {
    const carol = await createUser(Roles.USER);
    const event = await createEvent(organizer.user.id, { capacity: 20 });
    const ids = [];
    for (let i = 0; i < 5; i += 1) ids.push((await hold(carol, event.id)).body.reservation.id);
    await confirm(carol, ids[0]);
    await confirm(carol, ids[1]);
    await hold(bob, event.id);

    const page1 = await api.get('/api/reservations/me?page=1&pageSize=2').set(carol.auth);
    expect(page1.status).toBe(200);
    expect(page1.body).toMatchObject({ page: 1, pageSize: 2, total: 5 });
    expect(page1.body.items).toHaveLength(2);
    const page3 = await api.get('/api/reservations/me?page=3&pageSize=2').set(carol.auth);
    expect(page3.body.items).toHaveLength(1);
    const all = [...page1.body.items, ...(await api.get('/api/reservations/me?page=2&pageSize=2').set(carol.auth)).body.items, ...page3.body.items];
    expect(new Set(all.map((r) => r.id))).toEqual(new Set(ids));

    const confirmed = await api.get('/api/reservations/me?status=CONFIRMED').set(carol.auth);
    expect(confirmed.body.total).toBe(2);
    expect(confirmed.body.items.every((r) => r.status === 'CONFIRMED')).toBe(true);

    const tickets = await api.get('/api/tickets/me?status=VALID').set(carol.auth);
    expect(tickets.body.total).toBe(2);
    expect(tickets.body.items.every((t) => t.userId === carol.user.id)).toBe(true);
  });
});

describe('audit trail of reservation lifecycle', () => {
  it('records hold, confirm, ticket issue and cancellation with actor and before/after', async () => {
    const event = await createEvent(organizer.user.id);
    const { body } = await hold(alice, event.id, { quantity: 2 });
    const id = body.reservation.id;
    const confirmed = await confirm(alice, id);
    await cancel(alice, id);

    const logs = await AuditLog.findAll({ where: { entityType: 'Reservation', entityId: id }, order: [['id', 'ASC']] });
    expect(logs.map((l) => l.action)).toEqual(['RESERVATION_HELD', 'RESERVATION_CONFIRMED', 'RESERVATION_CANCELLED']);
    expect(logs.every((l) => l.actorId === alice.user.id)).toBe(true);
    expect(logs[1].before.status).toBe('HELD');
    expect(logs[1].after.status).toBe('CONFIRMED');

    const ticketIds = confirmed.body.reservation.tickets.map((t) => t.id);
    const ticketLogs = await AuditLog.findAll({ where: { entityType: 'Ticket', entityId: ticketIds }, order: [['id', 'ASC']] });
    expect(ticketLogs.map((l) => l.action).sort()).toEqual(['TICKET_CANCELLED', 'TICKET_CANCELLED', 'TICKET_ISSUED', 'TICKET_ISSUED']);
  });

  it('expiration is audited as a system action (actorId null)', async () => {
    const event = await createEvent(organizer.user.id);
    const { body } = await hold(alice, event.id);
    await expireNow(body.reservation.id);
    await sweepExpiredHolds();
    const log = await AuditLog.findOne({ where: { entityId: body.reservation.id, action: 'RESERVATION_EXPIRED' } });
    expect(log).not.toBeNull();
    expect(log.actorId).toBeNull();
  });

  it('audit records cannot be updated or deleted through the model', async () => {
    const log = await AuditLog.findOne();
    await expect(log.update({ action: 'TAMPERED' })).rejects.toMatchObject({ code: 'AUDIT_IMMUTABLE' });
    await expect(log.destroy()).rejects.toMatchObject({ code: 'AUDIT_IMMUTABLE' });
    await expect(AuditLog.destroy({ where: {} })).rejects.toMatchObject({ code: 'AUDIT_IMMUTABLE' });
    await expect(AuditLog.update({ action: 'X' }, { where: {} })).rejects.toMatchObject({ code: 'AUDIT_IMMUTABLE' });
  });
});

describe('database-level invariants (defence in depth)', () => {
  it('CHECK constraint rejects negative seatsAvailable even with a raw query', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 1 });
    await expect(
      db.sequelize.query('UPDATE events SET seats_available = -1 WHERE id = ?', { replacements: [event.id] }),
    ).rejects.toMatchObject({ parent: { message: expect.stringMatching(/CHECK constraint failed/) } });
  });

  it('CHECK constraint rejects releasing more seats than capacity', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 1 });
    await expect(
      db.sequelize.query('UPDATE events SET seats_available = seats_available + 1 WHERE id = ?', { replacements: [event.id] }),
    ).rejects.toMatchObject({ parent: { message: expect.stringMatching(/CHECK constraint failed/) } });
  });

  it('UNIQUE(reservation_id, seq) rejects duplicate tickets for a reservation', async () => {
    const event = await createEvent(organizer.user.id);
    const { body } = await hold(alice, event.id);
    await confirm(alice, body.reservation.id);
    await expect(
      Ticket.create({ reservationId: body.reservation.id, eventId: event.id, userId: alice.user.id, seq: 1, code: newKey('dup') }),
    ).rejects.toThrow();
  });

  it('CHECK constraint rejects unknown reservation status', async () => {
    const event = await createEvent(organizer.user.id);
    const { body } = await hold(alice, event.id);
    await expect(
      db.sequelize.query("UPDATE reservations SET status = 'BOGUS' WHERE id = ?", { replacements: [body.reservation.id] }),
    ).rejects.toMatchObject({ parent: { message: expect.stringMatching(/CHECK constraint failed/) } });
  });
});
