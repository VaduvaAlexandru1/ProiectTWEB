import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { Roles } from '../models/index.js';
import * as ctrl from '../controllers/reservation.controller.js';
import {
  createHoldBody,
  idParam,
  listReservationsQuery,
  listTicketsQuery,
} from '../validators/reservation.schemas.js';

export const eventReservationsRouter = Router({ mergeParams: true });
export const reservationsRouter = Router();
export const ticketsRouter = Router();

// POST /api/events/:eventId/reservations   (header: Idempotency-Key)
eventReservationsRouter.post(
  '/',
  requireAuth,
  requireRole(Roles.USER),
  validate({ params: idParam('eventId'), body: createHoldBody }),
  ctrl.createHold,
);

reservationsRouter.use(requireAuth);
reservationsRouter.get('/me', validate({ query: listReservationsQuery }), ctrl.listMine);
reservationsRouter.get('/:id', validate({ params: idParam('id') }), ctrl.getOne);
reservationsRouter.post('/:id/confirm', requireRole(Roles.USER), validate({ params: idParam('id') }), ctrl.confirm);
reservationsRouter.post(
  '/:id/cancel',
  requireRole(Roles.USER, Roles.ADMIN),
  validate({ params: idParam('id') }),
  ctrl.cancel,
);

ticketsRouter.use(requireAuth);
ticketsRouter.get('/me', validate({ query: listTicketsQuery }), ctrl.listMyTickets);
ticketsRouter.get('/:id', validate({ params: idParam('id') }), ctrl.getTicket);
