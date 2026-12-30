import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { ValidationError, ValidationErrorItem, UniqueConstraintError, ForeignKeyConstraintError } from 'sequelize';
import { errorHandler } from '../../src/middleware/errorHandler.js';
import { AppError, badRequest, forbidden, unauthorized } from '../../src/utils/errors.js';

function run(err) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  errorHandler(err, {}, res, () => {});
  return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
}

describe('errorHandler', () => {
  it('maps AppError with and without details', () => {
    expect(run(badRequest('bad', [{ path: 'x' }]))).toEqual({
      status: 400,
      body: { error: { code: 'VALIDATION_ERROR', message: 'bad', details: [{ path: 'x' }] } },
    });
    expect(run(unauthorized()).status).toBe(401);
    expect(run(forbidden()).body.error).toEqual({ code: 'FORBIDDEN', message: 'Forbidden' });
  });

  it('maps ZodError to 400 with field paths', () => {
    const result = z.object({ a: z.number() }).safeParse({ a: 'x' });
    const { status, body } = run(result.error);
    expect(status).toBe(400);
    expect(body.error.details[0].path).toBe('a');
  });

  it('maps Sequelize errors', () => {
    expect(run(new UniqueConstraintError({})).status).toBe(409);
    expect(run(new ForeignKeyConstraintError({})).status).toBe(400);
    const ve = new ValidationError('invalid', [new ValidationErrorItem('bad email', 'Validation error', 'email', 'x')]);
    expect(run(ve)).toMatchObject({ status: 400, body: { error: { details: [{ path: 'email' }] } } });
  });

  it('hides internals of unknown errors', () => {
    const { status, body } = run(new Error('SQLITE secret stack'));
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  it('AppError keeps its status/code', () => {
    expect(run(new AppError(418, 'TEAPOT', 'short and stout')).status).toBe(418);
  });
});
