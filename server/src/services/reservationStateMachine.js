import { conflict } from '../utils/errors.js';

export const ReservationStatus = Object.freeze({
  HELD: 'HELD',
  CONFIRMED: 'CONFIRMED',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED',
});

export const ReservationAction = Object.freeze({
  CONFIRM: 'confirm',
  EXPIRE: 'expire',
  CANCEL: 'cancel',
});

const TRANSITIONS = Object.freeze({
  [ReservationStatus.HELD]: {
    [ReservationAction.CONFIRM]: ReservationStatus.CONFIRMED,
    [ReservationAction.EXPIRE]: ReservationStatus.EXPIRED,
    [ReservationAction.CANCEL]: ReservationStatus.CANCELLED,
  },
  [ReservationStatus.CONFIRMED]: {
    [ReservationAction.CANCEL]: ReservationStatus.CANCELLED,
  },
  [ReservationStatus.EXPIRED]: {},
  [ReservationStatus.CANCELLED]: {},
});

export const SEAT_HOLDING_STATUSES = Object.freeze([ReservationStatus.HELD, ReservationStatus.CONFIRMED]);

export function isTerminal(status) {
  return Object.keys(TRANSITIONS[status] ?? {}).length === 0;
}

export function canTransition(from, action) {
  return Boolean(TRANSITIONS[from]?.[action]);
}

export function nextStatus(from, action) {
  const to = TRANSITIONS[from]?.[action];
  if (!to) {
    throw conflict('INVALID_TRANSITION', `Cannot ${action} a reservation in status ${from}`, { from, action });
  }
  return to;
}

export function sourceStatesFor(action) {
  return Object.entries(TRANSITIONS)
    .filter(([, actions]) => action in actions)
    .map(([state]) => state);
}
