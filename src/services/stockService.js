'use strict';

const { redis } = require('../config/redis');
const { pool } = require('../config/database');

const STOCK_KEY_PREFIX = 'stock:';
const STOCK_TTL_SECONDS = 3600; // 1 hour

/**
 * Build the Redis key for a product's stock counter.
 *
 * @param {string} productId - UUID of the product.
 * @returns {string} Redis key, e.g. "stock:abc-123".
 */
const stockKey = (productId) => `${STOCK_KEY_PREFIX}${productId}`;

/**
 * Seed the Redis stock counter for a product from the current PostgreSQL value.
 * Sets a TTL of 1 hour so stale keys expire automatically.
 *
 * @param {string} productId - UUID of the product to warm up.
 * @returns {Promise<number>} The stock count written to Redis.
 */
const warmupStockCache = async (productId) => {
  const result = await pool.query(
    'SELECT (total_stock - reserved_stock - sold_stock) AS available FROM products WHERE product_id = $1',
    [productId]
  );
  if (result.rows.length === 0) throw new Error(`Product ${productId} not found`);
  const available = parseInt(result.rows[0].available, 10);
  await redis.set(stockKey(productId), available, 'EX', STOCK_TTL_SECONDS);
  return available;
};

/**
 * Retrieve the current stock for a product from Redis.
 * Falls back to a PostgreSQL-sourced cache warm-up if the key is missing.
 *
 * @param {string} productId - UUID of the product.
 * @returns {Promise<number>} Current available stock.
 */
const getStockFromCache = async (productId) => {
  const raw = await redis.get(stockKey(productId));
  if (raw === null) {
    return await warmupStockCache(productId);
  }
  return parseInt(raw, 10);
};

/**
 * Atomically decrement the Redis stock counter by the given quantity.
 * Uses DECRBY so the operation is single-command and race-condition safe.
 *
 * @param {string} productId - UUID of the product.
 * @param {number} [quantity=1] - Number of units to reserve.
 * @returns {Promise<number>} The new stock value after decrement (may be negative on over-sell race).
 */
const decrementStockInCache = async (productId, quantity = 1) => {
  const newValue = await redis.decrby(stockKey(productId), quantity);
  // Refresh TTL on each successful mutation
  await redis.expire(stockKey(productId), STOCK_TTL_SECONDS);
  return newValue;
};

/**
 * Restore stock in Redis (used when the DB write fails so Redis isn't permanently wrong).
 *
 * @param {string} productId - UUID of the product.
 * @param {number} [quantity=1] - Units to restore.
 * @returns {Promise<void>}
 */
const restoreStockInCache = async (productId, quantity = 1) => {
  await redis.incrby(stockKey(productId), quantity);
};

/**
 * Fetch a product row from PostgreSQL including current stock and sale window.
 *
 * @param {string} productId - UUID of the product.
 * @returns {Promise<Object|null>} Product row or null if not found.
 */
const getProductFromDB = async (productId) => {
  const result = await pool.query(
    `SELECT product_id, name, price, total_stock, reserved_stock, sold_stock,
            sale_start_time, sale_end_time,
            (total_stock - reserved_stock - sold_stock) AS available_stock
     FROM products
     WHERE product_id = $1`,
    [productId]
  );
  return result.rows[0] || null;
};

/**
 * Core purchase stock-check flow.
 *
 * Steps:
 * 1. Check Redis cache first for a fast-path rejection when stock is 0.
 * 2. If Redis count allows, atomically decrement it.
 * 3. If post-decrement value is negative, immediately restore and reject.
 *
 * @param {string} productId - UUID of the product.
 * @param {number} [quantity=1] - Units requested.
 * @returns {Promise<{success: boolean, reason?: string}>}
 */
const attemptStockReservation = async (productId, quantity = 1) => {
  let currentStock;
  try {
    currentStock = await getStockFromCache(productId);
  } catch (err) {
    console.error('[StockService] Cache read error, falling through:', err.message);
    // If Redis is unavailable, allow the request to proceed to Postgres
    return { success: true };
  }

  if (currentStock <= 0) {
    return { success: false, reason: 'OUT_OF_STOCK' };
  }

  let newStock;
  try {
    newStock = await decrementStockInCache(productId, quantity);
  } catch (err) {
    console.error('[StockService] Cache decrement error:', err.message);
    return { success: true }; // Allow DB to be the authoritative check
  }

  if (newStock < 0) {
    // Over-decremented — restore the over-shoot
    await restoreStockInCache(productId, quantity);
    return { success: false, reason: 'OUT_OF_STOCK' };
  }

  return { success: true };
};

/**
 * Confirm a stock deduction in PostgreSQL using SELECT FOR UPDATE (optimistic locking).
 * If available stock is insufficient the transaction is rolled back.
 *
 * @param {import('pg').PoolClient} client - An active PostgreSQL client within a transaction.
 * @param {string} productId - UUID of the product.
 * @param {number} [quantity=1] - Units to permanently deduct.
 * @returns {Promise<{success: boolean, product?: Object, reason?: string}>}
 */
const confirmStockInDB = async (client, productId, quantity = 1) => {
  // SELECT FOR UPDATE acquires a row-level lock preventing concurrent modifications
  const result = await client.query(
    `SELECT product_id, name, price, total_stock, reserved_stock, sold_stock,
            sale_start_time, sale_end_time,
            (total_stock - reserved_stock - sold_stock) AS available_stock
     FROM products
     WHERE product_id = $1
     FOR UPDATE`,
    [productId]
  );

  if (result.rows.length === 0) {
    return { success: false, reason: 'PRODUCT_NOT_FOUND' };
  }

  const product = result.rows[0];
  const now = new Date();

  if (now > new Date(product.sale_end_time)) {
    return { success: false, reason: 'SALE_ENDED' };
  }

  if (now < new Date(product.sale_start_time)) {
    return { success: false, reason: 'SALE_NOT_STARTED' };
  }

  const availableStock = parseInt(product.available_stock, 10);
  if (availableStock < quantity) {
    return { success: false, reason: 'OUT_OF_STOCK' };
  }

  // Atomically increment sold_stock
  await client.query(
    'UPDATE products SET sold_stock = sold_stock + $1 WHERE product_id = $2',
    [quantity, productId]
  );

  return { success: true, product };
};

module.exports = {
  stockKey,
  warmupStockCache,
  getStockFromCache,
  decrementStockInCache,
  restoreStockInCache,
  getProductFromDB,
  attemptStockReservation,
  confirmStockInDB,
};
