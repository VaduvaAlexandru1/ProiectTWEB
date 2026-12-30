import { DataTypes, Model } from 'sequelize';
import { ReservationStatus } from '../services/reservationStateMachine.js';

export const MAX_SEATS_PER_RESERVATION = 10;

const STATUS_VALUES = Object.values(ReservationStatus);
const sqlList = (values) => values.map((v) => `'${v}'`).join(', ');

export class Reservation extends Model {}

export function initReservation(sequelize) {
  Reservation.init(
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      userId: { type: DataTypes.INTEGER, allowNull: false },
      eventId: { type: DataTypes.INTEGER, allowNull: false },
      quantity: {
        type: `INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND ${MAX_SEATS_PER_RESERVATION})`,
        allowNull: false,
        defaultValue: 1,
      },
      status: {
        type: `TEXT NOT NULL CHECK (status IN (${sqlList(STATUS_VALUES)}))`,
        allowNull: false,
        defaultValue: ReservationStatus.HELD,
        validate: { isIn: [STATUS_VALUES] },
      },
      expiresAt: { type: DataTypes.DATE, allowNull: false },
      confirmedAt: { type: DataTypes.DATE, allowNull: true },
      cancelledAt: { type: DataTypes.DATE, allowNull: true },
      expiredAt: { type: DataTypes.DATE, allowNull: true },
      idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
      paymentRef: { type: DataTypes.STRING(100), allowNull: true, unique: true },
    },
    {
      sequelize,
      modelName: 'Reservation',
      tableName: 'reservations',
      underscored: true,
      indexes: [
        // Same client retry (same key) can never create a second reservation.
        { unique: true, fields: ['user_id', 'idempotency_key'] },
        // Expiration sweeper scans HELD rows by expiry time.
        { fields: ['status', 'expires_at'] },
        { fields: ['event_id'] },
      ],
    },
  );
  return Reservation;
}
