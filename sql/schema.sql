-- Flash Sale Simulator — Database Schema
-- PostgreSQL 15+

-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ── Products ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS products (
  product_id      UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  name            VARCHAR(255) NOT NULL,
  price           DECIMAL(10, 2) NOT NULL,
  total_stock     INTEGER      NOT NULL,
  reserved_stock  INTEGER      DEFAULT 0,
  sold_stock      INTEGER      DEFAULT 0,
  sale_start_time TIMESTAMPTZ  NOT NULL,
  sale_end_time   TIMESTAMPTZ  NOT NULL,
  created_at      TIMESTAMPTZ  DEFAULT NOW(),

  CONSTRAINT chk_total_stock_positive  CHECK (total_stock >= 0),
  CONSTRAINT chk_reserved_non_negative CHECK (reserved_stock >= 0),
  CONSTRAINT chk_sold_non_negative     CHECK (sold_stock >= 0),
  CONSTRAINT chk_sale_window           CHECK (sale_end_time > sale_start_time)
);

-- ── Orders ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS orders (
  order_id      UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id    UUID         NOT NULL UNIQUE,
  product_id    UUID         REFERENCES products(product_id),
  user_id       VARCHAR(100) NOT NULL,
  quantity      INTEGER      DEFAULT 1,
  price_paid    DECIMAL(10, 2) NOT NULL,
  status        VARCHAR(50)  DEFAULT 'confirmed',
  purchase_time TIMESTAMPTZ  DEFAULT NOW(),

  CONSTRAINT chk_quantity_positive CHECK (quantity > 0),
  CONSTRAINT chk_price_non_negative CHECK (price_paid >= 0)
);

-- ── Dead Letter Queue ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS dead_letter_queue (
  dlq_id        UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  payload       JSONB       NOT NULL,
  error_message TEXT,
  failed_at     TIMESTAMPTZ DEFAULT NOW()
);

-- ── Indexes ───────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_orders_request_id  ON orders(request_id);
CREATE INDEX IF NOT EXISTS idx_orders_product_id  ON orders(product_id);
CREATE INDEX IF NOT EXISTS idx_orders_user_id     ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status      ON orders(status);
CREATE INDEX IF NOT EXISTS idx_products_sale_end  ON products(sale_end_time);
CREATE INDEX IF NOT EXISTS idx_dlq_failed_at      ON dead_letter_queue(failed_at);
