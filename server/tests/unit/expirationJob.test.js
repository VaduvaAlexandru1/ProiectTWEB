import { describe, it, expect, vi, afterEach } from 'vitest';
import * as reservationService from '../../src/services/reservationService.js';
import { startExpirationJob } from '../../src/jobs/expirationJob.js';

describe('expirationJob', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('runs sweepExpiredHolds periodically, logs when holds expire, and stops cleanly', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(reservationService, 'sweepExpiredHolds').mockResolvedValueOnce(2).mockResolvedValueOnce(0);
    const logger = { info: vi.fn(), error: vi.fn() };

    const stop = startExpirationJob({ intervalMs: 100, logger });
    await vi.advanceTimersByTimeAsync(250);
    stop();
    await vi.advanceTimersByTimeAsync(200);

    expect(spy).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('catches errors and prevents overlapping sweeps', async () => {
    vi.useFakeTimers();
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    const spy = vi
      .spyOn(reservationService, 'sweepExpiredHolds')
      .mockImplementationOnce(() => gate)
      .mockRejectedValueOnce(new Error('db busy'));
    const logger = { info: vi.fn(), error: vi.fn() };

    const stop = startExpirationJob({ intervalMs: 50, logger });
    await vi.advanceTimersByTimeAsync(160); // 3 ticks while first sweep is still running
    expect(spy).toHaveBeenCalledTimes(1);

    release(0);
    await vi.advanceTimersByTimeAsync(60); // next tick throws
    stop();

    expect(spy).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
