import { describe, it, expect } from 'vitest';
import { Mutex } from '../../src/config/database.js';

describe('Mutex', () => {
  it('runs critical sections one at a time, in FIFO order', async () => {
    const mutex = new Mutex();
    const log = [];
    let inside = 0;
    let maxInside = 0;
    const task = (id, ms) =>
      mutex.runExclusive(async () => {
        inside += 1;
        maxInside = Math.max(maxInside, inside);
        log.push(`start-${id}`);
        await new Promise((r) => setTimeout(r, ms));
        log.push(`end-${id}`);
        inside -= 1;
        return id;
      });

    const results = await Promise.all([task(1, 20), task(2, 5), task(3, 1)]);
    expect(results).toEqual([1, 2, 3]);
    expect(maxInside).toBe(1);
    expect(log).toEqual(['start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3']);
  });

  it('releases the lock when the critical section throws', async () => {
    const mutex = new Mutex();
    await expect(mutex.runExclusive(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(mutex.runExclusive(async () => 'ok')).resolves.toBe('ok');
  });
});
