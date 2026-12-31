import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { Roles } from '../models/index.js';
import { AuditLog, Ticket, Reservation, Payment } from '../models/index.js';
import { Op } from 'sequelize';

/**
 * Admin Audit Router — GET /api/admin/audit
 * Admin-only paginated audit log query.
 * Supports filtering by entityType, entityId, actorId, action, outcome, and date range.
 */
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
  }
);

/**
 * Ticket History Router — GET /api/tickets/:id/history
 * Reconstructs the complete lifecycle of a ticket from audit logs.
 * Accessible by ticket owner or ADMIN.
 * Returns chronological audit entries for the ticket, its parent reservation,
 * sibling tickets, and the associated payment.
 */
export const ticketHistoryRouter = Router();

ticketHistoryRouter.get(
  '/:id/history',
  requireAuth,
  validate({ params: z.object({ id: z.coerce.number().int().positive() }) }),
  async (req, res, next) => {
    try {
      const ticketId = req.valid.params.id;

      // First, verify the ticket exists and user has access
      const ticket = await Ticket.findByPk(ticketId, {
        include: [
          { model: Reservation, as: 'reservation', attributes: ['id', 'quantity', 'status'] },
        ],
      });

      if (!ticket) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Ticket not found' },
        });
      }

      // Ownership check (same as getTicket in reservationService)
      if (ticket.userId !== req.user.id && req.user.role !== Roles.ADMIN) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Ticket not found' },
        });
      }

      const reservationId = ticket.reservationId;

      // Get all audit logs for this ticket
      const ticketLogs = await AuditLog.findAll({
        where: { entityType: 'Ticket', entityId: ticketId },
        order: [['createdAt', 'ASC'], ['id', 'ASC']],
      });

      // Get all audit logs for the parent reservation
      const reservationLogs = await AuditLog.findAll({
        where: { entityType: 'Reservation', entityId: reservationId },
        order: [['createdAt', 'ASC'], ['id', 'ASC']],
      });

      // Get all audit logs for OTHER tickets in the same reservation (for context, excluding current)
      const siblingTicketIds = (await Ticket.findAll({
        where: { reservationId, id: { [Op.ne]: ticketId } },
        attributes: ['id'],
      })).map((t) => t.id);

      const siblingTicketLogs = siblingTicketIds.length > 0
        ? await AuditLog.findAll({
            where: { entityType: 'Ticket', entityId: siblingTicketIds },
            order: [['createdAt', 'ASC'], ['id', 'ASC']],
          })
        : [];

      // Get payment audit logs for the reservation's payment
      const payment = await Payment.findOne({ where: { reservationId } });
      const paymentLogs = payment
        ? await AuditLog.findAll({
            where: { entityType: 'Payment', entityId: payment.id },
            order: [['createdAt', 'ASC'], ['id', 'ASC']],
          })
        : [];

      // Combine and sort all logs chronologically
      const allLogs = [...ticketLogs, ...reservationLogs, ...siblingTicketLogs, ...paymentLogs].sort((a, b) => {
        const timeDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        if (timeDiff !== 0) return timeDiff;
        return a.id - b.id;
      });

      // Build a structured history
      const history = {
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
        payment: payment ? {
          id: payment.id,
          status: payment.status,
          amountCents: payment.amountCents,
          externalRef: payment.externalRef,
        } : null,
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
      };

      res.json(history);
    } catch (err) {
      next(err);
    }
  }
);