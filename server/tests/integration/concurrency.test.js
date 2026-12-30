/**
 * CON package — mandatory verification:
 *  - >= 20 concurrent requests against insufficient capacity: no over-allocation
 *    (checked on HTTP responses AND persisted state).
 *  - expiration vs confirmation race: exactly one wins, seats stay consistent.
 *  - duplicate concurrent submissions (same Idempotency-Key, repeated confirm).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Op } from 'sequelize';
import { setupTestDb, teardownTestDb, startServer, createUser, createEvent, newKey } from '../helpers.js';
import { Roles, Event, Reservation, Ticket, AuditLog } from '../../src/models/index.js';
import { paymentGateway } from '../../src/integrations/paymentGateway.js';
import { confirmReservation, sweepExpiredHolds } from '../../src/services/reservationService.js';

let storage;
let srv;
let api;
let organizer;

beforeAll(async () => {
  storage = await setupTestDb('concurrency');
  srv = startServer();
  api = srv.api;
  organizer = await createUser(Roles.ORGANIZER);
});

afterAll(async () => {
  await srv.close();
  await teardownTestDb(storage);
});

beforeEach(() => paymentGateway.reset());

const hold = (who, eventId, body = {}, key = newKey('con')) =>
  api.post(`/api/events/${eventId}/reservations`).set(who.auth).set('Idempotency-Key', key).send(body);

const createUsers = (n) => Promise.all(Array.from({ length: n }, () => createUser(Roles.USER)));

/** Invariant I1: persisted seat counter matches seat-holding reservations and never exceeds capacity. */
async function assertSeatInvariant(eventId) {
  const event = await Event.findByPk(eventId);
  const occupied = (await Reservation.sum('quantity', { where: { eventId, status: { [Op.in]: ['HELD', 'CONFIRMED'] } } })) || 0;
  expect(event.seatsAvailable).toBeGreaterThanOrEqual(0);
  expect(occupied).toBeLessThanOrEqual(event.capacity);
  expect(event.seatsAvailable).toBe(event.capacity - occupied);
  return { event, occupied };
}

describe('CON: simultaneous holds against insufficient capacity', () => {
  it('25 users race for 5 seats: exactly 5 succeed, 20 get 409 SOLD_OUT, DB consistent', async () => {
    const CAPACITY = 5;
    const CLIENTS = 25;
    const event = await createEvent(organizer.user.id, { capacity: CAPACITY });
    const users = await createUsers(CLIENTS);

    const responses = await Promise.all(users.map((u) => hold(u, event.id)));

    const ok = responses.filter((r) => r.status === 201);
    const soldOut = responses.filter((r) => r.status === 409);
    expect(ok).toHaveLength(CAPACITY);
    expect(soldOut).toHaveLength(CLIENTS - CAPACITY);
    expect(soldOut.every((r) => r.body.error.code === 'SOLD_OUT')).toBe(true);
    expect(responses.every((r) => [201, 409].includes(r.status))).toBe(true);

    const { event: after, occupied } = await assertSeatInvariant(event.id);
    expect(after.seatsAvailable).toBe(0);
    expect(occupied).toBe(CAPACITY);
    expect(await Reservation.count({ where: { eventId: event.id } })).toBe(CAPACITY);
    expect(new Set(ok.map((r) => r.body.reservation.userId)).size).toBe(CAPACITY);
  });

  it('40 requests with mixed quantities (1-4) never over-allocate 12 seats', async () => {
    const CAPACITY = 12;
    const event = await createEvent(organizer.user.id, { capacity: CAPACITY });
    const users = await createUsers(40);

    const responses = await Promise.all(users.map((u, i) => hold(u, event.id, { quantity: (i % 4) + 1 })));

    const granted = responses.filter((r) => r.status === 201).reduce((s, r) => s + r.body.reservation.quantity, 0);
    expect(granted).toBeLessThanOrEqual(CAPACITY);
    expect(responses.filter((r) => r.status !== 201).every((r) => r.status === 409)).toBe(true);
    const { occupied } = await assertSeatInvariant(event.id);
    expect(occupied).toBe(granted);
  });

  it('concurrent holds + confirms + cancels keep the seat counter exact', async () => {
    const CAPACITY = 8;
    const event = await createEvent(organizer.user.id, { capacity: CAPACITY });
    const users = await createUsers(20);

    const holds = await Promise.all(users.map((u) => hold(u, event.id)));
    const winners = holds
      .map((r, i) => ({ r, u: users[i] }))
      .filter(({ r }) => r.status === 201);
    expect(winners).toHaveLength(CAPACITY);

    // Half confirm, half cancel — concurrently — while 10 new users try to grab freed seats.
    const late = await createUsers(10);
    await Promise.all([
      ...winners.map(({ r, u }, i) =>
        api.post(`/api/reservations/${r.body.reservation.id}/${i % 2 === 0 ? 'confirm' : 'cancel'}`).set(u.auth),
      ),
      ...late.map((u) => hold(u, event.id)),
    ]);

    await assertSeatInvariant(event.id);
    const confirmed = await Reservation.findAll({ where: { eventId: event.id, status: 'CONFIRMED' } });
    for (const r of confirmed) {
      expect(await Ticket.count({ where: { reservationId: r.id, status: 'VALID' } })).toBe(r.quantity);
    }
  });
});

describe('CON: duplicate submissions', () => {
  it('10 concurrent requests with the same Idempotency-Key create exactly one reservation', async () => {
    const [user] = await createUsers(1);
    const event = await createEvent(organizer.user.id, { capacity: 10 });
    const key = newKey('same');

    const responses = await Promise.all(Array.from({ length: 10 }, () => hold(user, event.id, { quantity: 2 }, key)));

    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 200)).toHaveLength(9);
    expect(new Set(responses.map((r) => r.body.reservation.id)).size).toBe(1);
    expect(await Reservation.count({ where: { eventId: event.id } })).toBe(1);
    expect((await Event.findByPk(event.id)).seatsAvailable).toBe(8);
  });

  it('10 concurrent confirms of the same reservation issue tickets exactly once and charge once', async () => {
    const [user] = await createUsers(1);
    const event = await createEvent(organizer.user.id, { capacity: 10 });
    const { body } = await hold(user, event.id, { quantity: 3 });
    const id = body.reservation.id;

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => api.post(`/api/reservations/${id}/confirm`).set(user.auth)),
    );

    expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 409)).toHaveLength(9);
    expect(await Ticket.count({ where: { reservationId: id } })).toBe(3);
    expect(await AuditLog.count({ where: { entityId: id, action: 'RESERVATION_CONFIRMED' } })).toBe(1);
    const reservation = await Reservation.findByPk(id);
    expect(paymentGateway.getCharge(reservation.paymentRef).status).toBe('SUCCEEDED');
  });
});

describe('CON: expiration vs confirmation', () => {
  it('expiration that lands while payment is in flight wins; confirm gets 409 and the charge is refunded', async () => {
    const [user] = await createUsers(1);
    const event = await createEvent(organizer.user.id, { capacity: 2 });
    const { body } = await hold(user, event.id, { quantity: 2 });
    const id = body.reservation.id;
    // Make THIS hold expire earlier than any previously created holds in the DB so only it is swept.
    const targetExpiry = new Date(Date.now() + 200);
    await Reservation.update({ expiresAt: targetExpiry }, { where: { id } });

    paymentGateway.configure({ latencyMs: 80 });
    const confirmPromise = confirmReservation({ user: user.user, reservationId: id });
    // While payment is in flight, the hold deadline passes and the sweeper runs.
    await new Promise((r) => setTimeout(r, 20));
    const expired = await sweepExpiredHolds(new Date(targetExpiry.getTime() + 1));

    await expect(confirmPromise).rejects.toMatchObject({ status: 409 });
    expect(expired).toBe(1);
    const reservation = await Reservation.findByPk(id);
    expect(reservation.status).toBe('EXPIRED');
    expect(reservation.confirmedAt).toBeNull();
    expect(await Ticket.count({ where: { reservationId: id } })).toBe(0);
    expect(paymentGateway.getChargeByKey(`reservation-${id}`).status).toBe('REFUNDED');
    await assertSeatInvariant(event.id);
    expect((await Event.findByPk(event.id)).seatsAvailable).toBe(2);
  });

  it('confirmation that commits first wins; a later sweep does not expire it', async () => {
    const [user] = await createUsers(1);
    const event = await createEvent(organizer.user.id, { capacity: 2 });
    const { body } = await hold(user, event.id);
    const id = body.reservation.id;
    const targetExpiry = new Date(Date.now() + 200);
    await Reservation.update({ expiresAt: targetExpiry }, { where: { id } });

    await confirmReservation({ user: user.user, reservationId: id });
    expect(await sweepExpiredHolds(new Date(targetExpiry.getTime() + 1))).toBe(0);
    expect((await Reservation.findByPk(id)).status).toBe('CONFIRMED');
    expect(await Ticket.count({ where: { reservationId: id, status: 'VALID' } })).toBe(1);
    await assertSeatInvariant(event.id);
  });

  it('confirm evaluated after the deadline expires the hold itself (deadline checked atomically)', async () => {
    const [user] = await createUsers(1);
    const event = await createEvent(organizer.user.id, { capacity: 1 });
    const { body } = await hold(user, event.id);
    const id = body.reservation.id;
    const expiresAt = new Date((await Reservation.findByPk(id)).expiresAt);

    // Precheck sees "not expired", but by the time the write transaction runs, the deadline has passed.
    let calls = 0;
    const clock = () => (calls++ === 0 ? new Date(expiresAt.getTime() - 1000) : new Date(expiresAt.getTime() + 1));
    await expect(confirmReservation({ user: user.user, reservationId: id, now: clock })).rejects.toMatchObject({
      status: 409,
      code: 'RESERVATION_EXPIRED',
    });
    expect((await Reservation.findByPk(id)).status).toBe('EXPIRED');
    expect(await Ticket.count({ where: { reservationId: id } })).toBe(0);
    await assertSeatInvariant(event.id);
  });

  it('20 reservations raced by confirms and a sweep at the deadline: each ends in exactly one state', async () => {
    const N = 20;
    const event = await createEvent(organizer.user.id, { capacity: N });
    const users = await createUsers(N);
    const holds = await Promise.all(users.map((u) => hold(u, event.id)));
    expect(holds.every((r) => r.status === 201)).toBe(true);
    const ids = holds.map((r) => r.body.reservation.id);
    const latestExpiry = Math.max(...(await Reservation.findAll({ where: { id: ids } })).map((r) => new Date(r.expiresAt).getTime()));

    paymentGateway.configure({ latencyMs: 5 });
    const results = await Promise.allSettled([
      ...ids.map((id, i) => confirmReservation({ user: users[i].user, reservationId: id })),
      (async () => {
        await new Promise((r) => setTimeout(r, 3));
        return sweepExpiredHolds(new Date(latestExpiry + 1));
      })(),
    ]);
    const sweep = results.pop();
    expect(sweep.status).toBe('fulfilled');

    const rows = await Reservation.findAll({ where: { id: ids } });
    let confirmedCount = 0;
    for (const [i, row] of rows.entries()) {
      const tickets = await Ticket.count({ where: { reservationId: row.id } });
      const transitions = await AuditLog.count({
        where: { entityType: 'Reservation', entityId: row.id, action: ['RESERVATION_CONFIRMED', 'RESERVATION_EXPIRED'] },
      });
      expect(['CONFIRMED', 'EXPIRED']).toContain(row.status);
      expect(transitions).toBe(1); // left HELD exactly once
      if (row.status === 'CONFIRMED') {
        confirmedCount += 1;
        expect(tickets).toBe(1);
      } else {
        expect(tickets).toBe(0);
        expect(row.paymentRef).toBeNull();
        const charge = paymentGateway.getChargeByKey(`reservation-${row.id}`);
        if (charge) expect(charge.status).toBe('REFUNDED'); // charged but lost the race => refunded
      }
      void i;
    }
    const fulfilledConfirms = results.filter((r) => r.status === 'fulfilled').length;
    expect(fulfilledConfirms).toBe(confirmedCount);
    expect(results.filter((r) => r.status === 'rejected').every((r) => r.reason.status === 409)).toBe(true);
    await assertSeatInvariant(event.id);
  });
});
