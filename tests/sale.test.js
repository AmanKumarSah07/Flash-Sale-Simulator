'use strict';

/**
 * sale.test.js — Unit tests for Flash Sale Simulator
 *
 * All external dependencies (Redis, PostgreSQL) are mocked so tests are
 * self-contained and fast.
 */

// ── Mock Redis client ─────────────────────────────────────────────────────────
const mockRedis = {
  get: jest.fn(),
  set: jest.fn(),
  decrby: jest.fn(),
  incrby: jest.fn(),
  incr: jest.fn(),
  expire: jest.fn(),
  ttl: jest.fn(),
  rpush: jest.fn(),
  blpop: jest.fn(),
  ping: jest.fn(),
  connect: jest.fn(),
  quit: jest.fn(),
};

jest.mock('../src/config/redis', () => ({
  redis: mockRedis,
  testConnection: jest.fn().mockResolvedValue(true),
}));

// ── Mock PostgreSQL pool ──────────────────────────────────────────────────────
const mockClient = {
  query: jest.fn(),
  release: jest.fn(),
};

const mockPool = {
  query: jest.fn(),
  connect: jest.fn().mockResolvedValue(mockClient),
  end: jest.fn(),
};

jest.mock('../src/config/database', () => ({
  pool: mockPool,
  query: jest.fn(),
  testConnection: jest.fn().mockResolvedValue(true),
}));

// ── Imports after mocks are set up ────────────────────────────────────────────
const {
  attemptStockReservation,
  decrementStockInCache,
  getStockFromCache,
} = require('../src/services/stockService');

const { reconcileStock } = require('../src/services/reconciler');
const { validatePurchaseRequest } = require('../src/middleware/validator');
const { rateLimiter, rateLimitKey } = require('../src/middleware/rateLimiter');

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 1: stockService — returns 409 when Redis stock is 0
// ─────────────────────────────────────────────────────────────────────────────
describe('stockService.attemptStockReservation', () => {
  beforeEach(() => jest.clearAllMocks());

  /**
   * Test 1: Should return OUT_OF_STOCK when Redis stock counter is 0.
   */
  test('returns { success: false, reason: OUT_OF_STOCK } when Redis stock is 0', async () => {
    mockRedis.get.mockResolvedValue('0');

    const result = await attemptStockReservation('product-uuid-123', 1);

    expect(result.success).toBe(false);
    expect(result.reason).toBe('OUT_OF_STOCK');
    // DECRBY should NOT have been called — fast path rejected
    expect(mockRedis.decrby).not.toHaveBeenCalled();
  });

  /**
   * Test 2: Should atomically decrement Redis when stock is available.
   */
  test('atomically decrements Redis counter via DECRBY on valid purchase', async () => {
    mockRedis.get.mockResolvedValue('50');
    mockRedis.decrby.mockResolvedValue(49); // Simulates successful decrement
    mockRedis.expire.mockResolvedValue(1);

    const result = await attemptStockReservation('product-uuid-456', 1);

    expect(result.success).toBe(true);
    expect(mockRedis.decrby).toHaveBeenCalledWith('stock:product-uuid-456', 1);
  });

  /**
   * Test 3: Should restore stock and return OUT_OF_STOCK if DECRBY results in negative value.
   */
  test('restores Redis stock and rejects if post-decrement value is negative', async () => {
    mockRedis.get.mockResolvedValue('1');
    mockRedis.decrby.mockResolvedValue(-1); // Race condition: went negative
    mockRedis.incrby.mockResolvedValue(0);
    mockRedis.expire.mockResolvedValue(1);

    const result = await attemptStockReservation('product-uuid-789', 1);

    expect(result.success).toBe(false);
    expect(result.reason).toBe('OUT_OF_STOCK');
    // Verify restoration was called
    expect(mockRedis.incrby).toHaveBeenCalledWith('stock:product-uuid-789', 1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 2: rateLimiter — blocks after 5 requests per minute
// ─────────────────────────────────────────────────────────────────────────────
describe('rateLimiter middleware', () => {
  beforeEach(() => jest.clearAllMocks());

  const buildMockReq = (userId) => ({ body: { user_id: userId } });
  const buildMockRes = () => {
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      setHeader: jest.fn(),
    };
    return res;
  };
  const next = jest.fn();

  /**
   * Test 4: Should block (429) after 5 requests per minute for a user_id.
   */
  test('returns 429 when request count exceeds RATE_LIMIT_MAX', async () => {
    // Simulate the 6th request (count exceeds limit of 5)
    mockRedis.incr.mockResolvedValue(6);
    mockRedis.expire.mockResolvedValue(1);
    mockRedis.ttl.mockResolvedValue(45);

    const req = buildMockReq('user-123');
    const res = buildMockRes();

    await rateLimiter(req, res, next);

    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'Rate limit exceeded' })
    );
    expect(next).not.toHaveBeenCalled();
  });

  /**
   * Test 5: Should call next() when request count is within the limit.
   */
  test('calls next() when request count is within the rate limit', async () => {
    mockRedis.incr.mockResolvedValue(3); // Under limit
    mockRedis.expire.mockResolvedValue(1);

    const req = buildMockReq('user-456');
    const res = buildMockRes();

    await rateLimiter(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 3: validator — rejects missing product_id or user_id
// ─────────────────────────────────────────────────────────────────────────────
describe('validatePurchaseRequest middleware', () => {
  const buildMockRes = () => {
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    return res;
  };
  const next = jest.fn();

  beforeEach(() => next.mockClear());

  /**
   * Test 6: Should reject with 422 when product_id is missing.
   */
  test('returns 422 with details when product_id is missing', () => {
    const req = { body: { user_id: 'user-abc', quantity: 1 } };
    const res = buildMockRes();

    validatePurchaseRequest(req, res, next);

    expect(res.status).toHaveBeenCalledWith(422);
    const jsonArg = res.json.mock.calls[0][0];
    expect(jsonArg.error).toBe('Invalid request');
    expect(jsonArg.details.some((d) => d.field === 'product_id')).toBe(true);
    expect(next).not.toHaveBeenCalled();
  });

  /**
   * Test 7: Should reject with 422 when user_id is missing.
   */
  test('returns 422 with details when user_id is missing', () => {
    const req = { body: { product_id: 'prod-uuid', quantity: 1 } };
    const res = buildMockRes();

    validatePurchaseRequest(req, res, next);

    expect(res.status).toHaveBeenCalledWith(422);
    const jsonArg = res.json.mock.calls[0][0];
    expect(jsonArg.details.some((d) => d.field === 'user_id')).toBe(true);
    expect(next).not.toHaveBeenCalled();
  });

  /**
   * Test 8: Should call next() when all required fields are present.
   */
  test('calls next() when product_id and user_id are valid', () => {
    const req = { body: { product_id: 'prod-uuid', user_id: 'user-abc', quantity: 1 } };
    const res = buildMockRes();

    validatePurchaseRequest(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite 4: reconciler — logs discrepancy when counts differ
// ─────────────────────────────────────────────────────────────────────────────
describe('reconciler.reconcileStock', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    console.warn.mockRestore();
    console.log.mockRestore();
    console.error.mockRestore();
  });

  /**
   * Test 9: Should log a discrepancy when Redis and PostgreSQL stock differ.
   */
  test('logs DISCREPANCY when Redis stock differs from PostgreSQL stock', async () => {
    // PostgreSQL returns 80 available stock
    mockPool.connect.mockResolvedValue({
      ...mockClient,
      query: jest.fn().mockResolvedValue({
        rows: [{ product_id: 'prod-1', name: 'Test Product', db_available: '80' }],
      }),
    });
    // Redis returns 60 (stale / drifted)
    mockRedis.get.mockResolvedValue('60');
    mockRedis.set.mockResolvedValue('OK');

    await reconcileStock();

    // Should have logged a discrepancy warning
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('DISCREPANCY')
    );
    // Should have corrected Redis to the PostgreSQL value
    expect(mockRedis.set).toHaveBeenCalledWith('stock:prod-1', 80, 'EX', 3600);
  });

  /**
   * Test 10: Should NOT log discrepancy when counts match.
   */
  test('does not log discrepancy when Redis and PostgreSQL stock match', async () => {
    mockPool.connect.mockResolvedValue({
      ...mockClient,
      query: jest.fn().mockResolvedValue({
        rows: [{ product_id: 'prod-2', name: 'Synced Product', db_available: '95' }],
      }),
    });
    mockRedis.get.mockResolvedValue('95'); // Matches DB
    mockRedis.set.mockResolvedValue('OK');

    await reconcileStock();

    expect(console.warn).not.toHaveBeenCalledWith(
      expect.stringContaining('DISCREPANCY')
    );
  });
});
