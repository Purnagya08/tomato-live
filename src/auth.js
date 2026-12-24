import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { pool } from './db.js';
import { config } from './config.js';
import { ApiError, parse } from './errors.js';
import { limit } from './ratelimit.js';

export const sign = (user) =>
  jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, { expiresIn: '12h' });

export const requireRole = (...roles) => (req, res, next) => {
  // browsers' EventSource cannot set headers, so the track stream also accepts ?token=
  const token = req.get('authorization')?.match(/^Bearer (.+)$/)?.[1] ??
    (req.path.endsWith('/track') ? req.query.token : undefined);
  try {
    req.user = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Missing or invalid token');
  }
  if (roles.length && !roles.includes(req.user.role)) {
    throw new ApiError(403, 'FORBIDDEN', 'Your role cannot do this');
  }
  next();
};

export const authRouter = Router();
authRouter.use(limit('auth', 20, 60, 'ip')); // slows down password guessing
const credentials = z.object({ email: z.string().email(), password: z.string().min(8).max(72) });

// admin is deliberately not self-registrable
authRouter.post('/register', async (req, res) => {
  const body = parse(credentials.extend({ role: z.enum(['customer', 'restaurant', 'rider']) }), req.body);
  const { rows } = await pool.query(
    `INSERT INTO users (role, email, password_hash) VALUES ($1,$2,$3)
     ON CONFLICT (email) DO NOTHING RETURNING id, role`,
    [body.role, body.email.toLowerCase(), await bcrypt.hash(body.password, 10)]);
  if (!rows[0]) throw new ApiError(409, 'EMAIL_TAKEN', 'Email already registered');
  res.status(201).json({ id: rows[0].id, token: sign(rows[0]) });
});

authRouter.post('/login', async (req, res) => {
  const body = parse(credentials, req.body);
  const { rows: [user] } = await pool.query('SELECT * FROM users WHERE email=$1', [body.email.toLowerCase()]);
  if (!user || !(await bcrypt.compare(body.password, user.password_hash))) {
    throw new ApiError(401, 'BAD_CREDENTIALS', 'Wrong email or password');
  }
  res.json({ id: user.id, token: sign(user) });
});
