import { Op } from 'sequelize';
import { withWriteTransaction, Payment, PaymentStatus, Reservation } from '../models/index.js';
import { paymentGateway, PaymentError } from '../integrations/paymentGateway.js';
import { AppError } from '../utils/errors.js';
import { ReservationAction, ReservationStatus, nextStatus } from './reservationStateMachine.js';
import { AuditAction, recordAudit } from './auditService.js';

/**
 * Keeps our `payments` table in step with the external provider.
 *
 * The provider is always called OUTSIDE a DB transaction (it is slow and SQLite has one writer), so:
 *   1. the payment is saved as PENDING before the call: a crash or timeout leaves a trace;
 *   2. it becomes SUCCEEDED in the same transaction that confirms the reservation;
 *   3. whatever stays unsettled is resolved by reconcilePayments().
 */
const HTTP_STATUS = { PAYMENT_DECLINED: 402, PAYMENT_UNAVAILABLE: 502, PAYMENT_TIMEOUT: 504 };

const keyFor = (reservationId) => `reservation-${reservationId}`;

/** Changes the payment status and writes the audit record in the same transaction. */
async function setStatus(payment, changes, { action, actorId = null, outcome }, transaction) {
  const before = { status: payment.status };
  await payment.update(changes, { transaction });
  await recordAudit(
    {
      actorId,
      action,
      entityType: 'Payment',
      entityId: payment.id,
      outcome,
      before,
      after: { status: payment.status },
      metadata: {
        reservationId: payment.reservationId,
        externalRef: payment.externalRef,
        failureCode: payment.failureCode,
      },
    },
    transaction,
  );
}

/** Asks the provider for the money. On failure the reservation stays HELD and the client may retry. */
export async function chargeReservation({ reservationId, amountCents, actorId }) {
  await withWriteTransaction(async (transaction) => {
    const reservation = await Reservation.findByPk(reservationId, { transaction });
    nextStatus(reservation.status, ReservationAction.CONFIRM); // 409 if no longer HELD: do not charge

    const payment = await Payment.findOne({ where: { reservationId }, transaction });
    if (!payment) await Payment.create({ reservationId, amountCents }, { transaction });
    else await payment.update({ status: PaymentStatus.PENDING, failureCode: null }, { transaction });
  });

  try {
    return await paymentGateway.charge({ amountCents, idempotencyKey: keyFor(reservationId) });
  } catch (err) {
    if (!(err instanceof PaymentError)) throw err;
    await recordFailure({ reservationId, code: err.code, actorId });
    throw new AppError(HTTP_STATUS[err.code], err.code, err.message);
  }
}

function recordFailure({ reservationId, code, actorId }) {
  return withWriteTransaction(async (transaction) => {
    const payment = await Payment.findOne({ where: { reservationId }, transaction });
    // A parallel confirm of the same reservation may have settled it already.
    if (payment.status !== PaymentStatus.PENDING) return;
    // Only a decline proves that nothing was charged. After a timeout/provider error we do not know: stay PENDING.
    const status = code === 'PAYMENT_DECLINED' ? PaymentStatus.FAILED : PaymentStatus.PENDING;
    await setStatus(
      payment,
      { status, failureCode: code },
      { action: AuditAction.PAYMENT_FAILED, actorId, outcome: 'FAILURE' },
      transaction,
    );
  });
}

/** Called inside the transaction that confirms the reservation. */
export async function markPaid({ reservationId, ref, actorId, transaction }) {
  const payment = await Payment.findOne({ where: { reservationId }, transaction });
  await setStatus(
    payment,
    { status: PaymentStatus.SUCCEEDED, externalRef: ref, failureCode: null },
    { action: AuditAction.PAYMENT_SUCCEEDED, actorId },
    transaction,
  );
}

async function refund({ reservationId, ref, actorId = null }) {
  await paymentGateway.refund({ ref });
  await withWriteTransaction(async (transaction) => {
    const payment = await Payment.findOne({ where: { reservationId }, transaction });
    if (payment.status === PaymentStatus.REFUNDED) return;
    await setStatus(
      payment,
      { status: PaymentStatus.REFUNDED, externalRef: ref },
      { action: AuditAction.PAYMENT_REFUNDED, actorId },
      transaction,
    );
  });
}

/** Refund that never fails the caller: if the provider is down, reconcilePayments() retries it later. */
export async function tryRefund(args) {
  try {
    await refund(args);
  } catch (err) {
    if (!(err instanceof PaymentError)) throw err;
  }
}

/**
 * Settles payments whose reservation is EXPIRED/CANCELLED but which are still PENDING or SUCCEEDED:
 * if the provider did charge them, the money is given back; otherwise they become FAILED.
 * Only looks at payments untouched since `before`, to stay clear of requests still in progress.
 * @returns {Promise<number>} how many payments were settled
 */
export async function reconcilePayments({ before = new Date() } = {}) {
  const unsettled = await Payment.findAll({
    where: {
      status: [PaymentStatus.PENDING, PaymentStatus.SUCCEEDED],
      updatedAt: { [Op.lte]: before },
    },
    include: [
      {
        model: Reservation,
        as: 'reservation',
        attributes: ['id'],
        where: { status: [ReservationStatus.EXPIRED, ReservationStatus.CANCELLED] },
      },
    ],
  });

  let settled = 0;
  for (const { reservationId, externalRef } of unsettled) {
    try {
      const charge = await paymentGateway.findCharge({ idempotencyKey: keyFor(reservationId) });
      const ref = charge?.ref ?? externalRef;
      if (ref) await refund({ reservationId, ref });
      else await markNotCharged(reservationId);
      settled += 1;
    } catch (err) {
      if (!(err instanceof PaymentError)) throw err;
      // Provider still down: try again on the next run.
    }
  }
  return settled;
}

function markNotCharged(reservationId) {
  return withWriteTransaction(async (transaction) => {
    const payment = await Payment.findOne({ where: { reservationId }, transaction });
    if (payment.status !== PaymentStatus.PENDING) return;
    await setStatus(
      payment,
      { status: PaymentStatus.FAILED },
      { action: AuditAction.PAYMENT_FAILED, outcome: 'FAILURE' },
      transaction,
    );
  });
}
