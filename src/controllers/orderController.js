'use strict';

const { getRequestStatus } = require('../services/queueService');
const { pool } = require('../config/database');

/**
 * GET /api/orders/:request_id
 *
 * Look up an order by its request_id. The lookup strategy is:
 * 1. Check Redis for the status object (fast, covers "processing" state).
 * 2. If not found in Redis, check PostgreSQL orders table.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @returns {Promise<void>}
 */
const getOrder = async (req, res) => {
  const { request_id } = req.params;

  // --- Step 1: Check Redis for real-time status ---
  let status;
  try {
    status = await getRequestStatus(request_id);
  } catch (err) {
    console.warn('[OrderController] Redis lookup failed, falling back to PostgreSQL:', err.message);
  }

  if (status) {
    return res.status(200).json({
      request_id: status.requestId,
      status: status.status || 'processing',
      order_id: status.orderId || null,
      product_id: status.productId || null,
      user_id: status.userId || null,
      purchase_time: status.purchaseTime || null,
    });
  }

  // --- Step 2: Fall back to PostgreSQL ---
  const result = await pool.query(
    `SELECT order_id, request_id, product_id, user_id, quantity,
            price_paid, status, purchase_time
     FROM orders
     WHERE request_id = $1`,
    [request_id]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({ error: 'Order not found' });
  }

  const order = result.rows[0];
  return res.status(200).json({
    request_id: order.request_id,
    status: order.status,
    order_id: order.order_id,
    product_id: order.product_id,
    user_id: order.user_id,
    purchase_time: order.purchase_time,
  });
};

module.exports = { getOrder };
