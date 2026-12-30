import { randomUUID } from 'node:crypto';

/**
 * Local payment gateway simulator (zero cost, deterministic failures).
 * NOTE (Phase 1): minimal contract used by reservation confirmation.
 * Owner of the integration (Radu) extends it (rate limits, duplicate responses, retries).
 *
 * Contract:
 *   charge({ amountCents, idempotencyKey }) -> Promise<{ ref, status: 'SUCCEEDED' }>
 *     throws PaymentError(code = 'PAYMENT_DECLINED' | 'PAYMENT_TIMEOUT')
 *   refund({ ref }) -> Promise<{ ref, status: 'REFUNDED' }>
 *   Same idempotencyKey => same ref (no double charge).
 */
export class PaymentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PaymentError';
    this.code = code;
  }
}

const state = {
  mode: 'success', // 'success' | 'decline' | 'timeout'
  latencyMs: 0,
  charges: new Map(), // idempotencyKey -> { ref, amountCents, status }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const paymentGateway = {
  async charge({ amountCents, idempotencyKey }) {
    if (state.latencyMs) await sleep(state.latencyMs);

    const existing = state.charges.get(idempotencyKey);
    if (existing && existing.status === 'SUCCEEDED') return { ref: existing.ref, status: existing.status };

    if (state.mode === 'decline') throw new PaymentError('PAYMENT_DECLINED', 'Payment was declined');
    if (state.mode === 'timeout') throw new PaymentError('PAYMENT_TIMEOUT', 'Payment provider timed out');

    const charge = { ref: `pay_${randomUUID()}`, amountCents, status: 'SUCCEEDED' };
    state.charges.set(idempotencyKey, charge);
    return { ref: charge.ref, status: charge.status };
  },

  async refund({ ref }) {
    for (const charge of state.charges.values()) {
      if (charge.ref === ref) {
        charge.status = 'REFUNDED';
        return { ref, status: 'REFUNDED' };
      }
    }
    return { ref, status: 'UNKNOWN' };
  },

  /** Test/demo controls */
  configure({ mode, latencyMs } = {}) {
    if (mode !== undefined) state.mode = mode;
    if (latencyMs !== undefined) state.latencyMs = latencyMs;
  },
  reset() {
    state.mode = 'success';
    state.latencyMs = 0;
    state.charges.clear();
  },
  getCharge(ref) {
    return [...state.charges.values()].find((c) => c.ref === ref) ?? null;
  },
  getChargeByKey(idempotencyKey) {
    return state.charges.get(idempotencyKey) ?? null;
  },
};
