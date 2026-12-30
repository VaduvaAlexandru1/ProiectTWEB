import { Op, col, fn, where as sqlWhere } from 'sequelize';
import { db, withWriteTransaction, Event, EventStatus, Reservation, Roles } from '../models/index.js';
import { conflict, forbidden, notFound } from '../utils/errors.js';
import { AuditAction, recordAudit } from './auditService.js';
import { cancelInTransaction } from './reservationService.js';
import { tryRefund } from './paymentService.js';
import { SEAT_HOLDING_STATUSES } from './reservationStateMachine.js';

/**
 * Event management and public listing.
 *
 *   DRAFT ──publish──▶ PUBLISHED ──cancel──▶ CANCELLED
 *     └──────────────cancel──────────────────▶┘
 *
 * There is no delete: reservations, tickets and audit records point to the event, so it is cancelled instead.
 */

const snapshot = (e) => ({
  title: e.title,
  description: e.description,
  venue: e.venue,
  startsAt: e.startsAt,
  capacity: e.capacity,
  seatsAvailable: e.seatsAvailable,
  priceCents: e.priceCents,
  status: e.status,
});

const isManager = (event, user) => user?.role === Roles.ADMIN || (user?.role === Roles.ORGANIZER && event.organizerId === user.id);

/** Loads an event for modification; only its organizer or an ADMIN gets past this point. */
async function findManaged(eventId, user, transaction) {
  const event = await Event.findByPk(eventId, { transaction });
  // A draft of somebody else must look like it does not exist.
  if (!event || (!isManager(event, user) && event.status === EventStatus.DRAFT)) throw notFound('Event not found');
  if (!isManager(event, user)) throw forbidden('Only the organizer of this event can change it');
  return event;
}

function auditEvent({ user, action, event, before = null, metadata = null }, transaction) {
  return recordAudit(
    { actorId: user.id, action, entityType: 'Event', entityId: event.id, before, after: snapshot(event), metadata },
    transaction,
  );
}

/**
 * Case-insensitive "contains". instr() is used instead of LIKE so that % and _ typed by the user are plain text.
 * SQLite's lower() only handles ASCII: "rock" finds "Rock", but "ș" does not find "Ș".
 */
const contains = (column, text) => sqlWhere(fn('instr', fn('lower', col(column)), fn('lower', text)), { [Op.gt]: 0 });

async function findEvents(baseWhere, { q, venue, from, to, sort, order, page, pageSize }) {
  const conditions = [baseWhere];
  if (q) conditions.push({ [Op.or]: [contains('title', q), contains('description', q)] });
  if (venue) conditions.push(contains('venue', venue));
  if (from) conditions.push({ startsAt: { [Op.gte]: from } });
  if (to) conditions.push({ startsAt: { [Op.lte]: to } });

  const { rows, count } = await Event.findAndCountAll({
    where: { [Op.and]: conditions },
    // id breaks ties, so an event never shows up on two pages
    order: [[sort === 'title' ? fn('lower', col('title')) : sort, order], ['id', 'ASC']],
    limit: pageSize,
    offset: (page - 1) * pageSize,
  });
  return { items: rows, page, pageSize, total: count };
}

export function listPublishedEvents(query) {
  return findEvents({ status: EventStatus.PUBLISHED }, query);
}

/** Every status, including drafts: an organizer sees only their own events, an ADMIN sees all. */
export function listManagedEvents({ user, status, ...query }) {
  const where = {};
  if (user.role !== Roles.ADMIN) where.organizerId = user.id;
  if (status) where.status = status;
  return findEvents(where, query);
}

export async function getEvent({ user, eventId }) {
  const event = await Event.findByPk(eventId);
  if (!event || (event.status === EventStatus.DRAFT && !isManager(event, user))) throw notFound('Event not found');
  return event;
}

export function createEvent({ user, data }) {
  return withWriteTransaction(async (transaction) => {
    const event = await Event.create(
      { ...data, organizerId: user.id, seatsAvailable: data.capacity, status: EventStatus.DRAFT },
      { transaction },
    );
    await auditEvent({ user, action: AuditAction.EVENT_CREATED, event }, transaction);
    return event;
  });
}

export function updateEvent({ user, eventId, changes }) {
  return withWriteTransaction(async (transaction) => {
    const event = await findManaged(eventId, user, transaction);
    if (event.status === EventStatus.CANCELLED) throw conflict('EVENT_CANCELLED', 'A cancelled event cannot be changed');

    // The price is read when a hold is confirmed, so changing it now would surprise users who already hold seats.
    const priceChanges = changes.priceCents !== undefined && changes.priceCents !== event.priceCents;
    if (priceChanges && event.status !== EventStatus.DRAFT) {
      throw conflict('PRICE_LOCKED', 'The price cannot be changed after the event is published');
    }

    const before = snapshot(event);
    const { capacity, ...simpleChanges } = changes;
    if (capacity !== undefined) await changeCapacity(event, capacity, transaction);
    await Event.update(simpleChanges, { where: { id: event.id }, transaction });
    await event.reload({ transaction });

    await auditEvent({ user, action: AuditAction.EVENT_UPDATED, event, before }, transaction);
    return event;
  });
}

/**
 * Capacity and free seats move together, in one conditional UPDATE (same technique as takeSeats, see ADR 001).
 * It fails if the new capacity is below the number of seats already held or sold.
 */
async function changeCapacity(event, capacity, transaction) {
  const delta = Number(capacity) - event.capacity;
  const [affected] = await Event.update(
    { capacity, seatsAvailable: db.sequelize.literal(`seats_available + (${delta})`) },
    { where: { id: event.id, capacity: event.capacity, seatsAvailable: { [Op.gte]: -delta } }, transaction },
  );
  if (affected !== 1) {
    throw conflict('CAPACITY_TOO_LOW', 'Capacity cannot be lower than the seats already reserved', {
      requested: capacity,
      reserved: event.capacity - event.seatsAvailable,
    });
  }
}

function assertNotStarted(event, now) {
  if (new Date(event.startsAt) <= now) throw conflict('EVENT_STARTED', 'Event has already started');
}

export function publishEvent({ user, eventId, now = new Date() }) {
  return withWriteTransaction(async (transaction) => {
    const event = await findManaged(eventId, user, transaction);
    if (event.status !== EventStatus.DRAFT) {
      throw conflict('INVALID_TRANSITION', `Cannot publish an event in status ${event.status}`);
    }
    assertNotStarted(event, now);

    const before = snapshot(event);
    await event.update({ status: EventStatus.PUBLISHED }, { transaction });
    await auditEvent({ user, action: AuditAction.EVENT_PUBLISHED, event, before }, transaction);
    return event;
  });
}

/**
 * Cancels the event together with all its HELD/CONFIRMED reservations and tickets, in one transaction.
 * Refunds are sent after commit; the ones that fail are retried by the reconciliation job.
 */
export async function cancelEvent({ user, eventId, now = new Date() }) {
  const { event, cancelled } = await withWriteTransaction(async (transaction) => {
    const event = await findManaged(eventId, user, transaction);
    if (event.status === EventStatus.CANCELLED) {
      throw conflict('INVALID_TRANSITION', 'The event is already cancelled');
    }
    assertNotStarted(event, now);

    const before = snapshot(event);
    await event.update({ status: EventStatus.CANCELLED }, { transaction });

    const active = await Reservation.findAll({
      where: { eventId: event.id, status: SEAT_HOLDING_STATUSES },
      order: [['id', 'ASC']],
      transaction,
    });
    const cancelled = [];
    for (const reservation of active) {
      const metadata = { reason: 'EVENT_CANCELLED' };
      cancelled.push(await cancelInTransaction({ reservation, user, now, transaction, metadata }));
    }

    await event.reload({ transaction });
    await auditEvent(
      {
        user,
        action: AuditAction.EVENT_CANCELLED,
        event,
        before,
        metadata: { cancelledReservations: cancelled.length },
      },
      transaction,
    );
    return { event, cancelled };
  });

  const paid = cancelled.filter((r) => r.paymentRef);
  await Promise.all(paid.map((r) => tryRefund({ reservationId: r.reservationId, ref: r.paymentRef, actorId: user.id })));
  return event;
}
