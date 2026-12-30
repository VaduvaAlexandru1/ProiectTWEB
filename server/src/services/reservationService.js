import { randomBytes } from 'node:crypto';
import { Op } from 'sequelize';
import {
  db,
  withWriteTransaction,
  Event,
  EventStatus,
  Reservation,
  Ticket,
  TicketStatus,
  Roles,
} from '../models/index.js';
import { env } from '../config/env.js';
import { conflict, notFound } from '../utils/errors.js';
import { ReservationAction, ReservationStatus, nextStatus } from './reservationStateMachine.js';
import { AuditAction, recordAudit } from './auditService.js';
import { chargeReservation, markPaid, tryRefund } from './paymentService.js';

/**
 * Reservation & ticket business logic (CON package).
 *
 * Invariants:
 *  I1  sum(quantity of HELD + CONFIRMED reservations of an event) == capacity - seatsAvailable,
 *      and seatsAvailable >= 0  (no over-allocation; DB CHECK constraint enforces the bound).
 *  I2  A reservation leaves HELD exactly once: confirm and expire can never both succeed.
 *  I3  A confirmed reservation has exactly `quantity` tickets (UNIQUE(reservation_id, seq)).
 *  I4  Same (user, Idempotency-Key) never creates a second reservation.
 *
 * Technique: every state change is a conditional UPDATE (`... WHERE status = <expected>`)
 * inside a serialized BEGIN IMMEDIATE transaction; affected-row count decides the winner.
 */

const snapshot = (r) => ({
  status: r.status,
  quantity: r.quantity,
  expiresAt: r.expiresAt,
  eventId: r.eventId,
  userId: r.userId,
});

const newTicketCode = () => randomBytes(16).toString('hex');

function assertCanAccess(reservation, user) {
  // 404 (not 403) for other users' objects: do not reveal existence.
  if (!reservation || (reservation.userId !== user.id && user.role !== Roles.ADMIN)) {
    throw notFound('Reservation not found');
  }
}

/** Atomically decrement seats only if enough are left. Returns true on success. */
async function takeSeats(eventId, quantity, transaction) {
  const [affected] = await Event.update(
    { seatsAvailable: db.sequelize.literal(`seats_available - ${Number(quantity)}`) },
    {
      where: { id: eventId, status: EventStatus.PUBLISHED, seatsAvailable: { [Op.gte]: quantity } },
      transaction,
    },
  );
  return affected === 1;
}

async function releaseSeats(eventId, quantity, transaction) {
  // CHECK (seats_available <= capacity) makes an accidental double release fail loudly.
  await Event.update(
    { seatsAvailable: db.sequelize.literal(`seats_available + ${Number(quantity)}`) },
    { where: { id: eventId }, transaction },
  );
}

/**
 * Conditional transition: succeeds only if the row is still in `from`.
 * Extra `where` conditions (e.g. not expired) can be added.
 */
async function transition(reservation, action, changes, transaction, extraWhere = {}) {
  const from = reservation.status;
  const to = nextStatus(from, action);
  const [affected] = await Reservation.update(
    { ...changes, status: to },
    { where: { id: reservation.id, status: from, ...extraWhere }, transaction },
  );
  return affected === 1 ? to : null;
}

async function expireOne(reservation, now, transaction) {
  const to = await transition(reservation, ReservationAction.EXPIRE, { expiredAt: now }, transaction, {
    expiresAt: { [Op.lte]: now },
  });
  if (!to) return false;
  await releaseSeats(reservation.eventId, reservation.quantity, transaction);
  await recordAudit(
    {
      actorId: null,
      action: AuditAction.RESERVATION_EXPIRED,
      entityType: 'Reservation',
      entityId: reservation.id,
      before: snapshot(reservation),
      after: { ...snapshot(reservation), status: to },
    },
    transaction,
  );
  return true;
}

/**
 * Expires all HELD reservations whose hold time has passed (optionally for one event).
 * Must be called inside a write transaction.
 */
export async function expireDueHolds({ transaction, eventId, now = new Date() }) {
  const where = { status: ReservationStatus.HELD, expiresAt: { [Op.lte]: now } };
  if (eventId !== undefined) where.eventId = eventId;
  const due = await Reservation.findAll({ where, transaction, order: [['id', 'ASC']] });
  let count = 0;
  for (const reservation of due) {
    if (await expireOne(reservation, now, transaction)) count += 1;
  }
  return count;
}

/** Standalone sweep (used by the background job). */
export function sweepExpiredHolds(now = new Date()) {
  return withWriteTransaction((transaction) => expireDueHolds({ transaction, now }));
}

/**
 * Creates a temporary hold. Idempotent per (user, idempotencyKey).
 * @returns {{ reservation: Reservation, replayed: boolean }}
 */
export async function createHold({ user, eventId, quantity, idempotencyKey, now = new Date() }) {
  return withWriteTransaction(async (transaction) => {
    const existing = await Reservation.findOne({ where: { userId: user.id, idempotencyKey }, transaction });
    if (existing) {
      if (existing.eventId !== eventId || existing.quantity !== quantity) {
        throw conflict('IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was already used for a different request');
      }
      return { reservation: existing, replayed: true };
    }

    const event = await Event.findByPk(eventId, { transaction });
    if (!event) throw notFound('Event not found');
    if (event.status !== EventStatus.PUBLISHED) {
      throw conflict('EVENT_NOT_AVAILABLE', 'Event is not open for reservations');
    }
    if (new Date(event.startsAt) <= now) {
      throw conflict('EVENT_STARTED', 'Event has already started');
    }

    // Free seats from stale holds of this event first (lazy expiration, independent of the sweeper).
    await expireDueHolds({ transaction, eventId, now });

    if (!(await takeSeats(eventId, quantity, transaction))) {
      const fresh = await Event.findByPk(eventId, { transaction, attributes: ['seatsAvailable'] });
      throw conflict('SOLD_OUT', 'Not enough seats available', {
        requested: quantity,
        available: fresh?.seatsAvailable ?? 0,
      });
    }

    const reservation = await Reservation.create(
      {
        userId: user.id,
        eventId,
        quantity,
        status: ReservationStatus.HELD,
        expiresAt: new Date(now.getTime() + env.holdTtlSeconds * 1000),
        idempotencyKey,
      },
      { transaction },
    );

    await recordAudit(
      {
        actorId: user.id,
        action: AuditAction.RESERVATION_HELD,
        entityType: 'Reservation',
        entityId: reservation.id,
        after: snapshot(reservation),
        metadata: { idempotencyKey },
      },
      transaction,
    );

    return { reservation, replayed: false };
  });
}

/**
 * Confirms a HELD, non-expired reservation: charges payment, then issues tickets.
 * The external payment call is made OUTSIDE the DB lock; the final conditional UPDATE
 * decides whether confirmation or expiration wins. If expiration won, the charge is refunded.
 */
export async function confirmReservation({ user, reservationId, now = () => new Date() }) {
  const reservation = await Reservation.findByPk(reservationId, { include: [{ model: Event, as: 'event' }] });
  assertCanAccess(reservation, user);
  if (reservation.userId !== user.id) throw notFound('Reservation not found'); // only the owner pays

  // Fast-fail for obviously invalid transitions (authoritative check happens again below).
  nextStatus(reservation.status, ReservationAction.CONFIRM);
  if (new Date(reservation.expiresAt) <= now()) {
    await withWriteTransaction((t) => expireOne(reservation, now(), t));
    throw conflict('RESERVATION_EXPIRED', 'Reservation hold has expired');
  }

  const payment = await chargeReservation({
    reservationId: reservation.id,
    amountCents: reservation.event.priceCents * reservation.quantity,
    actorId: user.id,
  });

  const outcome = await withWriteTransaction(async (transaction) => {
    const at = now();
    const current = await Reservation.findByPk(reservation.id, { transaction });

    if (current.status === ReservationStatus.HELD && new Date(current.expiresAt) <= at) {
      await expireOne(current, at, transaction);
      return { kind: 'expired' };
    }
    if (current.status !== ReservationStatus.HELD) {
      return { kind: 'invalid', status: current.status, paymentRef: current.paymentRef };
    }

    const to = await transition(
      current,
      ReservationAction.CONFIRM,
      { confirmedAt: at, paymentRef: payment.ref },
      transaction,
      { expiresAt: { [Op.gt]: at } },
    );
    if (!to) return { kind: 'invalid', status: current.status, paymentRef: current.paymentRef };

    await markPaid({ reservationId: current.id, ref: payment.ref, actorId: user.id, transaction });

    const tickets = await Ticket.bulkCreate(
      Array.from({ length: current.quantity }, (_, i) => ({
        reservationId: current.id,
        eventId: current.eventId,
        userId: current.userId,
        seq: i + 1,
        code: newTicketCode(),
        status: TicketStatus.VALID,
      })),
      { transaction },
    );

    await recordAudit(
      {
        actorId: user.id,
        action: AuditAction.RESERVATION_CONFIRMED,
        entityType: 'Reservation',
        entityId: current.id,
        before: snapshot(current),
        after: { ...snapshot(current), status: to },
        metadata: { paymentRef: payment.ref },
      },
      transaction,
    );
    for (const ticket of tickets) {
      await recordAudit(
        {
          actorId: user.id,
          action: AuditAction.TICKET_ISSUED,
          entityType: 'Ticket',
          entityId: ticket.id,
          after: { status: ticket.status, reservationId: current.id, seq: ticket.seq },
        },
        transaction,
      );
    }
    return { kind: 'confirmed' };
  });

  if (outcome.kind !== 'confirmed') {
    // Confirmation lost the race (e.g. expired or cancelled): refund only if another confirm did NOT commit this paymentRef.
    const adoptedByWinner = outcome.status === ReservationStatus.CONFIRMED && outcome.paymentRef === payment.ref;
    if (!adoptedByWinner) {
      await tryRefund({ reservationId: reservation.id, ref: payment.ref });
    }
    if (outcome.kind === 'expired') throw conflict('RESERVATION_EXPIRED', 'Reservation hold has expired');
    throw conflict('INVALID_TRANSITION', `Cannot confirm a reservation in status ${outcome.status}`, {
      from: outcome.status,
      action: ReservationAction.CONFIRM,
    });
  }

  return getReservation({ user, reservationId: reservation.id });
}

/**
 * Cancels one reservation inside an existing write transaction: releases seats, cancels tickets, audits.
 * Shared by reservation cancellation and event cancellation. The caller refunds after commit.
 */
export async function cancelInTransaction({ reservation, user, now, transaction, metadata = {} }) {
  const wasConfirmed = reservation.status === ReservationStatus.CONFIRMED;
  const to = await transition(reservation, ReservationAction.CANCEL, { cancelledAt: now }, transaction);
  if (!to) throw conflict('CONCURRENT_MODIFICATION', 'Reservation was modified concurrently, retry');

  await releaseSeats(reservation.eventId, reservation.quantity, transaction);

  if (wasConfirmed) {
    const tickets = await Ticket.findAll({
      where: { reservationId: reservation.id, status: TicketStatus.VALID },
      transaction,
    });
    await Ticket.update(
      { status: TicketStatus.CANCELLED },
      { where: { reservationId: reservation.id, status: TicketStatus.VALID }, transaction },
    );
    for (const ticket of tickets) {
      await recordAudit(
        {
          actorId: user.id,
          action: AuditAction.TICKET_CANCELLED,
          entityType: 'Ticket',
          entityId: ticket.id,
          before: { status: TicketStatus.VALID },
          after: { status: TicketStatus.CANCELLED },
        },
        transaction,
      );
    }
  }

  await recordAudit(
    {
      actorId: user.id,
      action: AuditAction.RESERVATION_CANCELLED,
      entityType: 'Reservation',
      entityId: reservation.id,
      before: snapshot(reservation),
      after: { ...snapshot(reservation), status: to },
      metadata: { byRole: user.role, ...metadata },
    },
    transaction,
  );

  return { reservationId: reservation.id, paymentRef: reservation.paymentRef };
}

/** Cancels a HELD or CONFIRMED reservation (owner or ADMIN). Releases seats, cancels tickets. */
export async function cancelReservation({ user, reservationId, now = new Date() }) {
  const result = await withWriteTransaction(async (transaction) => {
    const reservation = await Reservation.findByPk(reservationId, { transaction });
    assertCanAccess(reservation, user);
    return cancelInTransaction({ reservation, user, now, transaction });
  });

  if (result.paymentRef) await tryRefund({ reservationId, ref: result.paymentRef, actorId: user.id });
  return getReservation({ user, reservationId });
}

export async function getReservation({ user, reservationId }) {
  const reservation = await Reservation.findByPk(reservationId, {
    include: [
      { model: Event, as: 'event', attributes: ['id', 'title', 'venue', 'startsAt', 'priceCents'] },
      { model: Ticket, as: 'tickets' },
    ],
    order: [[{ model: Ticket, as: 'tickets' }, 'seq', 'ASC']],
  });
  assertCanAccess(reservation, user);
  return reservation;
}

export async function listMyReservations({ user, status, page, pageSize }) {
  const where = { userId: user.id };
  if (status) where.status = status;
  const { rows, count } = await Reservation.findAndCountAll({
    where,
    include: [{ model: Event, as: 'event', attributes: ['id', 'title', 'venue', 'startsAt'] }],
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: pageSize,
    offset: (page - 1) * pageSize,
  });
  return { items: rows, page, pageSize, total: count };
}

export async function listMyTickets({ user, status, page, pageSize }) {
  const where = { userId: user.id };
  if (status) where.status = status;
  const { rows, count } = await Ticket.findAndCountAll({
    where,
    include: [{ model: Event, as: 'event', attributes: ['id', 'title', 'venue', 'startsAt'] }],
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: pageSize,
    offset: (page - 1) * pageSize,
  });
  return { items: rows, page, pageSize, total: count };
}

export async function getTicket({ user, ticketId }) {
  const ticket = await Ticket.findByPk(ticketId, {
    include: [
      { model: Event, as: 'event', attributes: ['id', 'title', 'venue', 'startsAt'] },
      { model: Reservation, as: 'reservation', attributes: ['id', 'status', 'quantity', 'confirmedAt'] },
    ],
  });
  if (!ticket || (ticket.userId !== user.id && user.role !== Roles.ADMIN)) throw notFound('Ticket not found');
  return ticket;
}
