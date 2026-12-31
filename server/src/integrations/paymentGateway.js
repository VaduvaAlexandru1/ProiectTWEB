import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';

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

const state = { ...defaults(), charges: new Map() };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const never = () => new Promise(() => {});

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
