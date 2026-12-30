import { DataTypes, Model } from 'sequelize';

export const EventStatus = Object.freeze({ DRAFT: 'DRAFT', PUBLISHED: 'PUBLISHED', CANCELLED: 'CANCELLED' });

const STATUS_VALUES = Object.values(EventStatus);

export class Event extends Model {}

export function initEvent(sequelize) {
  Event.init(
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      organizerId: { type: DataTypes.INTEGER, allowNull: false },
      title: { type: DataTypes.STRING(200), allowNull: false, validate: { len: [1, 200] } },
      description: { type: DataTypes.TEXT, allowNull: true },
      venue: { type: DataTypes.STRING(200), allowNull: false },
      startsAt: { type: DataTypes.DATE, allowNull: false },
      priceCents: {
        type: 'INTEGER NOT NULL CHECK (price_cents >= 0)',
        allowNull: false,
        defaultValue: 0,
        validate: { min: 0 },
      },
      // DB-level CHECK constraints are the last line of defence for the capacity invariant.
      capacity: {
        type: 'INTEGER NOT NULL CHECK (capacity > 0)',
        allowNull: false,
        validate: { min: 1 },
      },
      seatsAvailable: {
        type: 'INTEGER NOT NULL CHECK (seats_available >= 0 AND seats_available <= capacity)',
        allowNull: false,
      },
      status: {
        // SQLite has no ENUM type, so the allowed values are enforced with a CHECK.
        type: `TEXT NOT NULL CHECK (status IN (${STATUS_VALUES.map((v) => `'${v}'`).join(', ')}))`,
        allowNull: false,
        defaultValue: EventStatus.DRAFT,
        validate: { isIn: [STATUS_VALUES] },
      },
    },
    {
      sequelize,
      modelName: 'Event',
      tableName: 'events',
      underscored: true,
      indexes: [{ fields: ['starts_at'] }, { fields: ['status'] }, { fields: ['organizer_id'] }],
      hooks: {
        beforeValidate(event) {
          if (event.isNewRecord && (event.seatsAvailable === undefined || event.seatsAvailable === null)) {
            event.seatsAvailable = event.capacity;
          }
        },
      },
    },
  );
  return Event;
}
