import { Router } from 'express';
import { z } from 'zod';
import { User, Roles } from '../models/index.js';
import { validate } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';
import {
  AUTH_COOKIE,
  authCookieOptions,
  hashPassword,
  signToken,
  verifyPassword,
} from '../services/authService.js';
import { AppError, unauthorized } from '../utils/errors.js';

/**
 * NOTE (Phase 1): minimal auth endpoints (owner: Tudor).
 * Public registration always creates a USER; privileged roles come from seed/admin.
 */
const router = Router();

const registerSchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
});

router.post('/register', validate({ body: registerSchema }), async (req, res, next) => {
  try {
    const { email, name, password } = req.valid.body;
    const exists = await User.findOne({ where: { email: email.toLowerCase() } });
    if (exists) throw new AppError(409, 'EMAIL_TAKEN', 'Email already registered');

    const user = await User.create({ email, name, passwordHash: await hashPassword(password), role: Roles.USER });
    res.cookie(AUTH_COOKIE, signToken(user), authCookieOptions);
    res.status(201).json({ user });
  } catch (err) {
    next(err);
  }
});

router.post('/login', validate({ body: loginSchema }), async (req, res, next) => {
  try {
    const { email, password } = req.valid.body;
    const user = await User.findOne({ where: { email: email.toLowerCase() } });
    // Same error for unknown email and wrong password (no user enumeration).
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      throw unauthorized('Invalid email or password');
    }
    const token = signToken(user);
    res.cookie(AUTH_COOKIE, token, authCookieOptions);
    res.json({ user, token });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', (req, res) => {
  res.clearCookie(AUTH_COOKIE, authCookieOptions);
  res.status(204).end();
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

export default router;
