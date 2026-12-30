import { AuditLog } from '../models/index.js';

/**
 * NOTE (Phase 1): minimal transactional audit writer (owner of AUD package: Tudor).
 * Always pass the same transaction as the business change, so the change and its
 * audit record commit or roll back together.
 */
export const AuditAction = Object.freeze({
  RESERVATION_HELD: 'RESERVATION_HELD',
  RESERVATION_CONFIRMED: 'RESERVATION_CONFIRMED',
  RESERVATION_EXPIRED: 'RESERVATION_EXPIRED',
  RESERVATION_CANCELLED: 'RESERVATION_CANCELLED',
  TICKET_ISSUED: 'TICKET_ISSUED',
  TICKET_CANCELLED: 'TICKET_CANCELLED',
});

export function recordAudit(
  { actorId = null, action, entityType, entityId, outcome = 'SUCCESS', before = null, after = null, metadata = null },
  transaction,
) {
  return AuditLog.create({ actorId, action, entityType, entityId, outcome, before, after, metadata }, { transaction });
}
