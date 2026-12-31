import { Router } from 'express';
import { z } from 'zod';
import { Op } from 'sequelize';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { Roles, AuditLog, Ticket, Reservation, Payment } from '../models/index.js';
import { notFound } from '../utils/errors.js';

export const adminAuditRouter = Router();

const adminAuditQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  entityType: z.string().trim().max(32).optional(),
  entityId: z.coerce.number().int().positive().optional(),
  actorId: z.coerce.number().int().positive().optional(),
  action: z.string().trim().max(64).optional(),
  outcome: z.string().trim().max(16).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

/** GET /api/admin/audit — paginated, filterable audit log query (ADMIN only). */
adminAuditRouter.get(
  '/',
  requireAuth,
  requireRole(Roles.ADMIN),
  validate({ query: adminAuditQuery }),
  async (req, res, next) => {
    try {
      const { page, pageSize, entityType, entityId, actorId, action, outcome, from, to } = req.valid.query;

      const where = {};
      if (entityType) where.entityType = entityType;
      if (entityId) where.entityId = entityId;
      if (actorId) where.actorId = actorId;
      if (action) where.action = action;
      if (outcome) where.outcome = outcome;
      if (from || to) {
        where.createdAt = {};
        if (from) where.createdAt[Op.gte] = new Date(from);
        if (to) where.createdAt[Op.lte] = new Date(to);
      }

      const { rows, count } = await AuditLog.findAndCountAll({
        where,
        order: [['createdAt', 'DESC'], ['id', 'DESC']],
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });

      res.json({ items: rows, page, pageSize, total: count });
    } catch (err) {
      next(err);
    }
  },
);

export const ticketHistoryRouter = Router();

/**
 * GET /api/tickets/:id/history — reconstructs a ticket's full lifecycle from audit records
 * (reservation, payment, ticket and sibling tickets from the same reservation).
 */
ticketHistoryRouter.get(
  '/:id/history',
  requireAuth,
  validate({ params: z.object({ id: z.coerce.number().int().positive() }) }),
  async (req, res, next) => {
    try {
      const ticketId = req.valid.params.id;
      const ticket = await Ticket.findByPk(ticketId, {
        include: [{ model: Reservation, as: 'reservation', attributes: ['id', 'quantity', 'status'] }],
      });

      if (!ticket || (ticket.userId !== req.user.id && req.user.role !== Roles.ADMIN)) {
        throw notFound('Ticket not found');
      }

      const { reservationId } = ticket;
      const ascOrder = [['createdAt', 'ASC'], ['id', 'ASC']];

      const [siblingTickets, payment, ticketLogs, reservationLogs] = await Promise.all([
        Ticket.findAll({ where: { reservationId, id: { [Op.ne]: ticketId } }, attributes: ['id'] }),
        Payment.findOne({ where: { reservationId } }),
        AuditLog.findAll({ where: { entityType: 'Ticket', entityId: ticketId }, order: ascOrder }),
        AuditLog.findAll({ where: { entityType: 'Reservation', entityId: reservationId }, order: ascOrder }),
      ]);

      const siblingIds = siblingTickets.map((t) => t.id);
      const [siblingTicketLogs, paymentLogs] = await Promise.all([
        siblingIds.length > 0
          ? AuditLog.findAll({ where: { entityType: 'Ticket', entityId: siblingIds }, order: ascOrder })
          : [],
        payment ? AuditLog.findAll({ where: { entityType: 'Payment', entityId: payment.id }, order: ascOrder }) : [],
      ]);

      const allLogs = [...ticketLogs, ...reservationLogs, ...siblingTicketLogs, ...paymentLogs].sort((a, b) => {
        const timeDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        return timeDiff !== 0 ? timeDiff : a.id - b.id;
      });

      res.json({
        ticket: {
          id: ticket.id,
          code: ticket.code,
          seq: ticket.seq,
          status: ticket.status,
          reservationId: ticket.reservationId,
          eventId: ticket.eventId,
          userId: ticket.userId,
          createdAt: ticket.createdAt,
        },
        reservation: {
          id: reservationId,
          quantity: ticket.reservation?.quantity ?? null,
          status: ticket.reservation?.status ?? null,
        },
        payment: payment
          ? {
              id: payment.id,
              status: payment.status,
              amountCents: payment.amountCents,
              externalRef: payment.externalRef,
            }
          : null,
        timeline: allLogs.map((log) => ({
          id: log.id,
          timestamp: log.createdAt,
          actorId: log.actorId,
          action: log.action,
          entityType: log.entityType,
          entityId: log.entityId,
          outcome: log.outcome,
          before: log.before,
          after: log.after,
          metadata: log.metadata,
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);
