import { Sequelize, Transaction } from 'sequelize';
import { env } from './env.js';

/**
 * SQLite + Sequelize setup.
 *
 * Concurrency notes (see docs/adr/001-concurrency.md):
 *  - Sequelize's sqlite dialect opens a NEW connection per transaction (file storage).
 *  - SQLite allows a single writer at a time. Concurrent BEGIN on separate connections
 *    would fail with SQLITE_BUSY, and a busy-timeout would block libuv threadpool threads
 *    (node-sqlite3 runs queries there), which can starve the lock holder.
 *  - Therefore write transactions are serialized in-process by `withWriteTransaction`
 *    (async mutex) and use BEGIN IMMEDIATE. Correctness does NOT depend on the mutex:
 *    conditional UPDATEs + CHECK/UNIQUE constraints still protect the invariants.
 */
export function createSequelize(storage = env.dbStorage) {
  const sequelize = new Sequelize({
    dialect: 'sqlite',
    storage,
    logging: false,
    transactionType: Transaction.TYPES.IMMEDIATE,
    retry: { match: [/SQLITE_BUSY/], max: 5 },
  });

  // Configure each new physical connection (busy timeout guards against other processes, e.g. seed script).
  const cm = sequelize.connectionManager;
  const originalGetConnection = cm.getConnection.bind(cm);
  const configured = new WeakSet();
  cm.getConnection = async (options) => {
    const connection = await originalGetConnection(options);
    if (!configured.has(connection)) {
      configured.add(connection);
      connection.configure('busyTimeout', env.sqliteBusyTimeoutMs);
    }
    return connection;
  };

  return sequelize;
}

/** Minimal promise-based mutex (FIFO). */
export class Mutex {
  #tail = Promise.resolve();

  async runExclusive(fn) {
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    const previous = this.#tail;
    this.#tail = previous.then(() => next);
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
