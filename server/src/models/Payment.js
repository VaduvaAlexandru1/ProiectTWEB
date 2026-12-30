import { DataTypes, Model } from 'sequelize';

/**
 * PENDING   - charge requested, outcome not known yet (also after a timeout)
 * SUCCEEDED - charged, and the reservation was confirmed with it
 * FAILED    - definitely not charged; the client may retry
 * REFUNDED  - charged, then given back
 */
export const PaymentStatus = Object.freeze({
  PENDING: 'PENDING',
  SUCCEEDED: 'SUCCEEDED',
  FAILED: 'FAILED',
  REFUNDED: 'REFUNDED',
});

const STATUS_VALUES = Object.values(PaymentStatus);

export class Payment extends Model {}

export function initPayment(sequelize) {
  Payment.init(
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      // UNIQUE: one payment per reservation; a retry reuses the same row.
      reservationId: { type: DataTypes.INTEGER, allowNull: false, unique: true },
      // Reference received from the provider (null until we get an answer).
      externalRef: { type: DataTypes.STRING(100), allowNull: true, unique: true },
      amountCents: { type: 'INTEGER NOT NULL CHECK (amount_cents >= 0)', allowNull: false },
      status: {
        type: `TEXT NOT NULL CHECK (status IN (${STATUS_VALUES.map((v) => `'${v}'`).join(', ')}))`,
        allowNull: false,
        defaultValue: PaymentStatus.PENDING,
        validate: { isIn: [STATUS_VALUES] },
      },
      failureCode: { type: DataTypes.STRING(40), allowNull: true },
    },
    {
      sequelize,
      modelName: 'Payment',
      tableName: 'payments',
      underscored: true,
      // The reconciliation job looks up unsettled payments by status.
      indexes: [{ fields: ['status'] }],
    },
  );
  return Payment;
}
