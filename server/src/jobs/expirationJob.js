import { sweepExpiredHolds } from '../services/reservationService.js';

/**
 * Periodically expires HELD reservations past their expiresAt and releases their seats.
 * Expiration is also applied lazily on hold/confirm, so correctness does not depend on timing.
 */
export function startExpirationJob({ intervalMs, logger = console } = {}) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return; // never overlap sweeps
    running = true;
    try {
      const expired = await sweepExpiredHolds();
      if (expired > 0) logger.info?.(`[expiration] expired ${expired} hold(s)`);
    } catch (err) {
      logger.error?.('[expiration] sweep failed', err);
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
