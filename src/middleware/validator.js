'use strict';

/**
 * Validate the request body for the POST /api/sale/purchase endpoint.
 *
 * Required fields:
 * - `product_id` — non-empty string (UUID format expected but not strictly validated here)
 * - `user_id`    — non-empty string
 * - `quantity`   — integer equal to 1 (flash sales are single-unit only)
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {void}
 */
const validatePurchaseRequest = (req, res, next) => {
  const errors = [];
  const { product_id, user_id, quantity } = req.body || {};

  if (!product_id || typeof product_id !== 'string' || product_id.trim() === '') {
    errors.push({ field: 'product_id', message: 'product_id is required and must be a non-empty string' });
  }

  if (!user_id || typeof user_id !== 'string' || user_id.trim() === '') {
    errors.push({ field: 'user_id', message: 'user_id is required and must be a non-empty string' });
  }

  if (quantity !== undefined && quantity !== 1 && quantity !== '1') {
    errors.push({ field: 'quantity', message: 'quantity must be 1 (flash sales are single-unit only)' });
  }

  if (errors.length > 0) {
    return res.status(422).json({ error: 'Invalid request', details: errors });
  }

  // Normalise
  req.body.product_id = product_id.trim();
  req.body.user_id = user_id.trim();
  req.body.quantity = 1;

  return next();
};

/**
 * Validate the :product_id route parameter for GET /api/sale/status/:product_id.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {void}
 */
const validateProductId = (req, res, next) => {
  const { product_id } = req.params;
  if (!product_id || product_id.trim() === '') {
    return res.status(400).json({ error: 'product_id parameter is required' });
  }
  return next();
};

/**
 * Validate the :request_id route parameter for GET /api/orders/:request_id.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {void}
 */
const validateRequestId = (req, res, next) => {
  const { request_id } = req.params;
  if (!request_id || request_id.trim() === '') {
    return res.status(400).json({ error: 'request_id parameter is required' });
  }
  return next();
};

module.exports = { validatePurchaseRequest, validateProductId, validateRequestId };
