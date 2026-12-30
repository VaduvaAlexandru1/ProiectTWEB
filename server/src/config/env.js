import 'dotenv/config';

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (Number.isNaN(value)) throw new Error(`Env var ${name} must be an integer`);
  return value;
}

const nodeEnv = process.env.NODE_ENV || 'development';

if (nodeEnv === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production');
}

const PAYMENT_MODES = ['success', 'decline', 'error', 'timeout', 'lost-response'];
const paymentMode = process.env.PAYMENT_MODE || 'success';
if (!PAYMENT_MODES.includes(paymentMode)) {
  throw new Error(`Env var PAYMENT_MODE must be one of: ${PAYMENT_MODES.join(', ')}`);
}

export const env = Object.freeze({
  nodeEnv,
  isTest: nodeEnv === 'test',
  port: int('PORT', 3000),
  jwtSecret: process.env.JWT_SECRET || 'dev-only-insecure-secret',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '2h',
  dbStorage: process.env.DB_STORAGE || './data/dev.sqlite',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  holdTtlSeconds: int('HOLD_TTL_SECONDS', 300),
  expirationSweepMs: int('EXPIRATION_SWEEP_MS', 5000),
  paymentMode,
  paymentLatencyMs: int('PAYMENT_LATENCY_MS', 0),
  paymentTimeoutMs: int('PAYMENT_TIMEOUT_MS', 3000),
  paymentReconcileMs: int('PAYMENT_RECONCILE_MS', 30000),
  sqliteBusyTimeoutMs: int('SQLITE_BUSY_TIMEOUT_MS', 5000),
});
