-- Flash Sale Simulator — Seed Data
-- Seeds 3 flash sale products each with exactly 100 units of stock.
-- Sale window: starts NOW and runs for 10 minutes.
--
-- NOTE: This file is mounted into the PostgreSQL Docker init directory and
--       executes automatically on first container start after schema.sql.

-- Clear existing seed products (idempotent re-run safety)
TRUNCATE TABLE orders, dead_letter_queue CASCADE;
DELETE FROM products WHERE name IN (
  'Limited Edition Wireless Headphones',
  'Ultra-Fast SSD 1TB',
  'Smart Home Hub Pro'
);

INSERT INTO products (name, price, total_stock, reserved_stock, sold_stock, sale_start_time, sale_end_time)
VALUES
  (
    'Limited Edition Wireless Headphones',
    79.99,
    100,
    0,
    0,
    NOW(),
    NOW() + INTERVAL '10 minutes'
  ),
  (
    'Ultra-Fast SSD 1TB',
    89.99,
    100,
    0,
    0,
    NOW(),
    NOW() + INTERVAL '10 minutes'
  ),
  (
    'Smart Home Hub Pro',
    49.99,
    100,
    0,
    0,
    NOW(),
    NOW() + INTERVAL '10 minutes'
  );

-- Verify seed
DO $$
DECLARE
  product_count INT;
BEGIN
  SELECT COUNT(*) INTO product_count FROM products;
  RAISE NOTICE 'Seeded % product(s)', product_count;
END $$;
