import { Sequelize, Transaction } from 'sequelize';
import { env } from './env.js';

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
