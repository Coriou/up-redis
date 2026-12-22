# up-redis

[![CI](https://github.com/Coriou/up-redis/actions/workflows/test.yml/badge.svg)](https://github.com/Coriou/up-redis/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Bun](https://img.shields.io/badge/runtime-Bun-f9f1e1?logo=bun)](https://bun.sh)

Use the [Upstash Redis](https://upstash.com/docs/redis/overall/getstarted) SDK with your own Redis 6+ server. up-redis accepts HTTP requests and translates Redis replies into the JSON format the SDK expects. See [supported endpoints](#api-compatibility) and [differences from Upstash](#known-differences-from-upstash).

This TypeScript rewrite of [SRH](https://github.com/hiett/serverless-redis-http) is a sibling of [up-vector](https://github.com/Coriou/up-vector).

## Quick Start

```bash
git clone https://github.com/Coriou/up-redis.git
cd up-redis
cp .env.example .env
# Set UPREDIS_TOKEN and UPREDIS_REDIS_PASSWORD in .env.
# Generate a different value for each with openssl rand -hex 32.

# Local development — exposes port 8080 to the host
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d
```

Check that the API can reach Redis with `curl -fsS http://localhost:8080/health`. Look for `"redis":"connected"`.

The development overlay binds the API and Redis to localhost on ports 8080 and 6379 by default. For [deployment](#deployment) behind a reverse proxy, use the base Compose file alone. It publishes neither port to the host.

## Usage with @upstash/redis

Install `@upstash/redis` in your app. Give it the proxy URL and the same `UPREDIS_TOKEN` you set at startup.

```typescript
import { Redis } from "@upstash/redis"

const redis = new Redis({
  url: "http://localhost:8080",
  token: process.env.UPREDIS_TOKEN!,
})

await redis.set("greeting", "Hello, World!")
const value = await redis.get("greeting") // "Hello, World!"

await redis.hset("user:1", { name: "Ben", role: "admin" })
const user = await redis.hgetall("user:1") // { name: "Ben", role: "admin" }

// Pipelines
const pipe = redis.pipeline()
pipe.set("a", 1)
pipe.incr("a")
pipe.get("a")
const results = await pipe.exec() // ["OK", 2, 2]

// Transactions
const tx = redis.multi()
tx.set("counter", 0)
tx.incr("counter")
const txResults = await tx.exec() // ["OK", 1]

// PubSub
const sub = redis.subscribe<string>(["my-channel"])
try {
  const message = await new Promise<string>((resolve, reject) => {
    sub.on("error", reject)
    sub.on("message", (event) => resolve(event.message))
    sub.on("subscribe", () => {
      redis.publish("my-channel", "hello").catch(reject)
    })
  })
  console.log(message) // "hello"
} finally {
  await sub.unsubscribe()
}
```

## REST API

Set `UPREDIS_TOKEN` in your shell before running these examples. They write to the database, so use a disposable instance.

```bash
# Single command
curl -X POST http://localhost:8080/ \
  -H "Authorization: Bearer ${UPREDIS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '["SET", "mykey", "myvalue"]'
# → {"result":"OK"}

# Path-style command
curl http://localhost:8080/set/mykey/myvalue \
  -H "Authorization: Bearer ${UPREDIS_TOKEN}"
# → {"result":"OK"}

# Pipeline (batch)
curl -X POST http://localhost:8080/pipeline \
  -H "Authorization: Bearer ${UPREDIS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '[["SET","k1","v1"],["GET","k1"],["DEL","k1"]]'
# → [{"result":"OK"},{"result":"v1"},{"result":1}]

# Transaction (atomic)
curl -X POST http://localhost:8080/multi-exec \
  -H "Authorization: Bearer ${UPREDIS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '[["SET","counter","0"],["INCR","counter"]]'
# → [{"result":"OK"},{"result":1}]

# Subscribe to channel (SSE stream — stays open)
curl -N http://localhost:8080/subscribe/my-channel \
  -H "Authorization: Bearer ${UPREDIS_TOKEN}"
# → data: subscribe,my-channel,1
# → data: message,my-channel,"hello"  (when someone publishes)

# Pattern subscribe (SSE stream — stays open)
curl -N 'http://localhost:8080/psubscribe/news:*' \
  -H "Authorization: Bearer ${UPREDIS_TOKEN}"
# → data: psubscribe,news:*,1
# → data: pmessage,news:*,news:1,"hello"    (when a matching channel publishes)

# Publish to channel (from another terminal)
curl -X POST http://localhost:8080/publish/my-channel/hello \
  -H "Authorization: Bearer ${UPREDIS_TOKEN}"
# → {"result":1}

# Or publish with a raw Redis command
curl -X POST http://localhost:8080/ \
  -H "Authorization: Bearer ${UPREDIS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '["PUBLISH", "my-channel", "hello"]'
# → {"result":1}
```

PubSub SSE channel and pattern names must be 1–512 UTF-16 code units long and cannot contain
commas or ASCII control characters. The SDK uses comma-delimited fields without
a name-escaping mechanism. Requests with incompatible targets return HTTP 400.
If a broad pattern matches an incompatible channel published through a generic
command or an external Redis client, the stream emits
`error,,"Channel cannot be represented in the PubSub SSE format"` and closes.
The SDK reports this through its `error` listener; reconnect with a narrower
pattern after fixing the publisher. The publish shortcut also respects
`UPREDIS_BLOCKED_COMMANDS=PUBLISH`.

## API Compatibility

Implements the [Upstash Redis REST API](https://upstash.com/docs/redis/features/restapi), validated by the [three-tier test suite](#testing), including tests using the real `@upstash/redis` SDK.

| Endpoint | Status |
|----------|--------|
| `POST /` | Supported — single command |
| `GET\|POST\|PUT /:command/:arg...` | Supported — path-style REST commands |
| `POST /pipeline` | Supported — batch execution |
| `POST /multi-exec` | Supported — atomic transactions |
| `GET\|POST /subscribe/:channel` | Supported — PubSub over SSE |
| `GET\|POST /psubscribe/:pattern` | Supported — pattern PubSub over SSE |
| `POST /publish/:channel/:message` | Supported — PubSub publish shortcut |
| `GET /` | Supported — health check (welcome message) |
| `GET /health` | Supported — rich health with Redis probe (readiness) |
| `GET /livez` | Supported — liveness probe (does NOT check Redis) |
| `GET /readyz` | Supported — Kubernetes-style readiness alias for /health |
| `GET /metrics` | Supported — Prometheus (opt-in) |

Authentication accepts `Authorization: Bearer <token>` and Upstash's `_token=<token>` query parameter. If both are present, the Authorization header takes precedence. Query-param auth can be disabled with `UPREDIS_ALLOW_TOKEN_QUERY_PARAM=false` to avoid leaking the token into reverse-proxy access logs (see [Security](#security)).

The proxy checks each command, including pipeline entries and path-style requests. The [command policy](src/commands.ts) blocks the following groups.

- **Connection-state-changing:** `SUBSCRIBE`/`PSUBSCRIBE`/`SSUBSCRIBE` and their unsubscribe variants (use the channel or pattern SSE endpoints), `MONITOR`, `MULTI`/`EXEC`/`DISCARD`/`WATCH`/`UNWATCH` (use `/multi-exec`), `AUTH`, `HELLO`, `READONLY`/`READWRITE`, `ASKING`, `SELECT`, `HIMPORT`, `QUIT`, `RESET`
- **Blocking commands:** `BLPOP`, `BRPOP`, `BRPOPLPUSH`, `BLMOVE`, `BLMOVEM`, `BLMPOP`, `BZPOPMIN`, `BZPOPMAX`, `BZMPOP`, `BZMOVE`, `WAIT`, `WAITAOF`, `XREAD BLOCK`, `XREADGROUP BLOCK` — these would hold the shared connection and starve every other request
- **Server administration:** `SHUTDOWN`, replication/persistence controls (`REPLICAOF`, `FAILOVER`, `MIGRATE`, `SAVE`, `BGSAVE`, etc.), `DEBUG`, `ACL`, `MODULE`, `BACKUP` and `HOTKEYS` (except HELP), `TRIMSLOTS`, `SFLUSH`, `SCRIPT DEBUG`, `SCRIPT FLUSH`, `SCRIPT KILL`, mutating `CONFIG`/`FUNCTION`/`LATENCY`/`MEMORY`/`SLOWLOG`/`COMMANDLOG` subcommands, mutating `CLIENT` subcommands, and all non-read-only `CLUSTER` subcommands
- **Dangerous by default (configurable):** `KEYS` (O(N) — scans the whole keyspace on the shared connection), `FLUSHALL`, `FLUSHDB`, `SWAPDB` are blocked by default. Set `UPREDIS_ALLOW_DANGEROUS_COMMANDS=true` to permit them. Add your own with `UPREDIS_BLOCKED_COMMANDS`.

Use a string for the command name and strings, finite numbers or booleans for arguments. Invalid arguments and blocked commands return HTTP 400 for single commands and transactions. A valid pipeline returns HTTP 200 with a result or error for each entry. Even if one entry fails, others can write data. Only the JSON response format is supported. Asking for `Upstash-Response-Format: resp2` returns HTTP 400.

Read-only `CLIENT`, `CLUSTER`, `CONFIG`, `FUNCTION`, `LATENCY`, `MEMORY`, `SLOWLOG`, and Valkey `COMMANDLOG` subcommands remain available through explicit allowlists. Unknown subcommands in these mixed admin families fail closed after a Redis upgrade. `SCRIPT EXISTS` and `SCRIPT LOAD` remain available for `EVALSHA` compatibility.

On Redis 8.12+, `BLESS GET` and `BLESS SCAN` can inspect eviction protection. The proxy blocks all other `BLESS` subcommands so that changes to eviction protection stay under backend operator control.

### Transactions and pipelines

Use `/multi-exec` to run a group of commands without another client interleaving its own commands. Each transaction has its own connection. Redis [does not roll back successful commands](https://redis.io/docs/latest/develop/using-commands/transactions/) if another command fails at execution time. Check every result. A pipeline batches work on the shared connection and provides no atomicity guarantee.

### Known Differences from Upstash

| Aspect | Upstash | up-redis |
|--------|---------|----------|
| Read-your-writes | Multi-region sync tokens | Always returns `upstash-sync-token: 0` on API responses. Reads and writes use one backend |
| UNLINK with 0 keys | Silently succeeds | Redis returns error |
| ZRANGE LIMIT | Works without BYSCORE/BYLEX | Redis requires BYSCORE/BYLEX |
| RedisJSON | Custom response format | Standard Redis Stack format |
| PUNSUBSCRIBE/UNSUBSCRIBE REST endpoints | Stream command endpoints | SDK `unsubscribe()` aborts the SSE stream; direct endpoints are not exposed |
| MONITOR SSE | `POST /monitor` | Not supported; use `redis-cli monitor` directly |
| RESP2 response format | `Upstash-Response-Format: resp2` | Rejected with `400` — up-redis only speaks the JSON envelope (the SDK's default) |
| Rate limiting | Built-in | Use reverse proxy (nginx, Caddy) |
| Multi-region | Built-in | Single-region by design |
| Binary / non-UTF-8 values | Byte-exact via base64 | `Bun.redis` decodes bulk strings as UTF-8, so values that aren't valid UTF-8 (e.g. raw gzip/protobuf/encrypted bytes written by another client) are **not** byte-exact, even in base64 mode. Store text or base64-encode binary yourself. |
| Integers above 2^53 | Returned as JSON strings (full precision) | Returned as JS numbers — counters beyond `Number.MAX_SAFE_INTEGER` (~9×10¹⁵) lose precision |
| Lua scripting (`EVAL`) | Allowed | Enabled by default. See [Security](#security) for access controls and blocking behavior |

For multi-stream `XREAD` and `XREADGROUP`, supply each stream key once. Bun exposes the backend reply as a map and collapses repeated keys, including reads with different IDs for the same key.

### Versioning & SDK compatibility

The [pinned SDK](package.json) is `@upstash/redis` 1.41.1. CI tests its default JSON encoding and explicit base64 responses. A [weekly check](.github/workflows/compat.yml) runs both suites with the latest SDK and opens an issue on failure. New SDK helpers still require backend support. For example, AR* array commands require a recent Redis release, and JSON and search commands need their modules.

up-redis follows [Semantic Versioning](https://semver.org/). See the [changelog](CHANGELOG.md) for each release. After checks pass, the [release workflow](.github/workflows/release.yml) publishes version tags and `latest` to `ghcr.io/coriou/up-redis`. Pin a specific release in production.

Maintenance follows [docs/MAINTENANCE.md](docs/MAINTENANCE.md): regular triage of alerts and updates, audits before minor and major releases, and the steps for shipping a change.

## When to use up-redis

Use up-redis for local SDK tests or to expose your own Redis over HTTP. You manage availability, backups, access control, TLS and rate limits. The proxy uses a single backend.

## Configuration

All environment variables are prefixed `UPREDIS_`:

| Variable | Default | Description |
|----------|---------|-------------|
| `UPREDIS_TOKEN` | — | **Required.** Bearer token for API authentication. Leading and trailing whitespace is rejected at startup. |
| `UPREDIS_ALLOW_PLACEHOLDER_TOKEN` | `false` | Startup refuses well-known placeholder `UPREDIS_TOKEN` values (e.g. the `.env.example` default). Set `true` to explicitly accept one |
| `UPREDIS_REDIS_URL` | `redis://localhost:6379` | Redis connection URL — `redis://`, `rediss://` (TLS), `valkey://`, `valkeys://` (any Redis 6+, Valkey, KeyDB) |
| `UPREDIS_REDIS_IMAGE` | `redis:8.12.2-alpine` | Bundled backend [pinned by digest](docker-compose.yml). Compose only. See [Backends](#backends) |
| `UPREDIS_REDIS_PASSWORD` | — | Bundled backend password (compose-only, not read by the app): interpolated into the backend's `--requirepass` and the default credentialed `redis://:pw@redis:6379` URL. Optional for upgrade compatibility; strongly recommended for new deployments. Generate a URL-safe hex secret with `openssl rand -hex 32` |
| `UPREDIS_REDIS_APPENDONLY` | `no` | Bundled backend AOF (compose-only, `yes` enables every-second fsync). Migrate existing data first using [docs/persistence.md](docs/persistence.md) |
| `UPREDIS_PORT` | `8080` | HTTP listen port |
| `UPREDIS_HOST` | `0.0.0.0` | HTTP listen host |
| `UPREDIS_LOG_LEVEL` | `info` | Log level: `debug`, `info`, `warn`, `error` |
| `UPREDIS_LOG_FORMAT` | `json` | Log format: `json` (structured) or `text` (human-readable) |
| `UPREDIS_SHUTDOWN_TIMEOUT` | `30000` | Max milliseconds to wait for request drain on shutdown (min 1000). Compose adds one second to the container stop deadline. |
| `UPREDIS_REQUEST_TIMEOUT` | `30000` | Command, pipeline, publish and transaction timeout in milliseconds (`0` disables the HTTP deadline). See [timeouts and retries](#timeouts-and-retries) |
| `UPREDIS_MAX_BODY_SIZE` | `10485760` | Maximum body size in bytes (10 MiB). The pinned image also enforces this for streamed bodies without `Content-Length`. Bun 1.3.6 does not |
| `UPREDIS_MAX_PIPELINE_COMMANDS` | `1000` | Max commands per `/pipeline` or `/multi-exec` request |
| `UPREDIS_MAX_SUBSCRIPTIONS` | `10000` | Max concurrent SSE connections, `/subscribe` and `/psubscribe` together (each holds a dedicated Redis connection) |
| `UPREDIS_METRICS` | `false` | Enable Prometheus metrics at `GET /metrics` |
| `UPREDIS_ALLOW_DANGEROUS_COMMANDS` | `false` | Permit `KEYS`, `FLUSHALL`, `FLUSHDB`, `SWAPDB` (blocked by default — they can block the shared connection or destroy data) |
| `UPREDIS_BLOCKED_COMMANDS` | — | Extra commands to block, comma-separated and case-insensitive (e.g. `DEBUG,KEYS`) |
| `UPREDIS_ALLOW_TOKEN_QUERY_PARAM` | `true` | Allow `?_token=` query-param auth. Set `false` to require the `Authorization` header (avoids leaking the token into proxy logs) |

### Timeouts and retries

**A 504 from up-redis leaves the outcome of a write uncertain.** While the shared connection recovers, the proxy waits up to the request deadline. Once it returns 504, it skips any commands still waiting in the proxy, including later batches of a pipeline. Transactions use a separate connection. If the request times out before the proxy sends `EXEC`, it discards the transaction.

Commands already handed to the Redis client can still take effect, including an entire transaction if `EXEC` was sent. A pipeline can finish only partly. A timeout at your own client or a reverse proxy does not cancel work here.

Check the outcome before retrying. Repeating `INCR` can count an event twice. The pinned SDK also retries network errors by default. Use `retry: false` in the SDK if you handle retries yourself.

With `UPREDIS_REQUEST_TIMEOUT=0`, a connected backend that stops replying can leave a command waiting indefinitely. Transactions still have a 10-second limit per Redis round trip. A transaction step that hits this limit returns HTTP 400 if the HTTP deadline has not fired. A timeout waiting for the `EXEC` reply also leaves the outcome uncertain.

## Security

up-redis is designed to run behind a reverse proxy (Coolify, Traefik, nginx, Caddy) on a private network:

- **Transport:** up-redis serves plain HTTP. **Terminate TLS at your reverse proxy** — don't expose the port directly to the internet. The production `docker-compose.yml` uses Docker `expose` (network-internal) rather than `ports` for exactly this reason.
- **Authentication:** the proxy compares SHA-256 token hashes with `timingSafeEqual`. Startup **refuses well-known placeholder tokens** (e.g. the `.env.example` default) unless `UPREDIS_ALLOW_PLACEHOLDER_TOKEN=true` explicitly accepts the risk, and a warning fires for short or low-entropy tokens — use a long random secret, e.g. `openssl rand -hex 32`.
- **Token in URLs:** the `?_token=` query parameter (Upstash compat) is convenient but leaks the secret into reverse-proxy/access logs and browser history. Prefer the `Authorization` header, and set `UPREDIS_ALLOW_TOKEN_QUERY_PARAM=false` to reject query-param auth entirely.
- **`/metrics` is unauthenticated** (so Prometheus can scrape it). Only enable it (`UPREDIS_METRICS=true`) when the port is reachable solely by your monitoring stack, or restrict `/metrics` at the reverse proxy.
- **Bundled backend:** set `UPREDIS_REDIS_PASSWORD` to enable `requirepass`; Compose wires the default `UPREDIS_REDIS_URL` to it. An unset password preserves existing deployments and leaves Redis unauthenticated on its private network. If you override `UPREDIS_REDIS_URL`, configure its credentials separately. External/managed backends: enforce auth (and ideally ACLs) at the backend itself.
- Treat token holders as trusted clients of the configured Redis user. Keep the backend patched and restrict its permissions with [Redis ACLs](https://redis.io/docs/latest/operate/oss_and_stack/management/security/acl/). The proxy blocks some commands to prevent mistakes. Use whole command names in `UPREDIS_BLOCKED_COMMANDS`. Entries such as `CONFIG SET` do not match.
- The proxy allows **Lua scripts** by default. Scripts can run commands the proxy blocks directly, subject to Redis permissions. Long-running scripts can stall other requests. If your application does not need scripting, add the following setting.

  ```bash
  UPREDIS_BLOCKED_COMMANDS=EVAL,EVALSHA,EVAL_RO,EVALSHA_RO,FCALL,FCALL_RO,FUNCTION,SCRIPT
  ```
- **Resource limits:** request body size (`UPREDIS_MAX_BODY_SIZE`), pipeline/transaction length (`UPREDIS_MAX_PIPELINE_COMMANDS`), and concurrent SSE subscriptions (`UPREDIS_MAX_SUBSCRIPTIONS`) are all bounded to limit abuse of the shared connection.

## Health & Monitoring

**Health check** — no auth required:

```bash
# Lightweight probe (SRH-compatible, does NOT check Redis)
curl http://localhost:8080/
# → 200 "Welcome to up-redis" or 503 "Shutting Down"

# Rich readiness endpoint — checks Redis connectivity
curl http://localhost:8080/health
# → {"status":"ok","redis":"connected"}
# → {"status":"degraded","redis":"disconnected"} (503)
# → {"status":"shutting_down","redis":"..."} (503)

# Liveness probe — does NOT check Redis (used by Docker HEALTHCHECK; use it for Kubernetes livenessProbe)
curl http://localhost:8080/livez
# → {"status":"ok"} or {"status":"shutting_down"} (503)

# Kubernetes-style readiness alias for /health
curl http://localhost:8080/readyz
# → {"status":"ready","redis":"connected"} or {"status":"not_ready",...} (503)
```

Use `/livez` for liveness and `/health` or `/readyz` for readiness. All three return 503 during shutdown. Only readiness depends on Redis. The proxy caches the last result for one second and allows five seconds for a Redis ping. In Kubernetes, this lets you take an instance out of rotation during a Redis outage without restarting it.

```yaml
livenessProbe:
  httpGet:
    path: /livez
    port: 8080
  periodSeconds: 10
readinessProbe:
  httpGet:
    path: /health
    port: 8080
  timeoutSeconds: 6
  periodSeconds: 10
```

**Prometheus metrics** — enable with `UPREDIS_METRICS=true`:

```bash
curl http://localhost:8080/metrics
```

Exposes `http_requests_total{method,status}`, `http_request_duration_seconds` histogram, and `upredis_info` gauge.

**Structured logging** — JSON by default (set `UPREDIS_LOG_FORMAT=text` for dev). Each request record includes its ID (`X-Request-ID`), method, registered route template, status, and duration. Generic command URLs and requests rejected during authentication use a wildcard route. URL arguments and query strings are omitted from these request records.

## Troubleshooting

**Commands time out or return `Connection has failed`, but `GET /` succeeds.**
Check `GET /health` for Redis connectivity. The welcome page and `/livez` only check the proxy. Verify `UPREDIS_REDIS_URL`, reachability from the proxy and the TLS scheme. If the shared client exhausts its 10 reconnect attempts, single commands can return HTTP 400 and pipelines can report errors per entry. Restart the proxy once Redis is reachable if those errors persist. See [timeouts and retries](#timeouts-and-retries) before repeating writes.

**`401 Unauthorized` on every request.** The bearer token doesn't match `UPREDIS_TOKEN`. If you rely on `?_token=`, confirm `UPREDIS_ALLOW_TOKEN_QUERY_PARAM` isn't set to `false`. Prefer the `Authorization: Bearer <token>` header.

**`400` with "is not allowed" for `KEYS`/`FLUSHALL`/`FLUSHDB`/`SWAPDB`.** These are blocked by default — set `UPREDIS_ALLOW_DANGEROUS_COMMANDS=true` to permit them, or use a scoped command (e.g. `SCAN` instead of `KEYS`).

**`400` "Unsupported Upstash-Response-Format".** up-redis only speaks the JSON envelope; it rejects the SDK's binary `resp2` wire format. Don't set `Upstash-Response-Format: resp2` (the SDK doesn't by default).

**A sorted-set value read back looks wrong / a stored `"OK"` is mangled.** These bugs (RESP3 withscores nesting and base64 `"OK"` corruption) were fixed in 1.0.0 — update to the latest release.

## Architecture

```
@upstash/redis SDK ──HTTP POST──▶ up-redis (Hono/Bun) ──RESP3──▶ Redis 6+
```

- **Runtime:** [Bun](https://bun.sh) — native TypeScript
- **HTTP:** [Hono](https://hono.dev) v5
- **Redis:** Bun.redis (native, zero-dep) — RESP3, auto-pipelining
- **Validation:** [Zod](https://zod.dev) v4 — config validation

Key design decisions: single shared connection with auto-pipelining for commands/pipelines, dedicated connection per MULTI/EXEC transaction (prevents interleaving), dedicated connection per PubSub subscription (SSE streaming), RESP3-to-RESP2 translation layer (Maps→flat arrays, Booleans→0/1), recursive base64 encoding with literal `OK` preserved per Upstash REST docs.

See [CLAUDE.md](./CLAUDE.md) for current architecture notes. [PLAN.md](./PLAN.md) is the original design document, kept for history.

## Development

```bash
bun install --frozen-lockfile  # Install pinned dependencies
bun run dev              # Dev server with --watch
bun run build            # Bundle to dist/index.js
bun run lint             # Biome check
bun run lint:fix         # Biome auto-fix
bun run typecheck        # TypeScript check
```

### Testing

Three tiers, with the SDK suite run in both encodings. Tests for commands a backend lacks are skipped.

| Tier | Purpose |
|------|---------|
| **Unit** | RESP3 normalization (incl. ±inf/nan + depth cap), withscores flattening, base64 encoding (incl. depth-aware "OK"), SSE event ordering + backpressure bound, RESP parser (partial reads / malformed / bulk cap), subscription slot limiter, fail-closed admin command policy, arg validation, token strength |
| **Integration** | Full HTTP roundtrips against real Redis (commands, pipelines, transactions, PubSub, auth, health, blocked commands) plus config-variant servers (metrics, subscription cap → 503, dangerous-command + token-query toggles) |
| **SDK Compatibility** | Real `@upstash/redis` SDK against up-redis (including `Subscriber` class, sync-token handling, sorted-set scores, hash values, literal "OK" handling and automatic batching) |

```bash
bun test                       # All tests
bun test tests/unit            # Unit only (no Redis needed)
bun test tests/integration     # Integration (needs Redis + server running)
bun test tests/compatibility   # SDK compat (needs Redis + server running)
```

Integration and SDK tests write to a running test server (default `http://localhost:8080`). Some integration tests also start their own proxy and need direct access to a disposable Redis. See [test setup](CONTRIBUTING.md#local-setup).

## Deployment

### Docker Compose (standalone)

```bash
cp .env.example .env     # Set UPREDIS_TOKEN and UPREDIS_REDIS_PASSWORD
docker compose up -d     # Starts up-redis + Redis
```

The named volume preserves files across container recreation. By default the bundled backend
uses Redis RDB snapshots, with AOF disabled. You need to arrange off-host backups.
For durable application records, follow the migration
and restore procedure in [docs/persistence.md](docs/persistence.md).

### Side-by-side with up-vector

Use a Redis backend with Search enabled for [up-vector](https://github.com/Coriou/up-vector). Both services can use the same backend only if it is appropriate for their clients to share access to the data. A token with write access through up-redis can modify up-vector records. Use separate backends when you need isolation.

This example shows the connection settings for a disposable development deployment. The Redis image uses its own startup command to load modules.

```yaml
services:
  redis:
    image: redis:8.12.2
  up-redis:
    image: ghcr.io/coriou/up-redis:latest
    environment:
      UPREDIS_TOKEN: ${UPREDIS_TOKEN}
      UPREDIS_REDIS_URL: redis://redis:6379
  up-vector:
    image: ghcr.io/coriou/up-vector:latest
    environment:
      UPVECTOR_TOKEN: ${UPVECTOR_TOKEN}
      UPVECTOR_REDIS_URL: redis://redis:6379
```

### Backends

The bundled Compose file pins Redis 8.12.2 Alpine by digest. To select a different image, set `UPREDIS_REDIS_IMAGE`. Review the [upgrade procedure](#upgrade) before changing an existing backend. KeyDB is untested.

| `UPREDIS_REDIS_IMAGE`        | Backend          | Notes                                          |
| ---------------------------- | ---------------- | ---------------------------------------------- |
| `redis:8.12.2-alpine` (default)   | Redis 8          | Core + Vector Sets; modules not loaded by the bundled Compose |
| `redis:6-alpine`             | Redis 6          | Minimum supported version; CI floor gate       |
| `redis:7-alpine`             | Redis 7          | Previous default; CI-gated                     |
| `valkey/valkey:9-alpine`     | Valkey 9         | BSD-licensed; no AGPL; no JSON/FT in base      |

The up-redis image is published for amd64 and arm64. The pinned Redis image covers both.

Each pull request runs integration and SDK tests on Redis 6, 7 and 8 and Valkey 9. These tests cover core commands. They do not verify module behavior.

### Upgrade

A change to the bundled image reference can recreate the Redis container, even at the same Redis version. Before updating, compare the effective image and settings, pause writers for the cutover, and verify a fresh off-host backup. If you still run Redis 7, the default is now Redis 8. Plan the data migration before deploying.

1. **Verify the upgrade in isolation.** Restore a backup into the exact target Redis image
   and check application invariants before moving the production volume. Redis 8 can load
   older persistence formats, but modules and application behavior also need validation.
2. **Keep a verified pre-upgrade backup.** Take a coherent RDB/AOF backup, record the source
   version and checksum, and verify restoration using that source version. Preserve this copy
   outside the live volume; follow [persistence and recovery](docs/persistence.md).
3. **A backend downgrade requires a data plan.** Changing the image back to Redis 7 can fail
   even for ordinary string keys: newer Redis 8 snapshots use an RDB format Redis 7 cannot
   read. Preserve the current Redis 8 volume and a fresh backup. To return to Redis 7, use a
   separate volume with a verified Redis-7-compatible backup or a tested logical migration.
   Restoring the pre-upgrade backup loses later writes unless they are reconciled. Pause
   writers for the cutover and verify the resulting data before switching traffic. Do not
   point Redis 7 at the upgraded volume or overwrite the current data as a rollback step.

### Coolify

Set `UPREDIS_REDIS_IMAGE` and `UPREDIS_REDIS_URL` as runtime variables. Use the **Is Literal?** option for URLs containing `$`. To use an external backend with the base Compose file, set `UPREDIS_REDIS_URL` to its endpoint. The bundled service still starts and Compose still requires it to be healthy. The override below removes that dependency when you run Compose yourself.

### Bring your own backend (external / managed)

Set `UPREDIS_REDIS_URL` to the external endpoint, then use the Compose override. Compose stops with an error if the URL is missing.

```bash
docker compose -f docker-compose.yml -f docker-compose.external.yml up -d
# or, equivalently:
COMPOSE_FILE=docker-compose.yml:docker-compose.external.yml docker compose up -d
```

**TLS and ports.** Use `rediss://` or `valkeys://` for TLS and specify the port your provider gives you. The server certificate must be trusted by Bun. There is no up-redis setting for a private certificate authority. Use a single Redis endpoint with static credentials. Cluster routing and IAM or Entra token renewal are unsupported.

Bun 1.3.6 is the minimum tested runtime. The Dockerfile builds with Bun 1.5.0.

### License & modules

up-redis is [MIT-licensed](LICENSE). The database runs separately under its own license. [Redis 8](https://redis.io/legal/licenses/) offers a choice of RSALv2, SSPLv1 and AGPLv3. [Valkey](https://github.com/valkey-io/valkey/blob/unstable/COPYING) uses BSD-3-Clause.

**Modules:** `JSON.*` / `FT.*` / `TS.*` / Bloom commands only work if your backend has the
corresponding module loaded. Vector Sets (`VADD`/`VSIM`) are part of the Redis 8
core. The bundled Compose file starts `redis-server` without the image’s default module options.
Changing `UPREDIS_REDIS_IMAGE` alone does not enable modules. Run a
backend with modules separately, with its image's own startup command, and point
`UPREDIS_REDIS_URL` at it. CI does not test module commands.

## License

MIT
