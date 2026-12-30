import { describe, it, expect, vi, afterEach } from 'vitest';
import * as paymentService from '../../src/services/paymentService.js';
import { startPaymentReconciliationJob } from '../../src/jobs/paymentReconciliationJob.js';

describe('paymentReconciliationJob', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('runs periodically, skips recent payments, survives errors and stops cleanly', async () => {
    vi.useFakeTimers();
    const spy = vi
      .spyOn(paymentService, 'reconcilePayments')
      .mockResolvedValueOnce(1)
      .mockRejectedValueOnce(new Error('db busy'));
    const logger = { info: vi.fn(), error: vi.fn() };

    const stop = startPaymentReconciliationJob({ intervalMs: 100, logger });
    await vi.advanceTimersByTimeAsync(100);
    expect(spy).toHaveBeenCalledWith({ before: new Date(Date.now() - 100) });
    await vi.advanceTimersByTimeAsync(100);
    stop();
    await vi.advanceTimersByTimeAsync(300);

    expect(spy).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
