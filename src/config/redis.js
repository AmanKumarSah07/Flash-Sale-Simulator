'use strict';

require('dotenv').config();
const Redis = require('ioredis');

/**
 * Shared ioredis client instance configured from environment variables.
 * `lazyConnect: true` prevents ioredis from throwing on import if Redis is not yet
 * reachable — the connection is established on the first command.
 */
const redis = new Redis({
  host: process.env.REDIS_HOST || 'localhost',
  port: parseInt(process.env.REDIS_PORT, 10) || 6379,
  lazyConnect: true,
  retryStrategy: (times) => {
    const delay = Math.min(times * 100, 3000);
    console.warn(`[Redis] Connection retry #${times}, next attempt in ${delay}ms`);
    return delay;
  },
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
  reconnectOnError: (err) => {
    const targetErrors = ['READONLY', 'ECONNRESET', 'ECONNREFUSED'];
    return targetErrors.some((e) => err.message.includes(e));
  },
});

redis.on('connect', () => console.log('[Redis] Connected'));
redis.on('ready', () => console.log('[Redis] Ready'));
redis.on('error', (err) => console.error('[Redis] Error:', err.message));
redis.on('close', () => console.warn('[Redis] Connection closed'));

/**
 * Test the Redis connection by issuing a PING command.
 *
 * @returns {Promise<boolean>} `true` if Redis responds with PONG, `false` otherwise.
 */
const testConnection = async () => {
  try {
    const result = await redis.ping();
    return result === 'PONG';
  } catch (_err) {
    return false;
  }
};

module.exports = { redis, testConnection };
