import { createSequelize, Mutex } from '../config/database.js';
import { initUser, User, Roles } from './User.js';
import { initEvent, Event, EventStatus } from './Event.js';
import { initReservation, Reservation, MAX_SEATS_PER_RESERVATION } from './Reservation.js';
import { initTicket, Ticket, TicketStatus } from './Ticket.js';
import { initPayment, Payment, PaymentStatus } from './Payment.js';
import { initAuditLog, AuditLog } from './AuditLog.js';

export const db = {
  sequelize: null,
  writeMutex: new Mutex(),
};

function associate() {
  // RESTRICT everywhere: deleting a user/event must never silently delete reservations, tickets or history.
  const fk = (foreignKey, as) => ({ foreignKey, as, onDelete: 'RESTRICT', onUpdate: 'CASCADE' });

  User.hasMany(Event, fk('organizerId', 'organizedEvents'));
  Event.belongsTo(User, fk('organizerId', 'organizer'));

  User.hasMany(Reservation, fk('userId', 'reservations'));
  Reservation.belongsTo(User, fk('userId', 'user'));

  Event.hasMany(Reservation, fk('eventId', 'reservations'));
  Reservation.belongsTo(Event, fk('eventId', 'event'));

  Reservation.hasOne(Payment, fk('reservationId', 'payment'));
  Payment.belongsTo(Reservation, fk('reservationId', 'reservation'));

  Reservation.hasMany(Ticket, fk('reservationId', 'tickets'));
  Ticket.belongsTo(Reservation, fk('reservationId', 'reservation'));
  Event.hasMany(Ticket, fk('eventId', 'tickets'));
  Ticket.belongsTo(Event, fk('eventId', 'event'));
  User.hasMany(Ticket, fk('userId', 'tickets'));
  Ticket.belongsTo(User, fk('userId', 'user'));
}

/**
 * Initializes models on a (new) Sequelize instance.
 * @param {{ storage?: string, sync?: boolean, force?: boolean }} opts
 */
export async function initDb({ storage, sync = true, force = false } = {}) {
  const sequelize = createSequelize(storage);
  initUser(sequelize);
  initEvent(sequelize);
  initReservation(sequelize);
  initTicket(sequelize);
  initPayment(sequelize);
  initAuditLog(sequelize);
  associate();

  await sequelize.authenticate();
  if (!String(sequelize.options.storage).includes(':memory:')) {
    await sequelize.query('PRAGMA journal_mode = WAL;');
  }
  if (sync) await sequelize.sync({ force });

  db.sequelize = sequelize;
  return sequelize;
}

export async function closeDb() {
  if (db.sequelize) {
    await db.sequelize.close();
    db.sequelize = null;
  }
}

/**
 * Runs `fn(transaction)` inside a serialized BEGIN IMMEDIATE transaction.
 * Use for every operation that mutates seat allocation or reservation state.
 */
export function withWriteTransaction(fn) {
  return db.writeMutex.runExclusive(() => db.sequelize.transaction((t) => fn(t)));
}

export {
  User,
  Roles,
  Event,
  EventStatus,
  Reservation,
  MAX_SEATS_PER_RESERVATION,
  Ticket,
  TicketStatus,
  Payment,
  PaymentStatus,
  AuditLog,
};
