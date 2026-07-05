'use strict';

const { v4: uuidv4 } = require('uuid');
const { attemptStockReservation, getProductFromDB } = require('../services/stockService');
const { enqueueOrder } = require('../services/queueService');

/**
 * POST /api/sale/purchase
 *
 * Purchase flow:
 * 1. Check Redis stock (fast-path rejection on 0 stock).
 * 2. Validate the product exists and the sale window is active.
 * 3. Enqueue the order payload to the Redis purchase queue.
 * 4. Return HTTP 202 Accepted with a request_id for polling.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @returns {Promise<void>}
 */
const purchase = async (req, res) => {
  const { product_id, user_id, quantity = 1 } = req.body;

  // --- Step 1: Fast-path Redis stock check ---
  const reservation = await attemptStockReservation(product_id, quantity);
  if (!reservation.success) {
    if (reservation.reason === 'OUT_OF_STOCK') {
      return res.status(409).json({ error: 'Out of stock' });
    }
  }

  // --- Step 2: Verify product existence and sale window from PostgreSQL ---
  const product = await getProductFromDB(product_id);
  if (!product) {
    return res.status(404).json({ error: 'Product not found' });
  }

  const now = new Date();
  if (now > new Date(product.sale_end_time)) {
    return res.status(400).json({ error: 'Sale has ended' });
  }
  if (now < new Date(product.sale_start_time)) {
    return res.status(400).json({ error: 'Sale has not started yet' });
  }

  // --- Step 3: Enqueue order ---
  const requestId = uuidv4();
  const payload = {
    requestId,
    productId: product_id,
    userId: user_id,
    quantity,
    pricePaid: parseFloat(product.price),
    queuedAt: new Date().toISOString(),
  };

  await enqueueOrder(payload);

  // --- Step 4: Respond ---
  return res.status(202).json({
    request_id: requestId,
    message: 'Order queued',
    queued_at: payload.queuedAt,
  });
};

/**
 * GET /api/sale/status/:product_id
 *
 * Returns the current stock level and sale window status for a product.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @returns {Promise<void>}
 */
const getSaleStatus = async (req, res) => {
  const { product_id } = req.params;

  const product = await getProductFromDB(product_id);
  if (!product) {
    return res.status(404).json({ error: 'Product not found' });
  }

  const now = new Date();
  const saleActive =
    now >= new Date(product.sale_start_time) && now <= new Date(product.sale_end_time);

  return res.status(200).json({
    product_id: product.product_id,
    name: product.name,
    available_stock: parseInt(product.available_stock, 10),
    sold_stock: parseInt(product.sold_stock, 10),
    sale_active: saleActive,
    sale_ends_at: product.sale_end_time,
  });
};

module.exports = { purchase, getSaleStatus };
