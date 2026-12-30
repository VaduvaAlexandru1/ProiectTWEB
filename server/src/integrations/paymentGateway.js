import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';

/**
 * Payment gateway client + local provider simulator (zero cost, deterministic failures).
 *
 * Contract:
 *   charge({ amountCents, idempotencyKey }) -> { ref, status }
 *   refund({ ref })                         -> { ref, status: 'REFUNDED' }   (repeatable)
 *   findCharge({ idempotencyKey })          -> { ref, status } | null
 *
 *   Same idempotencyKey => same charge, so a retry can never charge twice.
 *   Failures are thrown as PaymentError with one of these codes:
 *     PAYMENT_DECLINED     card refused; certainly not charged
 *     PAYMENT_UNAVAILABLE  provider error
 *     PAYMENT_TIMEOUT      no answer within PAYMENT_TIMEOUT_MS; may or may not have been charged
 *
 * Simulated modes (env PAYMENT_MODE, or paymentGateway.configure in tests):
 *   success | decline | error
 *   timeout        the provider never gets the request and never answers
 *   lost-response  the provider DOES charge, but the answer to that first request never arrives
 *
 * Limitation: the simulator keeps its charges in memory, so they are lost on restart.
 */
export class PaymentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PaymentError';
    this.code = code;
  }
}

const defaults = () => ({
  mode: env.paymentMode,
  latencyMs: env.paymentLatencyMs,
  timeoutMs: env.paymentTimeoutMs,
});

const state = { ...defaults(), charges: new Map() }; // charges: idempotencyKey -> { ref, amountCents, status }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const never = () => new Promise(() => {});

/** Client side: stop waiting after timeoutMs. The provider may still finish the work later. */
async function withTimeout(promise) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new PaymentError('PAYMENT_TIMEOUT', 'Payment provider did not answer in time, please retry')),
      state.timeoutMs,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Provider side: applies latency and the failures that affect every operation. */
async function provider(operation) {
  const { mode, latencyMs } = state;
  if (latencyMs) await sleep(latencyMs);
  if (mode === 'error') throw new PaymentError('PAYMENT_UNAVAILABLE', 'Payment provider is unavailable, please retry');
  if (mode === 'timeout') return never();
  return operation(mode);
}

export const paymentGateway = {
  charge({ amountCents, idempotencyKey }) {
    return withTimeout(
      provider((mode) => {
        const existing = state.charges.get(idempotencyKey);
        if (existing) return { ref: existing.ref, status: existing.status };
        if (mode === 'decline') throw new PaymentError('PAYMENT_DECLINED', 'Payment was declined');

        const charge = { ref: `pay_${randomUUID()}`, amountCents, status: 'SUCCEEDED' };
        state.charges.set(idempotencyKey, charge);
        if (mode === 'lost-response') return never();
        return { ref: charge.ref, status: charge.status };
      }),
    );
  },

  refund({ ref }) {
    return withTimeout(
      provider(() => {
        // A ref from before a restart is unknown here (in-memory ledger); it is accepted as refunded.
        const charge = this.getCharge(ref);
        if (charge) charge.status = 'REFUNDED';
        return { ref, status: 'REFUNDED' };
      }),
    );
  },

  findCharge({ idempotencyKey }) {
    return withTimeout(
      provider(() => {
        const charge = state.charges.get(idempotencyKey);
        return charge ? { ref: charge.ref, status: charge.status } : null;
      }),
    );
  },

  /** Test/demo controls */
  configure(options = {}) {
    for (const key of ['mode', 'latencyMs', 'timeoutMs']) {
      if (options[key] !== undefined) state[key] = options[key];
    }
  },
  reset() {
    Object.assign(state, defaults());
    state.charges.clear();
  },
  getCharge(ref) {
    return [...state.charges.values()].find((c) => c.ref === ref) ?? null;
  },
  getChargeByKey(idempotencyKey) {
    return state.charges.get(idempotencyKey) ?? null;
  },
};
