/**
 * Reproducible synthetic seed. Usage: npm run seed  (drops and recreates all tables!)
 * Reservations go through the real services, so seats, tickets, payments and audit records are consistent.
 */
import { initDb, closeDb, User, Roles, Event, EventStatus } from '../src/models/index.js';
import { hashPassword } from '../src/services/authService.js';
import { cancelReservation, confirmReservation, createHold, sweepExpiredHolds } from '../src/services/reservationService.js';
import { paymentGateway } from '../src/integrations/paymentGateway.js';

const DEMO_PASSWORD = 'Password123!';
const DAY = 24 * 60 * 60 * 1000;

// The seed must not depend on the failure mode configured in .env.
paymentGateway.configure({ mode: 'success', latencyMs: 0 });

await initDb({ force: true });
const passwordHash = await hashPassword(DEMO_PASSWORD);

const account = (email, name, role) => ({ email: `${email}@demo.test`, name, role, passwordHash });
await User.bulkCreate([
  account('admin', 'Admin Demo', Roles.ADMIN),
  account('admin2', 'Admin Demo 2', Roles.ADMIN),
  account('admin3', 'Admin Demo 3', Roles.ADMIN),
  account('organizer', 'Organizer Demo', Roles.ORGANIZER),
  account('organizer2', 'Organizer Demo 2', Roles.ORGANIZER),
  account('organizer3', 'Organizer Demo 3', Roles.ORGANIZER),
  ...Array.from({ length: 5 }, (_, i) => account(`user${i + 1}`, `User ${i + 1}`, Roles.USER)),
]);
const byEmail = (name) => User.findOne({ where: { email: `${name}@demo.test` } });
const organizers = [await byEmail('organizer'), await byEmail('organizer2'), await byEmail('organizer3')];

const { PUBLISHED, DRAFT, CANCELLED } = EventStatus;
// [title, venue, capacity, priceCents, days from now, organizer index, status]
const events = [
  ['Rock Night', 'Arenele Romane', 500, 12000, 7, 0, PUBLISHED],
  ['Jazz in the Park', 'Parcul Herastrau', 200, 8000, 8, 0, PUBLISHED],
  ['Tech Conference 2027', 'Palatul Parlamentului', 1000, 25000, 9, 0, PUBLISHED],
  ['Stand-up Comedy', 'Club Control', 80, 5000, 10, 0, PUBLISHED],
  ['Last Seats Concert', 'Sala Mica', 5, 6000, 11, 0, PUBLISHED], // tiny capacity for concurrency demos
  ['Symphonic Gala', 'Ateneul Roman', 600, 15000, 14, 1, PUBLISHED],
  ['Indie Film Festival', 'Cinema Elvire Popesco', 150, 3500, 21, 1, PUBLISHED],
  ['Free Coding Workshop', 'ASE Bucuresti', 40, 0, 28, 2, PUBLISHED],
  ['Draft Festival', 'TBA', 300, 0, 60, 0, DRAFT],
  ['Theatre Premiere', 'Teatrul National', 250, 9000, 45, 1, DRAFT],
  ['Cancelled Open Air', 'Parcul Tineretului', 400, 7000, 30, 2, CANCELLED],
];
await Event.bulkCreate(
  events.map(([title, venue, capacity, priceCents, days, organizer, status]) => ({
    organizerId: organizers[organizer].id,
    title,
    venue,
    description: `${title} - demo event`,
    startsAt: new Date(Date.now() + days * DAY),
    capacity,
    seatsAvailable: capacity,
    priceCents,
    status,
  })),
);

// One reservation in each state. "Last Seats Concert" is left untouched for the concurrency demo.
const hold = async (userName, eventTitle, quantity, now) => {
  const user = await byEmail(userName);
  const event = await Event.findOne({ where: { title: eventTitle } });
  const idempotencyKey = `seed-${userName}-${event.id}`;
  const { reservation } = await createHold({ user, eventId: event.id, quantity, idempotencyKey, now });
  return { user, reservationId: reservation.id };
};

await hold('user4', 'Stand-up Comedy', 2, new Date(Date.now() - DAY)); // held yesterday...
await sweepExpiredHolds(); // ...so it is EXPIRED now
await confirmReservation(await hold('user1', 'Rock Night', 2));
await confirmReservation(await hold('user2', 'Jazz in the Park', 1));
const toCancel = await hold('user3', 'Rock Night', 3);
await confirmReservation(toCancel);
await cancelReservation(toCancel);
await hold('user1', 'Symphonic Gala', 2); // stays HELD for HOLD_TTL_SECONDS

console.log(`Seeded ${await User.count()} users, ${await Event.count()} events, 5 reservations`);
console.log('Accounts: admin, admin2, admin3, organizer, organizer2, organizer3, user1..user5 (@demo.test)');
console.log(`Password for all demo accounts: ${DEMO_PASSWORD}`);
await closeDb();
