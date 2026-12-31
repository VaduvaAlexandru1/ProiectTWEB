import { DataTypes, Model } from 'sequelize';

export const TicketStatus = Object.freeze({ VALID: 'VALID', CANCELLED: 'CANCELLED', USED: 'USED' });

const STATUS_VALUES = Object.values(TicketStatus);

export class Ticket extends Model {}

export function initTicket(sequelize) {
  Ticket.init(
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      reservationId: { type: DataTypes.INTEGER, allowNull: false },
      eventId: { type: DataTypes.INTEGER, allowNull: false },
      userId: { type: DataTypes.INTEGER, allowNull: false },
      // Seat index inside the reservation (1..quantity)
      seq: { type: DataTypes.INTEGER, allowNull: false },
      code: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      status: {
        type: `TEXT NOT NULL CHECK (status IN (${STATUS_VALUES.map((v) => `'${v}'`).join(', ')}))`,
        allowNull: false,
        defaultValue: TicketStatus.VALID,
        validate: { isIn: [STATUS_VALUES] },
      },
    },
    {
      sequelize,
      modelName: 'Ticket',
      tableName: 'tickets',
      underscored: true,
      indexes: [
        // Avoid duplicate tickets for the same reservation.
        { unique: true, fields: ['reservation_id', 'seq'] },
        { fields: ['user_id'] },
        { fields: ['event_id'] },
      ],
    },
  );
  return Ticket;
}
