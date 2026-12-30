import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { initDb, closeDb, User, Roles, Event, EventStatus } from '../src/models/index.js';
import { signToken } from '../src/services/authService.js';
import { createApp } from '../src/app.js';
import { paymentGateway } from '../src/integrations/paymentGateway.js';

const DATA_DIR = path.resolve('data');
let userCounter = 0;
let keyCounter = 0;

/** Fresh file-based SQLite DB per test file (file storage is required for real per-transaction connections). */
export async function setupTestDb(name) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const storage = path.join(DATA_DIR, `test-${name}-${process.pid}.sqlite`);
  for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(storage + suffix, { force: true });
  await initDb({ storage, force: true });
  paymentGateway.reset();
  return storage;
}

export async function teardownTestDb(storage) {
  await closeDb();
  for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(storage + suffix, { force: true });
}

/** Starts one shared HTTP server so concurrent requests really hit the same process concurrently. */
export function startServer() {
  const server = createApp().listen(0);
  return { server, api: request(server), close: () => new Promise((r) => server.close(r)) };
}

export async function createUser(role = Roles.USER, overrides = {}) {
  userCounter += 1;
  const user = await User.create({
    email: `${role.toLowerCase()}${userCounter}-${Date.now()}@test.local`,
    name: `${role} ${userCounter}`,
    passwordHash: 'not-a-real-hash',
    role,
    ...overrides,
  });
  return { user, token: signToken(user), auth: { Authorization: `Bearer ${signToken(user)}` } };
}

export async function createEvent(organizerId, overrides = {}) {
  const capacity = overrides.capacity ?? 10;
  return Event.create({
    organizerId,
    title: 'Test Event',
    venue: 'Test Venue',
    startsAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
    priceCents: 5000,
    capacity,
    seatsAvailable: capacity,
    status: EventStatus.PUBLISHED,
    ...overrides,
  });
}

export const newKey = (prefix = 'key') => {
  keyCounter += 1;
  return `${prefix}-${process.pid}-${keyCounter}-${Math.random().toString(36).slice(2, 10)}`;
};
