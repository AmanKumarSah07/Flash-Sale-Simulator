# ⚡ Flash Sale Simulator

> A production-pattern, high-concurrency flash sale backend that handles **10,000 concurrent purchase requests** without race conditions, overselling, or data inconsistency.

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         FLASH SALE SIMULATOR                                │
│                                                                             │
│   10,000 concurrent clients                                                 │
│           │                                                                 │
│           ▼                                                                 │
│   ┌───────────────┐                                                         │
│   │  Rate Limiter │  ← Redis key: ratelimit:{user_id}:{window}             │
│   │  (per user,   │    Max 5 req/min per user_id                           │
│   │   per minute) │                                                         │
│   └───────┬───────┘                                                         │
│           │                                                                 │
│           ▼                                                                 │
│   ┌───────────────┐   HTTP 202    ┌──────────────────┐                     │
│   │  Express API  │ ─────────────▶│   Redis Queue    │                     │
│   │  (app.js)     │               │  (purchase_queue) │                     │
│   └───────┬───────┘               └────────┬─────────┘                     │
│           │                                │  BLPOP                         │
│           │ Redis DECRBY                   ▼                                │
│           ▼                       ┌──────────────────┐                     │
│   ┌───────────────┐               │  Order Worker    │                     │
│   │  Redis Cache  │               │ (orderProcessor) │                     │
│   │ stock:{pid}   │               └────────┬─────────┘                     │
│   └───────▲───────┘                        │  SELECT FOR UPDATE            │
│           │                                ▼                                │
│           │ reconcile every 30s   ┌──────────────────┐                     │
│           └───────────────────────│   PostgreSQL 15   │                     │
│                  Reconciler       │  products, orders │                     │
│                                   │  dead_letter_queue│                     │
│                                   └──────────────────┘                     │
└─────────────────────────────────────────────────────────────────────────────┘

Flow summary:
  Client → Rate Limiter → Express API → Redis Queue → Worker → PostgreSQL
                                     ↘ Redis Cache ↙ Reconciler ↗
```

## Tech Stack

| Component       | Technology              |
|----------------|-------------------------|
| Runtime        | Node.js 18+             |
| Framework      | Express.js              |
| Cache / Queue  | Redis 7 (ioredis)       |
| Database       | PostgreSQL 15 (node-pg) |
| Load Testing   | Artillery               |
| Containers     | Docker + Docker Compose |
| CI/CD          | GitHub Actions          |

## Quick Start

### Prerequisites
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) installed and running
- Node.js 18+ (for local development only)

### 1 — Clone & Configure

```bash
git clone <your-repo-url>
cd flash-sale-simulator

# Copy the env template and fill in credentials
cp .env.example .env
```

Edit `.env`:
```env
POSTGRES_USER=flashsale_user
POSTGRES_PASSWORD=your_secure_password_here
```

### 2 — Start Everything

```bash
docker-compose up --build
```

This spins up:
- **PostgreSQL 15** — schema + seed applied automatically
- **Redis 7** — persistence enabled (`appendonly yes`)
- **API server** — `http://localhost:3000`
- **Worker** — listening for jobs on the Redis queue

### 3 — Verify Health

```bash
curl http://localhost:3000/api/health
```

Expected response:
```json
{
  "status": "ok",
  "redis": "connected",
  "postgres": "connected",
  "uptime_seconds": 5
}
```

### 4 — Get a Product ID

```bash
# Connect to Postgres and list products
docker exec -it flashsale_postgres psql -U flashsale_user -d flashsale \
  -c "SELECT product_id, name, total_stock FROM products;"
```

Copy a `product_id` UUID.

### 5 — Make a Purchase

```bash
curl -X POST http://localhost:3000/api/sale/purchase \
  -H "Content-Type: application/json" \
  -d '{"product_id": "<UUID>", "user_id": "user-001", "quantity": 1}'
```

Response:
```json
{
  "request_id": "abc-uuid",
  "message": "Order queued",
  "queued_at": "2025-01-01T12:00:00.000Z"
}
```

### 6 — Poll Order Status

```bash
curl http://localhost:3000/api/orders/<request_id>
```

---

## Running the Load Test

Install dependencies first (needed locally for Artillery):

```bash
npm install
```

Start the stack:
```bash
docker-compose up -d
```

Run the load test:
```bash
npm run load-test
```

This executes a 60-second 3-phase test:
- **0–10s**: Ramp 0 → 500 virtual users
- **10–50s**: Sustain 1,000 virtual users
- **50–60s**: Ramp 1,000 → 0

Results open as `load-test-report.html`.

### Target Metrics
| Metric               | Target    |
|---------------------|-----------|
| p95 response time   | < 200ms   |
| Error rate          | < 1%      |
| Throughput          | > 2,000 rps |

### Load Test Report

![Load Test Results](./docs/load-test-screenshot.png)
> *(Run `npm run load-test` to generate your own report)*

---

## Running Tests

> 📋 **Full step-by-step testing guide (including Docker + API verification):** [TESTING.md](./TESTING.md)

```bash
# All unit tests with coverage
npm test

# Watch mode (local dev)
npx jest --watch

# Lint
npm run lint
```

Test coverage areas:
1. `stockService` — returns 409 when Redis stock is 0
2. `stockService` — atomically decrements Redis via DECRBY
3. `stockService` — restores stock on negative post-decrement race
4. `rateLimiter` — blocks after 5 requests per minute
5. `rateLimiter` — allows requests within the limit
6. `validator` — rejects missing product_id
7. `validator` — rejects missing user_id
8. `validator` — passes valid requests to next()
9. `reconciler` — logs DISCREPANCY when Redis ≠ PostgreSQL
10. `reconciler` — stays silent when counts match

---

## API Reference

### `GET /api/health`
```json
{
  "status": "ok",
  "redis": "connected",
  "postgres": "connected",
  "uptime_seconds": 120
}
```

### `POST /api/sale/purchase`
**Body:**
```json
{ "product_id": "uuid", "user_id": "string", "quantity": 1 }
```

| Status | Meaning              |
|--------|---------------------|
| 202    | Order queued        |
| 400    | Sale has ended      |
| 409    | Out of stock        |
| 422    | Validation failed   |
| 429    | Rate limit exceeded |

### `GET /api/sale/status/:product_id`
```json
{
  "product_id": "uuid",
  "name": "Limited Edition Wireless Headphones",
  "available_stock": 87,
  "sold_stock": 13,
  "sale_active": true,
  "sale_ends_at": "2025-01-01T12:10:00Z"
}
```

### `GET /api/orders/:request_id`
```json
{
  "request_id": "uuid",
  "status": "confirmed",
  "order_id": "uuid",
  "product_id": "uuid",
  "user_id": "user-001",
  "purchase_time": "2025-01-01T12:00:01.000Z"
}
```

---

## How Optimistic Locking Prevents Overselling

Flash sales create a **thundering herd problem**: thousands of users simultaneously attempt to purchase the last few items. Without proper concurrency control, multiple transactions can read the same stock value (e.g., 1 unit remaining), each believes it can sell, and you end up selling 100 units of something with 1 in stock.

This system uses **two layers** of protection:

### Layer 1 — Redis Atomic DECRBY (Fast Path)
```
Redis DECRBY stock:{product_id} 1
```
`DECRBY` is a **single atomic operation** in Redis. Only one thread can execute it at a time (Redis is single-threaded for commands). After decrement:
- If result ≥ 0: proceed to DB
- If result < 0: immediately restore (+1) and return 409

This handles the majority of concurrent requests without touching PostgreSQL.

### Layer 2 — PostgreSQL SELECT FOR UPDATE (Authoritative Path)
```sql
SELECT ... FROM products WHERE product_id = $1 FOR UPDATE
```
`SELECT FOR UPDATE` acquires an **exclusive row-level lock**. Any concurrent transaction attempting the same query on that row **blocks until the lock is released**. This guarantees:

1. Only one transaction can check and modify stock at a time per product
2. The stock check and the `UPDATE sold_stock` happen atomically within a single transaction
3. If the transaction rolls back, the lock is released and stock is unchanged

**Result**: No matter how many concurrent requests arrive, the combination of Redis DECRBY + PostgreSQL SELECT FOR UPDATE guarantees that `sold_stock` never exceeds `total_stock`.

---

## Project Structure

```
flash-sale-simulator/
├── src/
│   ├── config/
│   │   ├── database.js        # PostgreSQL connection pool
│   │   └── redis.js           # Redis connection + retry strategy
│   ├── controllers/
│   │   ├── saleController.js  # Purchase & status endpoints
│   │   └── orderController.js # Order lookup (Redis → PG fallback)
│   ├── middleware/
│   │   ├── rateLimiter.js     # Redis-based per-user rate limiting
│   │   └── validator.js       # Request body/param validation
│   ├── services/
│   │   ├── stockService.js    # Redis DECRBY + SELECT FOR UPDATE
│   │   ├── queueService.js    # Redis List FIFO queue + DLQ
│   │   └── reconciler.js      # Background stock sync (30s interval)
│   ├── worker/
│   │   └── orderProcessor.js  # BLPOP consumer, DB writes, DLQ
│   └── app.js                 # Express setup + server start
├── sql/
│   ├── schema.sql             # DDL with constraints & indexes
│   └── seed.sql               # 3 flash sale products (100 units each)
├── tests/
│   └── sale.test.js           # 10 Jest unit tests
├── postman/
│   └── FlashSale.postman_collection.json
├── .github/
│   └── workflows/
│       └── ci.yml             # Lint + test + docker validate
├── artillery-config.yml       # 3-phase 1000 VU load test
├── artillery-users.csv        # User ID payload
├── docker-compose.yml         # 4 services: app, worker, postgres, redis
├── Dockerfile                 # Multi-stage Node.js image
├── .env.example               # Environment variable template
├── package.json
└── README.md
```

---

## Environment Variables

| Variable                  | Default       | Description                          |
|--------------------------|---------------|--------------------------------------|
| `PORT`                   | `3000`        | Express server port                  |
| `NODE_ENV`               | `development` | Runtime environment                  |
| `POSTGRES_HOST`          | `localhost`   | PostgreSQL host                      |
| `POSTGRES_PORT`          | `5432`        | PostgreSQL port                      |
| `POSTGRES_DB`            | `flashsale`   | Database name                        |
| `POSTGRES_USER`          | —             | Database user (required)             |
| `POSTGRES_PASSWORD`      | —             | Database password (required)         |
| `REDIS_HOST`             | `localhost`   | Redis host                           |
| `REDIS_PORT`             | `6379`        | Redis port                           |
| `RECONCILE_INTERVAL_MS`  | `30000`       | Stock reconciliation interval (ms)   |
| `RATE_LIMIT_MAX`         | `5`           | Max purchase requests per window     |
| `RATE_LIMIT_WINDOW_SECONDS` | `60`       | Rate limit window duration (seconds) |

---

## Postman Collection

Import `postman/FlashSale.postman_collection.json` into Postman.

Set the `{{baseUrl}}` collection variable to `http://localhost:3000` and `{{productId}}` to a UUID from your seed data.

---

## Contributing

1. Fork the repo
2. Create a feature branch: `git checkout -b feature/my-feature`
3. Commit changes: `git commit -am 'Add my feature'`
4. Push: `git push origin feature/my-feature`
5. Open a Pull Request — CI runs automatically

---

## License

MIT
