process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_TIMEOUT_MS = process.env.PAYMENT_TIMEOUT_MS || '400';
process.env.HOLD_TTL_SECONDS = process.env.HOLD_TTL_SECONDS || '300';
