import { redis } from './redis.js';
import { ApiError } from './errors.js';

// Fixed-window counter in Redis. Shared across instances, and it fails open if Redis hiccups.
export const limit = (name, max, windowSec, by = 'user') => async (req, res, next) => {
  try {
    const who = by === 'ip' ? req.ip : (req.user?.sub ?? req.ip);
    const key = `rl:${name}:${who}:${Math.floor(Date.now() / 1000 / windowSec)}`;
    const n = await redis.incr(key);
    if (n === 1) await redis.expire(key, windowSec);
    if (n > max) {
      res.set('Retry-After', String(windowSec));
      throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, slow down');
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    console.error('Rate limiter skipped:', err.message);
  }
  next();
};
