import { User } from '../models/index.js';
import { AUTH_COOKIE, verifyToken } from '../services/authService.js';
import { unauthorized, forbidden } from '../utils/errors.js';

function extractToken(req) {
  const header = req.get('authorization');
  if (header?.startsWith('Bearer ')) return header.slice(7).trim();
  return req.cookies?.[AUTH_COOKIE];
}

/** Authenticates via httpOnly cookie (SPA) or Bearer token (tools/tests). Role is re-read from DB. */
export async function requireAuth(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) throw unauthorized();

    let payload;
    try {
      payload = verifyToken(token);
    } catch {
      throw unauthorized('Invalid or expired token');
    }

    const user = await User.findByPk(Number(payload.sub));
    if (!user) throw unauthorized('Invalid or expired token');

    req.user = { id: user.id, role: user.role, email: user.email, name: user.name };
    next();
  } catch (err) {
    next(err);
  }
}

/** For public pages: identifies the user when possible, otherwise continues as anonymous. */
export function optionalAuth(req, res, next) {
  if (!extractToken(req)) return next();
  return requireAuth(req, res, (err) => next(err?.status === 401 ? undefined : err));
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden('Insufficient role'));
    next();
  };
}
