'use strict';

const { redis } = require('../config/redis');

const RATE_LIMIT_MAX = parseInt(process.env.RATE_LIMIT_MAX, 10) || 5;
const RATE_LIMIT_WINDOW_SECONDS = parseInt(process.env.RATE_LIMIT_WINDOW_SECONDS, 10) || 60;

/**
 * Generate the Redis key for a user's rate-limit counter within the current time window.
 * The window is calculated as the current UTC minute (floor division of epoch seconds by window).
 *
 * @param {string} userId - The user identifier from the request body.
 * @returns {string} Redis key, e.g. "ratelimit:user123:27123456".
 */
const rateLimitKey = (userId) => {
  const window = Math.floor(Date.now() / 1000 / RATE_LIMIT_WINDOW_SECONDS);
  return `ratelimit:${userId}:${window}`;
};

/**
 * Express middleware that enforces per-user purchase rate limiting via Redis.
 *
 * - Reads `user_id` from the request body.
 * - Uses an atomic INCR + EXPIRE pattern to count requests per time window.
 * - Allows the request through if Redis is unavailable (fail-open strategy).
 * - Returns HTTP 429 with a `Retry-After` header when the limit is exceeded.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>}
 */
const rateLimiter = async (req, res, next) => {
  const userId = req.body && req.body.user_id;

  if (!userId) {
    // Missing user_id is a validation concern handled downstream; skip rate limiting
    return next();
  }

  const key = rateLimitKey(userId);

  try {
    const count = await redis.incr(key);
    // Set the TTL only on the first request in the window to avoid resetting it
    if (count === 1) {
      await redis.expire(key, RATE_LIMIT_WINDOW_SECONDS);
    }

    if (count > RATE_LIMIT_MAX) {
      // Calculate how many seconds remain in the current window
      const ttl = await redis.ttl(key);
      res.setHeader('Retry-After', ttl > 0 ? ttl : RATE_LIMIT_WINDOW_SECONDS);
      return res.status(429).json({
        error: 'Rate limit exceeded',
        message: `Maximum ${RATE_LIMIT_MAX} purchase requests per ${RATE_LIMIT_WINDOW_SECONDS} seconds`,
        retryAfter: ttl > 0 ? ttl : RATE_LIMIT_WINDOW_SECONDS,
      });
    }
  } catch (err) {
    // Fail open: log and allow the request if Redis is down
    console.error('[RateLimiter] Redis error, allowing request through:', err.message);
  }

  return next();
};

module.exports = { rateLimiter, rateLimitKey };
