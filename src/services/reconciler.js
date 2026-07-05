'use strict';

const { redis } = require('../config/redis');
const { pool } = require('../config/database');
const { stockKey } = require('./stockService');

const RECONCILE_INTERVAL_MS = parseInt(process.env.RECONCILE_INTERVAL_MS, 10) || 30000;

/**
 * Reconcile the Redis stock cache against PostgreSQL for all active products.
 *
 * For each product:
 *  1. Fetch the authoritative available stock from PostgreSQL.
 *  2. Read the current Redis counter.
 *  3. If they differ by more than 0, log a discrepancy and correct Redis.
 *
 * This guards against drift caused by crashes, Redis restarts, or application bugs.
 *
 * @returns {Promise<void>}
 */
const reconcileStock = async () => {
  console.log('[Reconciler] Starting stock reconciliation…');
  let client;
  try {
    client = await pool.connect();
    const { rows: products } = await client.query(
      `SELECT product_id,
              name,
              (total_stock - reserved_stock - sold_stock) AS db_available
       FROM products
       WHERE sale_end_time > NOW()`
    );

    if (products.length === 0) {
      console.log('[Reconciler] No active products to reconcile.');
      return;
    }

    for (const product of products) {
      const { product_id: productId, name, db_available } = product;
      const dbCount = parseInt(db_available, 10);

      const rawRedis = await redis.get(stockKey(productId));
      if (rawRedis === null) {
        // Key missing — seed it
        console.warn(`[Reconciler] Redis key missing for "${name}" (${productId}). Seeding to ${dbCount}.`);
        await redis.set(stockKey(productId), dbCount, 'EX', 3600);
        continue;
      }

      const redisCount = parseInt(rawRedis, 10);
      const discrepancy = Math.abs(redisCount - dbCount);

      if (discrepancy > 0) {
        console.warn(
          `[Reconciler] DISCREPANCY detected for "${name}" (${productId}): ` +
            `Redis=${redisCount}, PostgreSQL=${dbCount}, diff=${discrepancy}. Correcting Redis.`
        );
        await redis.set(stockKey(productId), dbCount, 'EX', 3600);
      } else {
        console.log(`[Reconciler] "${name}" (${productId}) ✓ in sync (stock=${dbCount})`);
      }
    }
  } catch (err) {
    console.error('[Reconciler] Error during reconciliation:', err.message);
  } finally {
    if (client) client.release();
  }
};

/**
 * Start the recurring stock reconciliation background job using setInterval.
 * Runs immediately on startup and then every `RECONCILE_INTERVAL_MS` milliseconds.
 *
 * @returns {NodeJS.Timeout} The interval handle (can be cleared with clearInterval).
 */
const startReconciler = () => {
  console.log(`[Reconciler] Scheduled every ${RECONCILE_INTERVAL_MS / 1000}s`);
  // Run once at startup
  reconcileStock().catch((err) => console.error('[Reconciler] Initial run failed:', err.message));
  return setInterval(() => {
    reconcileStock().catch((err) => console.error('[Reconciler] Interval run failed:', err.message));
  }, RECONCILE_INTERVAL_MS);
};

module.exports = { reconcileStock, startReconciler };
