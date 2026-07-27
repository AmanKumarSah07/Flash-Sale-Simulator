# 🧪 Testing Guide

A complete, step-by-step guide to verify the Flash Sale Simulator works correctly — from unit tests to live API calls.

> **Estimated time:** ~10 minutes

---

## Prerequisites

| Tool | Required | Notes |
|---|---|---|
| Node.js 18+ | ✅ | For unit tests |
| npm | ✅ | Comes with Node.js |
| Docker Desktop | ✅ | Must be **running** before Step 2 |

---

## Phase 1 — Unit Tests

> No Docker required. All external dependencies are mocked.

```bash
npm test
```

### Expected output

```
PASS  tests/sale.test.js
  stockService.attemptStockReservation
    ✓ returns { success: false, reason: OUT_OF_STOCK } when Redis stock is 0
    ✓ atomically decrements Redis counter via DECRBY on valid purchase
    ✓ restores Redis stock and rejects if post-decrement value is negative
  rateLimiter middleware
    ✓ returns 429 when request count exceeds RATE_LIMIT_MAX
    ✓ calls next() when request count is within the rate limit
  validatePurchaseRequest middleware
    ✓ returns 422 with details when product_id is missing
    ✓ returns 422 with details when user_id is missing
    ✓ calls next() when product_id and user_id are valid
  reconciler.reconcileStock
    ✓ logs DISCREPANCY when Redis stock differs from PostgreSQL stock
    ✓ does not log discrepancy when Redis and PostgreSQL stock match

Tests: 10 passed, 10 total
```

✅ **Pass criterion:** 10/10 green, 0 failures.

---

## Phase 2 — Start Infrastructure

> Make sure Docker Desktop is open and running first.

### Start all containers

```bash
docker compose up -d --build
```

### Wait ~30 seconds, then verify all 4 containers are healthy

```bash
docker compose ps
```

Expected:

| Container | Status |
|---|---|
| `flashsale_postgres` | healthy |
| `flashsale_redis` | healthy |
| `flashsale_app` | healthy |
| `flashsale_worker` | running |

If any container shows `starting`, wait a few more seconds and re-run `docker compose ps`.

### Check app logs

```bash
docker compose logs app --tail=20
```

Look for:
```
[App] Redis connection established
[App] Flash Sale Simulator listening on port 3000
```

---

## Phase 3 — API Verification

> ⚠️ **Important:** The seed data creates a **10-minute sale window** starting at container boot time. Run all API tests immediately after `docker compose up`. If the sale expires, re-seed with the command in the [Re-seeding](#re-seeding-the-database) section below.

Commands are provided for both **bash/curl** and **Windows PowerShell**.

---

### 3.1 — Health Check

**bash:**
```bash
curl http://localhost:3000/api/health
```

**PowerShell:**
```powershell
Invoke-WebRequest -Uri "http://localhost:3000/api/health" -UseBasicParsing | Select-Object -ExpandProperty Content
```

✅ Expected:
```json
{
  "status": "ok",
  "redis": "connected",
  "postgres": "connected",
  "uptime_seconds": 12
}
```

---

### 3.2 — Get Products (copy a product_id)

**bash:**
```bash
curl http://localhost:3000/api/products
```

**PowerShell:**
```powershell
Invoke-WebRequest -Uri "http://localhost:3000/api/products" -UseBasicParsing | Select-Object -ExpandProperty Content
```

✅ Expected — 3 products, each with 100 stock:
```json
[
  { "product_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx", "name": "Limited Edition Wireless Headphones", "total_stock": 100 },
  { "product_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx", "name": "Smart Home Hub Pro", "total_stock": 100 },
  { "product_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx", "name": "Ultra-Fast SSD 1TB", "total_stock": 100 }
]
```

> **Copy one `product_id` UUID** — you need it for the next steps. Replace `<PRODUCT_ID>` throughout.

---

### 3.3 — Make a Purchase

**bash:**
```bash
curl -X POST http://localhost:3000/api/sale/purchase \
  -H "Content-Type: application/json" \
  -d '{"product_id": "<PRODUCT_ID>", "user_id": "test-user-1", "quantity": 1}'
```

**PowerShell:**
```powershell
Invoke-WebRequest -Method POST -Uri "http://localhost:3000/api/sale/purchase" `
  -ContentType "application/json" `
  -Body '{"product_id": "<PRODUCT_ID>", "user_id": "test-user-1", "quantity": 1}' `
  -UseBasicParsing | Select-Object -ExpandProperty Content
```

✅ Expected — HTTP 202:
```json
{
  "request_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
  "message": "Order queued",
  "queued_at": "2025-01-01T12:00:00.000Z"
}
```

> **Copy the `request_id`** — you need it for the next step.

---

### 3.4 — Check Order Status (end-to-end confirmation)

**bash:**
```bash
curl http://localhost:3000/api/orders/<REQUEST_ID>
```

**PowerShell:**
```powershell
Invoke-WebRequest -Uri "http://localhost:3000/api/orders/<REQUEST_ID>" `
  -UseBasicParsing | Select-Object -ExpandProperty Content
```

✅ Expected — HTTP 200:
```json
{
  "request_id": "...",
  "status": "confirmed",
  "order_id": "...",
  "product_id": "...",
  "user_id": "test-user-1",
  "purchase_time": "2025-01-01T12:00:01.000Z"
}
```

> If `status` is `"pending"`, wait 2 seconds and retry — the background worker is still processing.

This confirms the full flow: **API → Redis Queue → Worker → PostgreSQL** ✅

---

### 3.5 — Rate Limiter (5 requests allowed, 6th is blocked)

**bash:**
```bash
for i in 1 2 3 4 5 6; do
  echo -n "Request $i: "
  curl -s -o /dev/null -w "HTTP %{http_code}\n" \
    -X POST http://localhost:3000/api/sale/purchase \
    -H "Content-Type: application/json" \
    -d "{\"product_id\": \"<PRODUCT_ID>\", \"user_id\": \"rate-test-user\", \"quantity\": 1}"
done
```

**PowerShell:**
```powershell
1..6 | ForEach-Object {
  $r = Invoke-WebRequest -Method POST -Uri "http://localhost:3000/api/sale/purchase" `
    -ContentType "application/json" `
    -Body "{`"product_id`": `"<PRODUCT_ID>`", `"user_id`": `"rate-test-user`", `"quantity`": 1}" `
    -UseBasicParsing -ErrorAction SilentlyContinue
  Write-Host "Request $_: HTTP $($r.StatusCode)"
}
```

✅ Expected:
```
Request 1: HTTP 202
Request 2: HTTP 202
Request 3: HTTP 202
Request 4: HTTP 202
Request 5: HTTP 202
Request 6: HTTP 429  ← rate limited ✅
```

---

### 3.6 — Validator (missing fields → 422)

**bash:**
```bash
curl -X POST http://localhost:3000/api/sale/purchase \
  -H "Content-Type: application/json" \
  -d '{"user_id": "test-user"}'
```

**PowerShell:**
```powershell
Invoke-WebRequest -Method POST -Uri "http://localhost:3000/api/sale/purchase" `
  -ContentType "application/json" `
  -Body '{"user_id": "test-user"}' `
  -UseBasicParsing -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Content
```

✅ Expected — HTTP 422:
```json
{
  "error": "Invalid request",
  "details": [{ "field": "product_id", "message": "..." }]
}
```

---

### 3.7 — Built-in Load Test (100 concurrent requests)

**bash:**
```bash
curl -X POST http://localhost:3000/api/debug/load-test
```

**PowerShell:**
```powershell
Invoke-WebRequest -Method POST -Uri "http://localhost:3000/api/debug/load-test" `
  -UseBasicParsing | Select-Object -ExpandProperty Content
```

✅ Expected — `errors` must be **0**:
```json
{
  "queued": 85,
  "out_of_stock": 15,
  "rate_limited": 0,
  "errors": 0,
  "total": 100
}
```

> The exact split between `queued` and `out_of_stock` will vary depending on remaining stock. What matters is `errors: 0`.

---

### 3.8 — Dashboard UI

Open in your browser: **http://localhost:3000/dashboard**

✅ Expected: A real-time monitoring page showing stock levels, queue depth, and rate-limit stats.

---

## Phase 4 — Worker Logs

Verify the background worker is processing orders:

```bash
docker compose logs worker --tail=30
```

✅ Look for lines like:
```
[Worker] Processing order for product ...
[Worker] Order confirmed: request_id=...
```

---

## Re-seeding the Database

The seed sets a **10-minute sale window** from the time the container starts. If you see `{"error":"Sale has ended"}`, re-run the seed to reset it:

```bash
docker exec flashsale_postgres psql -U flashsale_user -d flashsale \
  -f /docker-entrypoint-initdb.d/02_seed.sql
```

> **Note:** Re-seeding deletes and re-inserts all products, assigning them **new UUIDs**. Always fetch fresh product IDs from `GET /api/products` after re-seeding.

To extend the sale window beyond 10 minutes, edit `sql/seed.sql` and change:
```sql
-- from:
NOW() + INTERVAL '10 minutes'
-- to:
NOW() + INTERVAL '1 hour'
```
Then re-seed with the command above.

---

## Cleanup

```bash
docker compose down -v
```

The `-v` flag removes data volumes so the next run starts completely fresh.

---

## Quick Checklist

| # | Check | Expected Result |
|---|---|---|
| 1 | `npm test` | 10/10 tests pass |
| 2 | `docker compose up -d --build` | All 4 containers healthy |
| 3 | `GET /api/health` | `redis: connected`, `postgres: connected` |
| 4 | `GET /api/products` | 3 products with 100 stock each |
| 5 | `POST /api/sale/purchase` | HTTP 202 with `request_id` |
| 6 | `GET /api/orders/:request_id` | `status: confirmed` |
| 7 | 6th request from same user | HTTP 429 |
| 8 | Missing `product_id` | HTTP 422 |
| 9 | `POST /api/debug/load-test` | `errors: 0` out of 100 |
| 10 | `/dashboard` in browser | Monitoring UI loads |
| 11 | `docker compose logs worker` | Orders being confirmed |
