import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Op } from 'sequelize';
import { setupTestDb, teardownTestDb, startServer, createUser, createEvent, newKey } from '../helpers.js';
import { Roles, Event, EventStatus, Reservation, Ticket, Payment, AuditLog, User, db } from '../../src/models/index.js';
import { hashPassword } from '../../src/services/authService.js';
import { paymentGateway } from '../../src/integrations/paymentGateway.js';

const DAY = 24 * 60 * 60 * 1000;
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString();

let storage;
let srv;
let api;
let organizer;
let otherOrganizer;
let admin;
let alice;
let bob;

beforeAll(async () => {
  storage = await setupTestDb('events');
  srv = startServer();
  api = srv.api;
  organizer = await createUser(Roles.ORGANIZER);
  otherOrganizer = await createUser(Roles.ORGANIZER);
  admin = await createUser(Roles.ADMIN);
  alice = await createUser(Roles.USER);
  bob = await createUser(Roles.USER);
});

afterAll(async () => {
  await srv.close();
  await teardownTestDb(storage);
});

beforeEach(() => paymentGateway.reset());

const validBody = (overrides = {}) => ({
  title: 'Concert',
  description: 'A nice evening',
  venue: 'Sala Palatului',
  startsAt: inDays(10),
  capacity: 100,
  priceCents: 5000,
  ...overrides,
});

const create = (who, body = validBody()) => api.post('/api/events').set(who.auth).send(body);
const patch = (who, id, body) => api.patch(`/api/events/${id}`).set(who.auth).send(body);
const publish = (who, id) => api.post(`/api/events/${id}/publish`).set(who.auth);
const cancel = (who, id) => api.post(`/api/events/${id}/cancel`).set(who.auth);
const hold = (who, eventId, quantity = 1) =>
  api.post(`/api/events/${eventId}/reservations`).set(who.auth).set('Idempotency-Key', newKey()).send({ quantity });
const confirm = (who, id) => api.post(`/api/reservations/${id}/confirm`).set(who.auth);

const draft = (overrides = {}) => createEvent(organizer.user.id, { status: EventStatus.DRAFT, ...overrides });

describe('full flow through the API only', () => {
  it('login -> create -> publish -> register -> hold -> confirm -> ticket', async () => {
    await User.create({
      email: 'boss@test.local',
      name: 'Boss',
      role: Roles.ORGANIZER,
      passwordHash: await hashPassword('Password123!'),
    });
    const login = await api.post('/api/auth/login').send({ email: 'boss@test.local', password: 'Password123!' });
    const boss = { auth: { Authorization: `Bearer ${login.body.token}` } };

    const created = await create(boss, validBody({ capacity: 3 }));
    expect(created.status).toBe(201);
    const { id } = created.body.event;
    expect((await publish(boss, id)).status).toBe(200);

    const client = { email: 'client@test.local', name: 'Client', password: 'Password123!' };
    expect((await api.post('/api/auth/register').send(client)).status).toBe(201);
    const session = await api.post('/api/auth/login').send({ email: client.email, password: client.password });
    const buyer = { auth: { Authorization: `Bearer ${session.body.token}` } };

    const held = await hold(buyer, id, 2);
    expect(held.status).toBe(201);
    expect((await api.get(`/api/events/${id}`)).body.event.seatsAvailable).toBe(1);

    const confirmed = await confirm(buyer, held.body.reservation.id);
    expect(confirmed.status).toBe(200);
    const tickets = await api.get('/api/tickets/me').set(buyer.auth);
    expect(tickets.body.total).toBe(2);
    expect(tickets.body.items.every((t) => t.status === 'VALID' && t.eventId === id)).toBe(true);
  });
});

describe('creating events', () => {
  it('creates a DRAFT owned by the caller, with all seats free, and audits it', async () => {
    const res = await create(organizer);
    expect(res.status).toBe(201);
    expect(res.body.event).toMatchObject({
      title: 'Concert',
      status: 'DRAFT',
      organizerId: organizer.user.id,
      capacity: 100,
      seatsAvailable: 100,
    });
    const log = await AuditLog.findOne({ where: { entityType: 'Event', entityId: res.body.event.id } });
    expect(log).toMatchObject({ action: 'EVENT_CREATED', actorId: organizer.user.id, before: null });
  });

  it('401 without login, 403 for a USER', async () => {
    expect((await api.post('/api/events').send(validBody())).status).toBe(401);
    expect((await create(alice)).status).toBe(403);
  });

  it.each([
    ['missing title', { title: undefined }],
    ['blank title', { title: '   ' }],
    ['zero capacity', { capacity: 0 }],
    ['fractional capacity', { capacity: 2.5 }],
    ['capacity as text', { capacity: '10' }],
    ['negative price', { priceCents: -1 }],
    ['date in the past', { startsAt: inDays(-1) }],
    ['invalid date', { startsAt: 'tomorrow' }],
    ['status set by the client', { status: 'PUBLISHED' }],
    ['owner set by the client', { organizerId: 1 }],
    ['seats set by the client', { seatsAvailable: 5 }],
  ])('400 for %s', async (_name, overrides) => {
    const res = await create(organizer, validBody(overrides));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('visibility', () => {
  it('a draft is visible only to its organizer and to admins', async () => {
    const event = await draft();
    const get = (who) => (who ? api.get(`/api/events/${event.id}`).set(who.auth) : api.get(`/api/events/${event.id}`));
    expect((await get()).status).toBe(404);
    expect((await get(alice)).status).toBe(404);
    expect((await get(otherOrganizer)).status).toBe(404);
    expect((await get(organizer)).status).toBe(200);
    expect((await get(admin)).status).toBe(200);
  });

  it('a published event is public, even with an expired session', async () => {
    const event = await createEvent(organizer.user.id);
    expect((await api.get(`/api/events/${event.id}`)).status).toBe(200);
    const stale = await api.get(`/api/events/${event.id}`).set('Authorization', 'Bearer expired.or.invalid');
    expect(stale.status).toBe(200);
  });

  it('404 for an unknown event, 400 for a non-numeric id', async () => {
    expect((await api.get('/api/events/999999')).status).toBe(404);
    expect((await api.get('/api/events/abc')).status).toBe(400);
  });
});

describe('updating events', () => {
  it('changes only the given fields and records before/after in the audit log', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 10 });
    await hold(alice, event.id, 4);

    const res = await patch(organizer, event.id, { title: 'New title' });
    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({ title: 'New title', venue: 'Test Venue', capacity: 10, seatsAvailable: 6 });

    const log = await AuditLog.findOne({ where: { entityType: 'Event', entityId: event.id, action: 'EVENT_UPDATED' } });
    expect(log.before.title).toBe('Test Event');
    expect(log.after.title).toBe('New title');
  });

  it('another organizer gets 403 (404 for a draft), a USER 403, an ADMIN may edit', async () => {
    const event = await createEvent(organizer.user.id);
    expect((await patch(otherOrganizer, event.id, { title: 'Hacked' })).status).toBe(403);
    expect((await patch(alice, event.id, { title: 'Hacked' })).status).toBe(403);
    expect((await patch(otherOrganizer, (await draft()).id, { title: 'Hacked' })).status).toBe(404);
    expect((await Event.findByPk(event.id)).title).toBe('Test Event');
    expect((await patch(admin, event.id, { title: 'Fixed by admin' })).status).toBe(200);
  });

  it('400 for an empty body or unknown fields, 409 for a cancelled event', async () => {
    const event = await createEvent(organizer.user.id);
    expect((await patch(organizer, event.id, {})).status).toBe(400);
    expect((await patch(organizer, event.id, { status: 'CANCELLED' })).status).toBe(400);
    const cancelled = await createEvent(organizer.user.id, { status: EventStatus.CANCELLED });
    expect((await patch(organizer, cancelled.id, { title: 'x' })).body.error.code).toBe('EVENT_CANCELLED');
  });

  it('the price can change only while the event is a draft', async () => {
    expect((await patch(organizer, (await draft()).id, { priceCents: 100 })).body.event.priceCents).toBe(100);
    const published = await createEvent(organizer.user.id, { priceCents: 5000 });
    const res = await patch(organizer, published.id, { priceCents: 9000 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PRICE_LOCKED');
    expect((await patch(organizer, published.id, { priceCents: 5000, title: 'Same price' })).status).toBe(200);
  });
});

describe('capacity changes keep the seat counter correct', () => {
  it('raising or lowering the capacity moves the free seats by the same amount', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 10 });
    await hold(alice, event.id, 7);
    expect((await patch(organizer, event.id, { capacity: 12 })).body.event).toMatchObject({ capacity: 12, seatsAvailable: 5 });
    expect((await patch(organizer, event.id, { capacity: 7 })).body.event).toMatchObject({ capacity: 7, seatsAvailable: 0 });
  });

  it('409 below the reserved seats, and none of the other fields are saved', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 10 });
    await hold(alice, event.id, 7);
    const res = await patch(organizer, event.id, { capacity: 6, title: 'Must not be saved' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'CAPACITY_TOO_LOW', details: { requested: 6, reserved: 7 } });
    expect(await Event.findByPk(event.id)).toMatchObject({ capacity: 10, seatsAvailable: 3, title: 'Test Event' });
  });

  it('20 holds racing with a capacity cut never over-allocate', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 20 });
    const users = await Promise.all(Array.from({ length: 20 }, () => createUser(Roles.USER)));
    const [cut, ...holds] = await Promise.all([
      patch(organizer, event.id, { capacity: 8 }),
      ...users.map((u) => hold(u, event.id)),
    ]);

    expect([200, 409]).toContain(cut.status);
    const after = await Event.findByPk(event.id);
    const occupied = await Reservation.sum('quantity', { where: { eventId: event.id, status: { [Op.in]: ['HELD', 'CONFIRMED'] } } });
    expect(holds.filter((r) => r.status === 201)).toHaveLength(occupied);
    expect(occupied).toBeLessThanOrEqual(after.capacity);
    expect(after.seatsAvailable).toBe(after.capacity - occupied);
  });
});

describe('publishing and cancelling', () => {
  it('publish works once, from DRAFT only', async () => {
    const event = await draft();
    expect((await hold(alice, event.id)).body.error.code).toBe('EVENT_NOT_AVAILABLE');
    expect((await publish(otherOrganizer, event.id)).status).toBe(404);
    expect((await publish(organizer, event.id)).body.event.status).toBe('PUBLISHED');
    expect((await publish(organizer, event.id)).body.error.code).toBe('INVALID_TRANSITION');
    expect((await hold(alice, event.id)).status).toBe(201);
  });

  it('an event that already started can be neither published nor cancelled', async () => {
    const started = { startsAt: new Date(Date.now() - 1000) };
    expect((await publish(organizer, (await draft(started)).id)).body.error.code).toBe('EVENT_STARTED');
    const live = await createEvent(organizer.user.id, started);
    expect((await cancel(organizer, live.id)).body.error.code).toBe('EVENT_STARTED');
  });

  it('cancel also cancels reservations and tickets, refunds payments and blocks new holds', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 10 });
    const paid = (await hold(alice, event.id, 3)).body.reservation;
    await confirm(alice, paid.id);
    const held = (await hold(bob, event.id, 2)).body.reservation;

    expect((await cancel(otherOrganizer, event.id)).status).toBe(403);
    const res = await cancel(organizer, event.id);
    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({ status: 'CANCELLED', seatsAvailable: 10 });

    expect((await Reservation.findByPk(paid.id)).status).toBe('CANCELLED');
    expect((await Reservation.findByPk(held.id)).status).toBe('CANCELLED');
    expect(await Ticket.count({ where: { eventId: event.id, status: 'VALID' } })).toBe(0);
    const payment = await Payment.findOne({ where: { reservationId: paid.id } });
    expect(payment.status).toBe('REFUNDED');
    expect(paymentGateway.getCharge(payment.externalRef).status).toBe('REFUNDED');

    expect((await hold(bob, event.id)).body.error.code).toBe('EVENT_NOT_AVAILABLE');
    expect((await cancel(organizer, event.id)).body.error.code).toBe('INVALID_TRANSITION');

    const log = await AuditLog.findOne({ where: { entityType: 'Event', entityId: event.id, action: 'EVENT_CANCELLED' } });
    expect(log).toMatchObject({ actorId: organizer.user.id, metadata: { cancelledReservations: 2 } });
  });

  it('a payment in progress while the event is cancelled is refunded and issues no ticket', async () => {
    const event = await createEvent(organizer.user.id, { capacity: 5 });
    const { id } = (await hold(alice, event.id)).body.reservation;
    paymentGateway.configure({ latencyMs: 100 });

    const [confirmed] = await Promise.all([
      confirm(alice, id).then((r) => r),
      new Promise((r) => setTimeout(r, 40)).then(() => cancel(organizer, event.id)),
    ]);

    expect(confirmed.status).toBe(409);
    expect(await Ticket.count({ where: { reservationId: id } })).toBe(0);
    expect((await Payment.findOne({ where: { reservationId: id } })).status).toBe('REFUNDED');
    expect((await Event.findByPk(event.id)).seatsAvailable).toBe(5);
  });
});

describe('listing: filters, sorting, pagination', () => {
  let owner;
  const titles = (res) => res.body.items.map((e) => e.title);
  const list = (query) => api.get('/api/events').query({ venue: 'ListHall', ...query });

  beforeAll(async () => {
    owner = await createUser(Roles.ORGANIZER);
    const add = (title, day, extra = {}) =>
      createEvent(owner.user.id, { title, venue: 'ListHall Bucuresti', startsAt: new Date(`2099-03-${day}T18:00:00Z`), ...extra });
    await add('Charlie 100%', '01');
    await add('alpha', '02', { description: 'with ROCK music' });
    await add('Bravo', '03');
    await add('Delta', '03');
    await add('Echo', '04', { venue: 'ListHall Cluj' });
    await add('Hidden draft', '02', { status: EventStatus.DRAFT });
    await add('Hidden cancelled', '02', { status: EventStatus.CANCELLED });
  });

  it('shows only published events, by date by default', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 5 });
    expect(titles(res)).toEqual(['Charlie 100%', 'alpha', 'Bravo', 'Delta', 'Echo']);
  });

  it('sorts by title (ignoring case) and in both directions', async () => {
    expect(titles(await list({ sort: 'title' }))).toEqual(['alpha', 'Bravo', 'Charlie 100%', 'Delta', 'Echo']);
    expect(titles(await list({ sort: 'title', order: 'desc' }))[0]).toBe('Echo');
    expect(titles(await list({ order: 'desc' }))[0]).toBe('Echo');
  });

  it('filters by text, venue and date', async () => {
    expect(titles(await list({ q: 'rock' }))).toEqual(['alpha']);
    expect(titles(await list({ venue: 'listhall cluj' }))).toEqual(['Echo']);
    expect(titles(await list({ from: '2099-03-03', to: '2099-03-03' }))).toEqual(['Bravo', 'Delta']);
    expect(titles(await list({ from: '2099-03-03T18:00:01Z' }))).toEqual(['Echo']);
  });

  it('treats % and SQL fragments as plain text', async () => {
    expect(titles(await list({ q: '%' }))).toEqual(['Charlie 100%']);
    expect((await list({ q: "' OR 1=1 --" })).body.total).toBe(0);
  });

  it('pages do not overlap and together contain everything', async () => {
    const pages = await Promise.all([1, 2, 3, 4].map((page) => list({ page, pageSize: 2 })));
    expect(pages.map((p) => p.body.items.length)).toEqual([2, 2, 1, 0]);
    expect(pages.every((p) => p.body.total === 5)).toBe(true);
    expect(new Set(pages.flatMap(titles)).size).toBe(5);
  });

  it.each([
    { page: 0 },
    { pageSize: 101 },
    { sort: 'capacity' },
    { order: 'up' },
    { from: 'soon' },
    { from: '2099-03-05', to: '2099-03-01' },
  ])('400 for %j', async (query) => {
    expect((await list(query)).status).toBe(400);
  });

  it('/mine shows an organizer their own events in any status; admins see everyone', async () => {
    const mine = await api.get('/api/events/mine').set(owner.auth);
    expect(mine.body.total).toBe(7);
    expect(mine.body.items.every((e) => e.organizerId === owner.user.id)).toBe(true);

    const drafts = await api.get('/api/events/mine?status=DRAFT').set(owner.auth);
    expect(titles(drafts)).toEqual(['Hidden draft']);

    const all = await api.get('/api/events/mine').set(admin.auth);
    expect(all.body.total).toBe(await Event.count());

    expect((await api.get('/api/events/mine').set(alice.auth)).status).toBe(403);
    expect((await api.get('/api/events/mine')).status).toBe(401);
  });
});

describe('database constraints', () => {
  const rejected = { parent: { message: expect.stringMatching(/constraint failed/) } };

  it.each([
    ["UPDATE events SET status = 'BOGUS'"],
    ['UPDATE events SET price_cents = -1'],
    ['UPDATE events SET capacity = 0'],
    ["UPDATE users SET role = 'ROOT'"],
    ['UPDATE events SET organizer_id = 999999'],
  ])('rejects %s', async (sql) => {
    await expect(db.sequelize.query(sql)).rejects.toMatchObject(rejected);
  });
});
