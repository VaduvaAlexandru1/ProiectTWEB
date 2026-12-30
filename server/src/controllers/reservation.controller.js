import * as service from '../services/reservationService.js';
import { idempotencyKeySchema } from '../validators/reservation.schemas.js';

export async function createHold(req, res, next) {
  try {
    const idempotencyKey = idempotencyKeySchema.parse(req.get('Idempotency-Key'));
    const { reservation, replayed } = await service.createHold({
      user: req.user,
      eventId: req.valid.params.eventId,
      quantity: req.valid.body.quantity,
      idempotencyKey,
    });
    res.set('Idempotent-Replayed', String(replayed));
    res.status(replayed ? 200 : 201).json({ reservation });
  } catch (err) {
    next(err);
  }
}

export async function confirm(req, res, next) {
  try {
    const reservation = await service.confirmReservation({ user: req.user, reservationId: req.valid.params.id });
    res.json({ reservation });
  } catch (err) {
    next(err);
  }
}

export async function cancel(req, res, next) {
  try {
    const reservation = await service.cancelReservation({ user: req.user, reservationId: req.valid.params.id });
    res.json({ reservation });
  } catch (err) {
    next(err);
  }
}

export async function getOne(req, res, next) {
  try {
    const reservation = await service.getReservation({ user: req.user, reservationId: req.valid.params.id });
    res.json({ reservation });
  } catch (err) {
    next(err);
  }
}

export async function listMine(req, res, next) {
  try {
    res.json(await service.listMyReservations({ user: req.user, ...req.valid.query }));
  } catch (err) {
    next(err);
  }
}

export async function listMyTickets(req, res, next) {
  try {
    res.json(await service.listMyTickets({ user: req.user, ...req.valid.query }));
  } catch (err) {
    next(err);
  }
}

export async function getTicket(req, res, next) {
  try {
    const ticket = await service.getTicket({ user: req.user, ticketId: req.valid.params.id });
    res.json({ ticket });
  } catch (err) {
    next(err);
  }
}
