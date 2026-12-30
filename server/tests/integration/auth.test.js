import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setupTestDb, teardownTestDb, startServer } from '../helpers.js';

let storage;
let srv;

beforeAll(async () => {
  storage = await setupTestDb('auth');
  srv = startServer();
});

afterAll(async () => {
  await srv.close();
  await teardownTestDb(storage);
});

describe('auth (minimal Phase 1 endpoints)', () => {
  const creds = { email: 'Dana@Example.com', name: 'Dana', password: 'S3cure-pass' };

  it('registers a USER, sets an httpOnly cookie and never returns the hash', async () => {
    const res = await srv.api.post('/api/auth/register').send({ ...creds, role: 'ADMIN' });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'dana@example.com', role: 'USER' });
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.headers['set-cookie'][0]).toMatch(/access_token=.*HttpOnly/i);
  });

  it('rejects duplicate email and invalid payloads', async () => {
    expect((await srv.api.post('/api/auth/register').send(creds)).status).toBe(409);
    expect((await srv.api.post('/api/auth/register').send({ ...creds, email: 'nope' })).status).toBe(400);
    expect((await srv.api.post('/api/auth/register').send({ ...creds, email: 'x@y.com', password: 'short' })).status).toBe(400);
  });

  it('logs in with cookie session, exposes /me and logs out', async () => {
    const agent = (await import('supertest')).default.agent(srv.server);
    const login = await agent.post('/api/auth/login').send({ email: creds.email, password: creds.password });
    expect(login.status).toBe(200);
    expect(login.body.token).toBeTruthy();

    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('dana@example.com');

    expect((await agent.post('/api/auth/logout')).status).toBe(204);
  });

  it('same 401 for wrong password and unknown email', async () => {
    const wrong = await srv.api.post('/api/auth/login').send({ email: creds.email, password: 'wrong-pass' });
    const unknown = await srv.api.post('/api/auth/login').send({ email: 'ghost@example.com', password: 'whatever1' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });
});

describe('app plumbing', () => {
  it('health check', async () => {
    expect((await srv.api.get('/api/health')).body).toEqual({ status: 'ok' });
  });

  it('unknown routes return the standard error shape', async () => {
    const res = await srv.api.get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('sets security headers and hides x-powered-by', async () => {
    const res = await srv.api.get('/api/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});
