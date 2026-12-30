import { DataTypes, Model } from 'sequelize';
import { AppError } from '../utils/errors.js';

/**
 * Append-only audit log.
 * NOTE (Phase 1): minimal version so reservations are audited transactionally.
 * Owner of the AUD package (Tudor) extends this (query API, more events, history).
 */
export class AuditLog extends Model {}

const immutable = () => {
  throw new AppError(403, 'AUDIT_IMMUTABLE', 'Audit records cannot be modified or deleted');
};

export function initAuditLog(sequelize) {
  AuditLog.init(
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      actorId: { type: DataTypes.INTEGER, allowNull: true }, // null = system (e.g. expiration job)
      action: { type: DataTypes.STRING(64), allowNull: false },
      entityType: { type: DataTypes.STRING(32), allowNull: false },
      entityId: { type: DataTypes.INTEGER, allowNull: false },
      outcome: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'SUCCESS' },
      before: { type: DataTypes.JSON, allowNull: true },
      after: { type: DataTypes.JSON, allowNull: true },
      metadata: { type: DataTypes.JSON, allowNull: true },
    },
    {
      sequelize,
      modelName: 'AuditLog',
      tableName: 'audit_logs',
      underscored: true,
      updatedAt: false,
      indexes: [{ fields: ['entity_type', 'entity_id'] }, { fields: ['actor_id'] }],
      hooks: {
        beforeUpdate: immutable,
        beforeDestroy: immutable,
        beforeBulkUpdate: immutable,
        beforeBulkDestroy: immutable,
      },
    },
  );
  return AuditLog;
}
