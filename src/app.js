'use strict';

require('dotenv').config();
require('express-async-errors');

const express = require('express');
const { redis, testConnection: redisHealth } = require('./config/redis');
const { testConnection: pgHealth } = require('./config/database');
const { rateLimiter } = require('./middleware/rateLimiter');
const { validatePurchaseRequest, validateProductId, validateRequestId } = require('./middleware/validator');
const { purchase, getSaleStatus } = require('./controllers/saleController');
const { getOrder } = require('./controllers/orderController');
const { startReconciler } = require('./services/reconciler');

const app = express();
const PORT = parseInt(process.env.PORT, 10) || 3000;
const START_TIME = Date.now();

// ── Body parsing ─────────────────────────────────────────────────────────────
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// ── Security headers ─────────────────────────────────────────────────────────
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  next();
});

// ── Request logging ──────────────────────────────────────────────────────────
app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

// ── Health endpoint (no rate limiting) ───────────────────────────────────────
/**
 * GET /api/health
 * Returns connectivity status for Redis, PostgreSQL, and process uptime.
 */
app.get('/api/health', async (_req, res) => {
  const [redisOk, pgOk] = await Promise.all([redisHealth(), pgHealth()]);
  const uptimeSeconds = Math.floor((Date.now() - START_TIME) / 1000);

  return res.status(200).json({
    status: 'ok',
    redis: redisOk ? 'connected' : 'error',
    postgres: pgOk ? 'connected' : 'error',
    uptime_seconds: uptimeSeconds,
  });
});

// ── Sale status endpoint (no rate limiting) ───────────────────────────────────
/**
 * GET /api/sale/status/:product_id
 * Returns current stock levels and sale window metadata for a product.
 */
app.get('/api/sale/status/:product_id', validateProductId, getSaleStatus);

// ── Purchase endpoint (rate limited) ─────────────────────────────────────────
/**
 * POST /api/sale/purchase
 * Main flash sale purchase endpoint. Rate limited, validated, then queued.
 */
app.post('/api/sale/purchase', validatePurchaseRequest, rateLimiter, purchase);

// ── Order lookup ─────────────────────────────────────────────────────────────
/**
 * GET /api/orders/:request_id
 * Look up the current status of a purchase request.
 */
app.get('/api/orders/:request_id', validateRequestId, getOrder);

// ── 404 handler ───────────────────────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// ── Global error handler ──────────────────────────────────────────────────────
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error('[App] Unhandled error:', err.message, err.stack);
  res.status(500).json({ error: 'Internal server error', message: err.message });
});

// ── Start server ──────────────────────────────────────────────────────────────
const startServer = async () => {
  // Connect to Redis eagerly so the reconciler can run immediately
  try {
    await redis.connect();
    console.log('[App] Redis connection established');
  } catch (err) {
    console.warn('[App] Redis connect() threw (may already be connected):', err.message);
  }

  // Start background stock reconciler
  startReconciler();

  app.listen(PORT, () => {
    console.log(`[App] Flash Sale Simulator listening on port ${PORT}`);
    console.log(`[App] Environment: ${process.env.NODE_ENV || 'development'}`);
  });
};

// Graceful shutdown
const shutdown = async (signal) => {
  console.log(`[App] Received ${signal}, shutting down gracefully…`);
  try {
    await redis.quit();
  } catch (_err) { /* ignore */ }
  process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

startServer().catch((err) => {
  console.error('[App] Startup failed:', err.message);
  process.exit(1);
});

module.exports = app; // export for testing
