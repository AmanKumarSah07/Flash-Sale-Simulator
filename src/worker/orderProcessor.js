'use strict';

/**
 * orderProcessor.js — Queue worker process
 *
 * This process runs independently of the Express API server.
 * It continuously pops order payloads from the Redis purchase_queue,
 * performs the authoritative PostgreSQL write (with optimistic locking via
 * SELECT FOR UPDATE), and updates the request status in Redis.
 *
 * On PostgreSQL write failure the order is pushed to the dead-letter queue.
 */

require('dotenv').config();
const { pool } = require('../config/database');
const { redis } = require('../config/redis');
const { dequeueOrder, enqueueToDeadLetter, updateRequestStatus } = require('../services/queueService');
const { confirmStockInDB } = require('../services/stockService');

const PROCESSING_DELAY_MS = 50;

/** Worker running sentinel — set to false on shutdown signals. */
let workerRunning = true;

/**
 * Introduce an artificial delay to simulate real-world processing overhead.
 *
 * @param {number} ms - Milliseconds to wait.
 * @returns {Promise<void>}
 */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Process a single order payload:
 * 1. Begin a PostgreSQL transaction.
 * 2. Lock the product row with SELECT FOR UPDATE.
 * 3. Verify stock and sale window.
 * 4. Insert the confirmed order record.
 * 5. Commit and update the Redis status key.
 *
 * @param {Object} payload - The order payload dequeued from Redis.
 * @param {string} payload.requestId - Unique purchase request identifier.
 * @param {string} payload.productId - UUID of the product.
 * @param {string} payload.userId - Identifier of the purchasing user.
 * @param {number} payload.quantity - Units purchased.
 * @param {number} payload.pricePaid - Price locked at queue time.
 * @returns {Promise<void>}
 */
const processOrder = async (payload) => {
  const { requestId, productId, userId, quantity, pricePaid } = payload;
  console.log(`[Worker] Processing order ${requestId} for product ${productId}`);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Optimistic lock on the product row
    const { success, reason, product } = await confirmStockInDB(client, productId, quantity);

    if (!success) {
      await client.query('ROLLBACK');
      console.warn(`[Worker] Order ${requestId} rejected: ${reason}`);

      // Map DB rejection reason to a meaningful status
      const statusMap = {
        OUT_OF_STOCK: 'failed_out_of_stock',
        SALE_ENDED: 'failed_sale_ended',
        SALE_NOT_STARTED: 'failed_sale_not_started',
        PRODUCT_NOT_FOUND: 'failed_product_not_found',
      };
      await updateRequestStatus(requestId, { status: statusMap[reason] || 'failed' });
      return;
    }

    // Insert confirmed order
    const insertResult = await client.query(
      `INSERT INTO orders (request_id, product_id, user_id, quantity, price_paid, status)
       VALUES ($1, $2, $3, $4, $5, 'confirmed')
       RETURNING order_id, purchase_time`,
      [requestId, productId, userId, quantity, pricePaid || product.price]
    );

    const { order_id: orderId, purchase_time: purchaseTime } = insertResult.rows[0];

    await client.query('COMMIT');

    // Simulate processing latency
    await sleep(PROCESSING_DELAY_MS);

    // Update Redis status to confirmed
    await updateRequestStatus(requestId, {
      status: 'confirmed',
      orderId,
      purchaseTime: purchaseTime.toISOString(),
    });

    console.log(`[Worker] Order ${requestId} confirmed -> order_id=${orderId}`);
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      console.error('[Worker] ROLLBACK failed:', rollbackErr.message);
    }

    console.error(`[Worker] PostgreSQL write failed for ${requestId}:`, err.message);

    // Push to dead-letter queue
    await enqueueToDeadLetter(payload, err.message);

    // Also persist failure into the dead_letter_queue PostgreSQL table
    try {
      await pool.query(
        `INSERT INTO dead_letter_queue (payload, error_message)
         VALUES ($1, $2)`,
        [JSON.stringify(payload), err.message]
      );
    } catch (dlqErr) {
      console.error('[Worker] Failed to write DLQ to PostgreSQL:', dlqErr.message);
    }

    await updateRequestStatus(requestId, { status: 'failed' });
  } finally {
    client.release();
  }
};

/**
 * Main worker loop — continuously blocks on Redis BLPOP and processes orders.
 * Uses a sentinel variable so the loop can be cleanly stopped on shutdown.
 *
 * @returns {Promise<void>} This function runs until workerRunning is set to false.
 */
const startWorker = async () => {
  console.log('[Worker] Order processor started. Listening for jobs...');

  // Ensure Redis is connected before entering the loop
  try {
    await redis.connect();
  } catch (_err) {
    // May already be connected; ignore the error
  }

  // eslint-disable-next-line no-unmodified-loop-condition
  while (workerRunning) {
    try {
      const payload = await dequeueOrder(5);
      if (payload) {
        await processOrder(payload);
      }
    } catch (err) {
      console.error('[Worker] Unexpected error in main loop:', err.message);
      await sleep(1000); // Brief backoff before retrying
    }
  }

  console.log('[Worker] Exiting main loop.');
};

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('[Worker] Received SIGTERM, shutting down gracefully...');
  workerRunning = false;
  await pool.end();
  await redis.quit();
  process.exit(0);
});

process.on('SIGINT', async () => {
  console.log('[Worker] Received SIGINT, shutting down gracefully...');
  workerRunning = false;
  await pool.end();
  await redis.quit();
  process.exit(0);
});

startWorker().catch((err) => {
  console.error('[Worker] Fatal error, exiting:', err.message);
  process.exit(1);
});
