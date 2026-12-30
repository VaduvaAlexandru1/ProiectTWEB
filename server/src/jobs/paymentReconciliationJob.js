import { reconcilePayments } from '../services/paymentService.js';

/**
 * Periodically settles payments left without a clear outcome (timeout, crash, refund that failed).
 * Payments touched during the last interval are skipped, so in-flight requests are left alone.
 */
export function startPaymentReconciliationJob({ intervalMs, logger = console } = {}) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return; // never overlap runs
    running = true;
    try {
      const settled = await reconcilePayments({ before: new Date(Date.now() - intervalMs) });
      if (settled > 0) logger.info?.(`[payments] settled ${settled} payment(s)`);
    } catch (err) {
      logger.error?.('[payments] reconciliation failed', err);
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
