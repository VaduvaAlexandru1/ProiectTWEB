import { describe, it, expect } from 'vitest';
import {
  ReservationAction as A,
  ReservationStatus as S,
  canTransition,
  isTerminal,
  nextStatus,
  sourceStatesFor,
  SEAT_HOLDING_STATUSES,
} from '../../src/services/reservationStateMachine.js';
import { AppError } from '../../src/utils/errors.js';

describe('reservation state machine', () => {
  it.each([
    [S.HELD, A.CONFIRM, S.CONFIRMED],
    [S.HELD, A.EXPIRE, S.EXPIRED],
    [S.HELD, A.CANCEL, S.CANCELLED],
    [S.CONFIRMED, A.CANCEL, S.CANCELLED],
  ])('%s --%s--> %s is allowed', (from, action, to) => {
    expect(canTransition(from, action)).toBe(true);
    expect(nextStatus(from, action)).toBe(to);
  });

  it.each([
    [S.CONFIRMED, A.CONFIRM],
    [S.CONFIRMED, A.EXPIRE],
    [S.EXPIRED, A.CONFIRM],
    [S.EXPIRED, A.CANCEL],
    [S.EXPIRED, A.EXPIRE],
    [S.CANCELLED, A.CONFIRM],
    [S.CANCELLED, A.CANCEL],
    [S.CANCELLED, A.EXPIRE],
  ])('%s --%s--> is rejected with 409 INVALID_TRANSITION', (from, action) => {
    expect(canTransition(from, action)).toBe(false);
    try {
      nextStatus(from, action);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect(err.status).toBe(409);
      expect(err.code).toBe('INVALID_TRANSITION');
      expect(err.details).toEqual({ from, action });
    }
  });

  it('rejects unknown states and actions', () => {
    expect(canTransition('BOGUS', A.CONFIRM)).toBe(false);
    expect(canTransition(S.HELD, 'teleport')).toBe(false);
    expect(() => nextStatus('BOGUS', A.CONFIRM)).toThrow(AppError);
  });

  it('identifies terminal states', () => {
    expect(isTerminal(S.EXPIRED)).toBe(true);
    expect(isTerminal(S.CANCELLED)).toBe(true);
    expect(isTerminal(S.HELD)).toBe(false);
    expect(isTerminal(S.CONFIRMED)).toBe(false);
    expect(isTerminal('BOGUS')).toBe(true);
  });

  it('lists source states for each action', () => {
    expect(sourceStatesFor(A.CONFIRM)).toEqual([S.HELD]);
    expect(sourceStatesFor(A.EXPIRE)).toEqual([S.HELD]);
    expect(sourceStatesFor(A.CANCEL).sort()).toEqual([S.CONFIRMED, S.HELD].sort());
  });

  it('only HELD and CONFIRMED occupy seats', () => {
    expect([...SEAT_HOLDING_STATUSES].sort()).toEqual([S.CONFIRMED, S.HELD]);
  });
});
