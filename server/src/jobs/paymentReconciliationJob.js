import { reconcilePayments } from '../services/paymentService.js';

export function startPaymentReconciliationJob({ intervalMs, logger = console } = {}) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return; // skip if previous run is still active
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
