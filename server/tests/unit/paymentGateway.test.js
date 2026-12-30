import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { paymentGateway } from '../../src/integrations/paymentGateway.js';

const request = { amountCents: 1000, idempotencyKey: 'key-1' };

describe('payment gateway simulator', () => {
  beforeEach(() => paymentGateway.reset());
  afterAll(() => paymentGateway.reset());

  it('the same key returns the same charge, a different key a new one', async () => {
    const first = await paymentGateway.charge(request);
    expect(first).toMatchObject({ status: 'SUCCEEDED', ref: expect.stringMatching(/^pay_/) });
    expect(await paymentGateway.charge(request)).toEqual(first);
    expect((await paymentGateway.charge({ ...request, idempotencyKey: 'key-2' })).ref).not.toBe(first.ref);
  });

  it('a refunded key is never charged again', async () => {
    const { ref } = await paymentGateway.charge(request);
    expect(await paymentGateway.refund({ ref })).toEqual({ ref, status: 'REFUNDED' });
    expect(await paymentGateway.refund({ ref })).toEqual({ ref, status: 'REFUNDED' });
    expect(await paymentGateway.charge(request)).toEqual({ ref, status: 'REFUNDED' });
  });

  it.each([
    ['decline', 'PAYMENT_DECLINED', false],
    ['error', 'PAYMENT_UNAVAILABLE', false],
    ['timeout', 'PAYMENT_TIMEOUT', false],
    ['lost-response', 'PAYMENT_TIMEOUT', true],
  ])('mode %s throws %s (charged: %s)', async (mode, code, charged) => {
    paymentGateway.configure({ mode, timeoutMs: 20 });
    await expect(paymentGateway.charge(request)).rejects.toMatchObject({ name: 'PaymentError', code });
    paymentGateway.configure({ mode: 'success' });
    expect((await paymentGateway.findCharge(request)) !== null).toBe(charged);
  });

  it('gives up when the provider is slower than the timeout, although the charge lands later', async () => {
    paymentGateway.configure({ latencyMs: 60, timeoutMs: 20 });
    await expect(paymentGateway.charge(request)).rejects.toMatchObject({ code: 'PAYMENT_TIMEOUT' });
    expect(paymentGateway.getChargeByKey('key-1')).toBeNull();
    await new Promise((r) => setTimeout(r, 80));
    expect(paymentGateway.getChargeByKey('key-1').status).toBe('SUCCEEDED');
  });
});
