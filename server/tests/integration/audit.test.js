/**
 * AUD package — mandatory verification:
 *  - GET /api/admin/audit returns paginated audit logs (ADMIN only)
 *  - GET /api/tickets/:id/history reconstructs complete ticket lifecycle
 *  - Regular users cannot access admin audit endpoint
 *  - Audit records are immutable (cannot be updated/deleted)
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  setupTestDb,
  teardownTestDb,
  startServer,
  createUser,
  createEvent,
  newKey,
} from '../helpers.js';
import { Roles, AuditLog } from '../../src/models/index.js';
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
  storage = await setupTestDb('audit');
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

describe('AUD: GET /api/admin/audit (admin only)', () => {
  it('returns 401 for unauthenticated request', async () => {
    const res = await api.get('/api/admin/audit');
    expect(res.status).toBe(401);
  });

  it('returns 403 for non-admin user', async () => {
    const res = await api.get('/api/admin/audit').set(alice.auth);
    expect(res.status).toBe(403);
  });

  it('returns paginated audit logs for admin', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id, { quantity: 2 });
    await confirm(alice, body.reservation.id);
    await cancel(alice, body.reservation.id);

    const res = await api.get('/api/admin/audit').set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      page: 1,
      pageSize: 20,
      total: expect.any(Number),
    });
    expect(res.body.items).toBeInstanceOf(Array);
    expect(res.body.items.length).toBeGreaterThan(0);
    // Verify structure
    expect(res.body.items[0]).toMatchObject({
      id: expect.any(Number),
      actorId: expect.any(Number),
      action: expect.any(String),
      entityType: expect.any(String),
      entityId: expect.any(Number),
      outcome: expect.any(String),
      before: expect.anything(),
      after: expect.anything(),
      metadata: expect.anything(),
      createdAt: expect.any(String),
    });
  });

  it('filters by entityType', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id);
    await confirm(alice, body.reservation.id);

    const res = await api.get('/api/admin/audit?entityType=Reservation').set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.items.every((l) => l.entityType === 'Reservation')).toBe(true);
  });

  it('filters by entityId', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id);
    await confirm(alice, body.reservation.id);

    const res = await api.get(`/api/admin/audit?entityType=Reservation&entityId=${body.reservation.id}`).set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.items.every((l) => l.entityId === body.reservation.id)).toBe(true);
  });

  it('filters by actorId', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    await hold(alice, event.id);
    await hold(bob, event.id);

    const res = await api.get(`/api/admin/audit?actorId=${alice.user.id}`).set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.items.every((l) => l.actorId === alice.user.id)).toBe(true);
  });

  it('filters by action', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id);
    await confirm(alice, body.reservation.id);

    const res = await api.get('/api/admin/audit?action=RESERVATION_HELD').set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.items.every((l) => l.action === 'RESERVATION_HELD')).toBe(true);
  });

  it('filters by outcome', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id);
    await confirm(alice, body.reservation.id);

    const res = await api.get('/api/admin/audit?outcome=SUCCESS').set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.items.every((l) => l.outcome === 'SUCCESS')).toBe(true);
  });

  it('filters by date range', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id);
    const holdTime = new Date(body.reservation.createdAt).toISOString();
    await confirm(alice, body.reservation.id);

    const res = await api.get(`/api/admin/audit?from=${holdTime}`).set(admin.auth);
    expect(res.status).toBe(200);
    // All returned logs should be >= holdTime
    for (const log of res.body.items) {
      expect(new Date(log.createdAt).getTime()).toBeGreaterThanOrEqual(new Date(holdTime).getTime());
    }
  });

  it('paginates correctly', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 10 });
    for (let i = 0; i < 5; i++) {
      const { body } = await hold(alice, event.id);
      await confirm(alice, body.reservation.id);
    }

    const page1 = await api.get('/api/admin/audit?page=1&pageSize=2').set(admin.auth);
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.page).toBe(1);
    expect(page1.body.pageSize).toBe(2);

    const page2 = await api.get('/api/admin/audit?page=2&pageSize=2').set(admin.auth);
    expect(page2.status).toBe(200);
    expect(page2.body.items).toHaveLength(2);
    expect(page2.body.page).toBe(2);

    // No overlap between pages
    const ids1 = new Set(page1.body.items.map((l) => l.id));
    const ids2 = new Set(page2.body.items.map((l) => l.id));
    expect([...ids1].some((id) => ids2.has(id))).toBe(false);
  });

  it('orders by createdAt DESC, id DESC', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id);
    await confirm(alice, body.reservation.id);

    const res = await api.get('/api/admin/audit').set(admin.auth);
    expect(res.status).toBe(200);
    const logs = res.body.items;
    for (let i = 1; i < logs.length; i++) {
      const prev = new Date(logs[i - 1].createdAt).getTime();
      const curr = new Date(logs[i].createdAt).getTime();
      if (prev === curr) {
        expect(logs[i - 1].id).toBeGreaterThan(logs[i].id);
      } else {
        expect(prev).toBeGreaterThanOrEqual(curr);
      }
    }
  });
});

describe('AUD: GET /api/tickets/:id/history (ticket lifecycle reconstruction)', () => {
  it('returns 401 for unauthenticated request', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id);
    const confirmed = await confirm(alice, body.reservation.id);
    const ticketId = confirmed.body.reservation.tickets[0].id;

    const res = await api.get(`/api/tickets/${ticketId}/history`);
    expect(res.status).toBe(401);
  });

  it('returns 404 for non-existent ticket', async () => {
    const res = await api.get('/api/tickets/999999/history').set(alice.auth);
    expect(res.status).toBe(404);
  });

  it('returns 404 for another user ticket (no existence leak)', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id);
    const confirmed = await confirm(alice, body.reservation.id);
    const ticketId = confirmed.body.reservation.tickets[0].id;

    const res = await api.get(`/api/tickets/${ticketId}/history`).set(bob.auth);
    expect(res.status).toBe(404);
  });

  it('allows owner to see ticket history', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id, { quantity: 2 });
    const confirmed = await confirm(alice, body.reservation.id);
    const ticketId = confirmed.body.reservation.tickets[0].id;

    const res = await api.get(`/api/tickets/${ticketId}/history`).set(alice.auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ticket: expect.objectContaining({
        id: ticketId,
        code: expect.any(String),
        seq: expect.any(Number),
        status: 'VALID',
      }),
      reservation: expect.objectContaining({
        id: body.reservation.id,
        status: 'CONFIRMED',
      }),
      timeline: expect.any(Array),
    });

    // Timeline should include reservation held, confirmed, and ticket issued
    const actions = res.body.timeline.map((l) => l.action);
    expect(actions).toContain('RESERVATION_HELD');
    expect(actions).toContain('RESERVATION_CONFIRMED');
    expect(actions).toContain('TICKET_ISSUED');
  });

  it('allows admin to see any ticket history', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id);
    const confirmed = await confirm(alice, body.reservation.id);
    const ticketId = confirmed.body.reservation.tickets[0].id;

    const res = await api.get(`/api/tickets/${ticketId}/history`).set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.ticket.id).toBe(ticketId);
  });

  it('includes sibling tickets in history for context', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id, { quantity: 3 });
    const confirmed = await confirm(alice, body.reservation.id);
    const ticketId = confirmed.body.reservation.tickets[0].id;

    const res = await api.get(`/api/tickets/${ticketId}/history`).set(alice.auth);
    expect(res.status).toBe(200);

    // Should have ticket logs for all 3 tickets
    const ticketLogs = res.body.timeline.filter((l) => l.entityType === 'Ticket');
    expect(ticketLogs.length).toBe(3); // 3 TICKET_ISSUED entries
  });

  it('timeline is chronologically ordered', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id, { quantity: 2 });
    const confirmed = await confirm(alice, body.reservation.id);
    const ticketId = confirmed.body.reservation.tickets[0].id;

    const res = await api.get(`/api/tickets/${ticketId}/history`).set(alice.auth);
    expect(res.status).toBe(200);

    const timeline = res.body.timeline;
    for (let i = 1; i < timeline.length; i++) {
      const prev = new Date(timeline[i - 1].timestamp).getTime();
      const curr = new Date(timeline[i].timestamp).getTime();
      if (prev === curr) {
        expect(timeline[i - 1].id).toBeLessThan(timeline[i].id);
      } else {
        expect(prev).toBeLessThanOrEqual(curr);
      }
    }
  });

  it('shows complete lifecycle: hold -> confirm -> cancel', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id, { quantity: 2 });
    const confirmed = await confirm(alice, body.reservation.id);
    const ticketId = confirmed.body.reservation.tickets[0].id;
    await cancel(alice, body.reservation.id);

    const res = await api.get(`/api/tickets/${ticketId}/history`).set(alice.auth);
    expect(res.status).toBe(200);

    const actions = res.body.timeline.map((l) => l.action);
    // Timeline includes: hold -> payment succeeded -> confirmed -> tickets issued -> cancelled -> refunded
    expect(actions).toEqual([
      'RESERVATION_HELD',
      'PAYMENT_SUCCEEDED',
      'RESERVATION_CONFIRMED',
      'TICKET_ISSUED',
      'TICKET_ISSUED',
      'TICKET_CANCELLED',
      'TICKET_CANCELLED',
      'RESERVATION_CANCELLED',
      'PAYMENT_REFUNDED',
    ]);
  });

  it('shows expiration as system action (actorId null) via admin audit endpoint', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { body } = await hold(alice, event.id);
    // Manually expire the hold
    const { Reservation } = await import('../../src/models/index.js');
    await Reservation.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: body.reservation.id } });
    await sweepExpiredHolds();

    // Check via admin audit endpoint
    const res = await api.get(`/api/admin/audit?entityType=Reservation&entityId=${body.reservation.id}`).set(admin.auth);
    expect(res.status).toBe(200);
    const logs = res.body.items;
    const expirationLog = logs.find((l) => l.action === 'RESERVATION_EXPIRED');
    expect(expirationLog).toBeDefined();
    expect(expirationLog.actorId).toBeNull();
  });
});

describe('AUD: audit immutability', () => {
  it('regular user cannot modify audit logs via model', async () => {
    const log = await AuditLog.findOne();
    await expect(log.update({ action: 'TAMPERED' })).rejects.toMatchObject({
      code: 'AUDIT_IMMUTABLE',
    });
    await expect(log.destroy()).rejects.toMatchObject({
      code: 'AUDIT_IMMUTABLE',
    });
  });

  it('regular user cannot bulk modify audit logs', async () => {
    await expect(AuditLog.destroy({ where: {} })).rejects.toMatchObject({
      code: 'AUDIT_IMMUTABLE',
    });
    await expect(AuditLog.update({ action: 'X' }, { where: {} })).rejects.toMatchObject({
      code: 'AUDIT_IMMUTABLE',
    });
  });

  it('no endpoint exists to modify or delete audit logs', async () => {
    const res = await api.patch('/api/admin/audit/1').set(admin.auth).send({ action: 'HACKED' });
    expect([404, 405]).toContain(res.status);

    const res2 = await api.delete('/api/admin/audit/1').set(admin.auth);
    expect([404, 405]).toContain(res2.status);
  });
});