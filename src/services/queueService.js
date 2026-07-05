'use strict';

const { redis } = require('../config/redis');

const PURCHASE_QUEUE_KEY = 'purchase_queue';
const DLQ_KEY = 'dlq:purchase_queue';
const REQUEST_STATUS_PREFIX = 'request:';
const REQUEST_TTL_SECONDS = 86400; // 24 hours

/**
 * Push a purchase payload onto the FIFO Redis purchase queue (RPUSH appends to the tail).
 * Also initialises a request-status key so the order can be polled immediately.
 *
 * @param {Object} payload - The order payload to enqueue.
 * @param {string} payload.requestId - Unique identifier for this purchase attempt.
 * @param {string} payload.productId - UUID of the product being purchased.
 * @param {string} payload.userId - Identifier of the purchasing user.
 * @param {number} payload.quantity - Number of units requested.
 * @param {number} payload.pricePaid - Unit price at time of purchase.
 * @returns {Promise<void>}
 */
const enqueueOrder = async (payload) => {
  const serialised = JSON.stringify(payload);
  await redis.rpush(PURCHASE_QUEUE_KEY, serialised);

  // Persist initial status so GET /api/orders/:request_id can respond immediately
  const statusPayload = JSON.stringify({
    requestId: payload.requestId,
    status: 'processing',
    productId: payload.productId,
    userId: payload.userId,
    orderId: null,
    purchaseTime: null,
  });
  await redis.set(
    `${REQUEST_STATUS_PREFIX}${payload.requestId}`,
    statusPayload,
    'EX',
    REQUEST_TTL_SECONDS
  );
};

/**
 * Blocking pop from the head of the purchase queue.
 * Waits up to `timeoutSeconds` for a message before returning null.
 *
 * @param {number} [timeoutSeconds=5] - How long to block waiting for a message.
 * @returns {Promise<Object|null>} Parsed order payload or null on timeout.
 */
const dequeueOrder = async (timeoutSeconds = 5) => {
  const result = await redis.blpop(PURCHASE_QUEUE_KEY, timeoutSeconds);
  if (!result) return null;
  const [, value] = result;
  return JSON.parse(value);
};

/**
 * Push a failed order to the dead-letter queue for later inspection or replay.
 *
 * @param {Object} payload - The original order payload that failed.
 * @param {string} errorMessage - Human-readable error description.
 * @returns {Promise<void>}
 */
const enqueueToDeadLetter = async (payload, errorMessage) => {
  const dlqPayload = JSON.stringify({ payload, errorMessage, failedAt: new Date().toISOString() });
  await redis.rpush(DLQ_KEY, dlqPayload);
  console.error(`[QueueService] Order ${payload.requestId} sent to DLQ: ${errorMessage}`);
};

/**
 * Update the Redis request-status key once the order has been confirmed (or failed).
 *
 * @param {string} requestId - The request identifier.
 * @param {Object} update - Fields to merge into the stored status object.
 * @returns {Promise<void>}
 */
const updateRequestStatus = async (requestId, update) => {
  const key = `${REQUEST_STATUS_PREFIX}${requestId}`;
  const existing = await redis.get(key);
  const base = existing ? JSON.parse(existing) : { requestId };
  const merged = { ...base, ...update };
  await redis.set(key, JSON.stringify(merged), 'EX', REQUEST_TTL_SECONDS);
};

/**
 * Retrieve the current status of a purchase request from Redis.
 *
 * @param {string} requestId - The request identifier to look up.
 * @returns {Promise<Object|null>} Status object or null if not found.
 */
const getRequestStatus = async (requestId) => {
  const raw = await redis.get(`${REQUEST_STATUS_PREFIX}${requestId}`);
  return raw ? JSON.parse(raw) : null;
};

module.exports = {
  PURCHASE_QUEUE_KEY,
  DLQ_KEY,
  enqueueOrder,
  dequeueOrder,
  enqueueToDeadLetter,
  updateRequestStatus,
  getRequestStatus,
};
