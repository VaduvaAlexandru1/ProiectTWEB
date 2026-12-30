/**
 * Reproducible synthetic seed. Usage: npm run seed  (drops and recreates all tables!)
 * NOTE (Phase 1): minimal seed; data model owner (Radu) can extend it.
 */
import { initDb, closeDb, User, Roles, Event, EventStatus } from '../src/models/index.js';
import { hashPassword } from '../src/services/authService.js';

const DEMO_PASSWORD = 'Password123!';

await initDb({ force: true });
const passwordHash = await hashPassword(DEMO_PASSWORD);

const [admin, organizer] = await User.bulkCreate([
  { email: 'admin@demo.test', name: 'Admin Demo', role: Roles.ADMIN, passwordHash },
  { email: 'organizer@demo.test', name: 'Organizer Demo', role: Roles.ORGANIZER, passwordHash },
]);
await User.bulkCreate(
  Array.from({ length: 5 }, (_, i) => ({
    email: `user${i + 1}@demo.test`,
    name: `User ${i + 1}`,
    role: Roles.USER,
    passwordHash,
  })),
);

const day = 24 * 60 * 60 * 1000;
const events = [
  ['Rock Night', 'Arenele Romane', 500, 12000],
  ['Jazz in the Park', 'Parcul Herastrau', 200, 8000],
  ['Tech Conference 2027', 'Palatul Parlamentului', 1000, 25000],
  ['Stand-up Comedy', 'Club Control', 80, 5000],
  ['Last Seats Concert', 'Sala Mica', 5, 6000], // tiny capacity for concurrency demos
];
await Event.bulkCreate(
  events.map(([title, venue, capacity, priceCents], i) => ({
    organizerId: organizer.id,
    title,
    venue,
    description: `${title} — demo event`,
    startsAt: new Date(Date.now() + (i + 7) * day),
    capacity,
    seatsAvailable: capacity,
    priceCents,
    status: EventStatus.PUBLISHED,
  })),
);
await Event.create({
  organizerId: organizer.id,
  title: 'Draft Festival',
  venue: 'TBA',
  startsAt: new Date(Date.now() + 60 * day),
  capacity: 300,
  status: EventStatus.DRAFT,
});

console.log(`Seeded: admin=${admin.email}, organizer=${organizer.email}, users user1..5@demo.test`);
console.log(`Password for all demo accounts: ${DEMO_PASSWORD}`);
await closeDb();
