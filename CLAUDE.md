# up-redis

Self-hosted, Upstash Redis-compatible HTTP proxy backed by any Redis 6+ server.
Point `@upstash/redis` at this service. See the [compatibility limits](README.md#known-differences-from-upstash).

Modern rewrite of [SRH](https://github.com/hiett/serverless-redis-http), sibling project to [up-vector](https://github.com/Coriou/up-vector).

## Tech Stack

- **Runtime:** Bun 1.3.6+ floor (native TypeScript); CI and the Docker image pin 1.5.0
- **HTTP:** Hono v5
- **Redis client:** `Bun.redis` (native, RESP3, auto-pipelining, zero-dep)
- **Validation:** Zod v4
- **Linting/Format:** Biome v2
- **Testing:** `bun test` (built-in, Jest-compatible)
- **Container:** Docker (oven/bun:alpine) + selectable backend (default digest-pinned `redis:8.12.2-alpine`, via `UPREDIS_REDIS_IMAGE`; Redis 6+ floor unchanged)

**Not a Next.js/Vercel project.** Pure backend service.

## Commands

```bash
bun install --frozen-lockfile  # Install pinned dependencies
bun run dev              # Dev server with --watch
bun run start            # Production start
bun run build            # Bundle to dist/index.js
bun test                 # All tests
bun test tests/unit      # Unit tests only
bun test tests/integration  # Integration tests (needs disposable Redis + running proxy)
bun run lint             # Biome check
bun run lint:fix         # Biome auto-fix
bun run format           # Biome format
bun run typecheck        # tsc --noEmit
bun run check:compose    # Validate every app setting and Compose overrides (Docker needed)
```

See [local setup](CONTRIBUTING.md#local-setup) before running tests that write to Redis.

### Docker

```bash
docker compose up -d                          # Production (up-redis + Redis)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up  # Dev (watch mode, debug logs)
```

## Code Style

- **Tabs** for indentation (not spaces)
- **Double quotes** for strings
- **No semicolons** (asNeeded)
- **100-char** line width
- Path alias: `@/*` maps to `src/*`
- Biome handles linting + formatting — run `bun run lint:fix` before committing

## Architecture

```
@upstash/redis SDK → HTTP REST → up-redis (Hono/Bun) → Redis protocol (RESP3) → Redis 6+
```

### Key patterns

- A single command returns `{"result": …}` or `{"error": "…"}`. Pipelines and successful transactions return one envelope per entry. Check each entry even on HTTP 200. Only the JSON envelope is supported. Requests for the binary `resp2` format get HTTP 400.
- Authenticate with `Authorization: Bearer <token>`. The `_token` query parameter also works unless `UPREDIS_ALLOW_TOKEN_QUERY_PARAM=false`. Startup rejects known placeholder tokens unless `UPREDIS_ALLOW_PLACEHOLDER_TOKEN=true`.
- `parseCommandArray` requires a string command name and accepts strings, finite numbers and booleans as arguments. It converts numbers and booleans to strings.
- Commands, pipelines and publishing share a Bun Redis client. Transactions and channel subscriptions get dedicated clients with reconnects disabled. Pattern subscriptions use their own RESP sockets.
- Normalize RESP3 maps and booleans for the SDK. With `Upstash-Encoding: base64`, apply the [base64 rules](#base64-encoding-rules) to command results.

### Endpoints

| Endpoint                        | Purpose                                                 |
| ------------------------------- | ------------------------------------------------------- |
| `POST /`                        | Single Redis command (JSON array body)                  |
| `GET\|POST\|PUT /:command/:arg...` | Path-style command (args from path, body appended)   |
| `POST /pipeline`                | Batch commands (2D JSON array body)                     |
| `POST /multi-exec`              | Transaction (2D JSON array body, wrapped in MULTI/EXEC) |
| `GET\|POST /subscribe/:channel` | PubSub subscription (SSE stream, Upstash-compatible)    |
| `GET\|POST /psubscribe/:pattern` | Pattern PubSub subscription (SSE stream)               |
| `POST /publish/:channel/:message` | PubSub publish shortcut                               |
| `GET /`                         | Health check (SRH compat: welcome message)              |
| `GET /health`                   | Rich health check (Redis probe + shutdown state)        |
| `GET /livez`                    | Liveness probe — does NOT check Redis (no auth)         |
| `GET /readyz`                   | Kubernetes-style readiness alias for `/health`          |
| `GET /metrics`                  | Prometheus metrics (opt-in)                             |

### Blocked Commands (shared connection safety)

`checkBlockedCommand` in `src/commands.ts` checks JSON and path commands, pipeline and transaction entries, and the publish shortcut. The SSE endpoints use dedicated connections.

**Connection-state corruption:**
- Subscriber mode: `SUBSCRIBE`, `PSUBSCRIBE`, `SSUBSCRIBE` (+ `UNSUBSCRIBE` variants) — use `/subscribe/:channel`
- Monitor mode: `MONITOR`
- Transaction state: `MULTI`, `EXEC`, `DISCARD`, `WATCH`, `UNWATCH` — use `/multi-exec`
- Database switching: `SELECT`; session-local hash fieldsets: `HIMPORT`
- Authentication/protocol/routing state: `AUTH`, `HELLO`, `READONLY`, `READWRITE`, `ASKING`
- Connection termination: `QUIT`, `RESET`

**Blocking commands** (would hold the shared connection and starve other requests):
- List/zset blocking pops: `BLPOP`, `BRPOP`, `BRPOPLPUSH`, `BLMOVE`, `BLMOVEM`, `BLMPOP`, `BZPOPMIN`, `BZPOPMAX`, `BZMPOP`, `BZMOVE`
- Blocking stream reads: `XREAD BLOCK`, `XREADGROUP BLOCK` (detection parses positionally like Redis: the scanner skips opaque `GROUP <group> <consumer>` values and `COUNT` arguments at any option position, including repeated/reordered GROUP headers — so a group/consumer named `STREAMS` cannot blind the scan, and a stream/group/consumer named `BLOCK` is still allowed)
- Replication wait: `WAIT`, `WAITAOF`

**Server admin / DoS vectors:**
- `SHUTDOWN` — terminates Redis
- `REPLICAOF` / `SLAVEOF` — reconfigures replication
- `FAILOVER` — manual failover
- `DEBUG` — DEBUG SLEEP blocks the connection, DEBUG SEGFAULT crashes Redis
- `CLIENT KILL` — could kill the proxy's own shared connection
- `CLIENT PAUSE` / `CLIENT UNPAUSE` — server-wide pause
- `CLIENT REPLY` — corrupts protocol on shared connection
- `ACL`, `MODULE`, `BACKUP` (except HELP), `TRIMSLOTS`, `SFLUSH`, persistence/replication controls, and restricted subcommands of `COMMANDLOG`, `BLESS`, `HOTKEYS`, `CONFIG`, `FUNCTION`, `SCRIPT`, `LATENCY`, `MEMORY` and `SLOWLOG`
- Mutating `CLIENT` operations and all non-read-only `CLUSTER` subcommands

**Dangerous by default (configurable):**
- `KEYS` — O(N), blocks the shared connection while it scans the whole keyspace
- `FLUSHALL` / `FLUSHDB` — wipe the keyspace
- `SWAPDB` — swaps two databases

These are blocked by default but re-enabled by setting `UPREDIS_ALLOW_DANGEROUS_COMMANDS=true`. Additional commands can be blocked via the comma-separated, case-insensitive `UPREDIS_BLOCKED_COMMANDS` (e.g. `DEBUG,KEYS`).

Mixed admin families use read-only allowlists. `SCRIPT` has its own rule that blocks `DEBUG`, `FLUSH` and `KILL` but permits `EXISTS` and `LOAD`. A blocked command returns HTTP 400, except inside a pipeline where it produces an error entry and the remaining commands can still run.

The proxy checks direct commands. Scripts can run commands the proxy blocks, subject to Redis permissions. See [scripting and access controls](README.md#security).

### RESP3 → JSON Translation (critical)

```
RESP3 Boolean  → integer (true → 1, false → 0)
RESP3 Map      → flat alternating array ({a: 1, b: 2} → ["a", 1, "b", 2])
RESP3 Array    → recursively normalize each element
RESP3 Set      → array (Bun.redis already does this)
Non-finite Number → Redis string form (Infinity → "inf", -Infinity → "-inf", NaN → "nan")
String/Number/Null → pass through
```

Non-finite handling matters because Bun.redis returns JS `Infinity` for e.g. `ZSCORE` of an infinite score, and `JSON.stringify(Infinity)` would otherwise silently become `null`. `normalizeResp3` emits the Redis string forms (`"inf"`/`"-inf"`/`"nan"`) that real Redis and Upstash return.

`normalizeResp3` is generic and handles any object, so commands like `HGETALL`, `CONFIG GET`, `XRANGE`, `XREVRANGE`, `CLIENT INFO`, `COMMAND INFO`, and hash-field-TTL commands (`HEXPIRE`, `HTTL`) are all normalized uniformly without command-specific logic. `normalizeResp3` also caps recursion depth (64) so a pathologically nested reply (e.g. from `EVAL`) throws instead of overflowing the stack.

**Stream reads:** `normalizeCommandResult` restores the outer `[stream, entries]` tuples for `XREAD` and `XREADGROUP` using the requested key order. Use distinct keys in multi-stream reads because Bun exposes RESP3 maps as objects.

**WITHSCORES/WITHVALUES flattening (`src/translate/score-pairs.ts`):** RESP3 returns `ZRANGE … WITHSCORES`, `ZPOPMIN/MAX` (with count), `ZRANDMEMBER/ZUNION/ZINTER/ZDIFF … WITHSCORES`, and `HRANDFIELD … WITHVALUES` as an array of `[member, score]` 2-tuples, but the SDK and Upstash REST expect a single flat `[member, score, …]` array (their deserializers step through the reply in twos). `normalizeResp3` can't tell pair-lists from legitimately-nested replies (`GEOPOS` → `[[lon,lat]]`, `XRANGE` → `[[id,[f,v]]]`), so `flattenScorePairs(command, args, value)` flattens **only** for that specific command+option set. It runs after `normalizeResp3` on the single-command, pipeline, and multi-exec paths.

### Base64 Encoding Rules

When `Upstash-Encoding: base64` header is present:

- **Strings:** base64-encode (including "QUEUED")
- **Literal "OK":** depth-aware. The SDK's `decode()` passes "OK" through unencoded only at EVEN nesting depths (top-level scalar + elements reached via its recursive `decode()`); at ODD depths (direct array children) it base64-decodes unconditionally. So `encodeResult(value, depth)` leaves "OK" literal only at even depths and encodes it at odd depths — otherwise a stored "OK" read back via `LRANGE`/`MGET`/etc. decodes to garbage ("8").
- **Numbers:** never encode (must be JSON number)
- **Null:** never encode (must be JSON null)
- **Arrays:** recursively encode each element (incrementing depth)
- **Error strings:** never encode (lives in `error` field, not `result`)

### Transaction Design (MULTI/EXEC)

Validate all entries before connecting. Open a dedicated connection with automatic reconnects disabled. Send `MULTI`, then wait for each command’s `QUEUED` reply before sending the next one. Send `EXEC` and shape its reply into one envelope per command. Close the connection in `finally`.

Each round trip has a 10-second limit. Check `timedOut` before connecting and before **every** send. Closing before `EXEC` discards the transaction. Once `EXEC` has been sent, a timeout does not tell you whether it committed.

### PubSub Design (GET/POST /subscribe/:channel)

Each subscription gets a dedicated Bun.redis connection via `createDedicatedConnection()` (`autoReconnect: false`):

1. Client sends `GET` or `POST /subscribe/my-channel`
2. Server returns SSE response immediately via Hono's `streamSSE()`
3. Async callback creates dedicated connection: `const sub = await createDedicatedConnection()`
4. `await withTimeout(sub.subscribe(channel, listener), 10_000)` — listener forwards each message as SSE
5. SSE format: `data: subscribe,{channel},{count}\n\n` then `data: message,{channel},{content}\n\n` (payload removes physical CR/LF whitespace from valid JSON and JSON-stringifies everything else — `normalizeMessagePayload` in `src/translate/pubsub.ts`, mirroring the SDK's `parseWithTryCatch` — so a payload can never split the SSE line)
6. Blocks via `Promise.race([clientDisconnect, redisClose])` until stream ends
7. `finally` block: close dedicated connection immediately (idempotent, safe for shutdown)

Active subscriptions are tracked in a `Set` with exported `closeAllSubscriptions()` for graceful shutdown. The request timeout does not apply: `server.ts` skips it for `/subscribe/` and `/psubscribe/`.

Exact-subscribe buffers any messages that arrive during subscription setup until the subscribe confirmation has been written, so the SDK always receives the `subscribe` confirmation first (via `createConfirmationOrderedBuffer` in `src/translate/pubsub.ts`).

**Pattern subscribe (`GET|POST /psubscribe/:pattern`):** Pattern subscriptions use a RESP2 client in `src/redis-pattern.ts` (`RawPatternConnection` / `createPatternSubscription`). The SSE streaming, tracking, and graceful-shutdown behavior otherwise mirror exact subscribe.

**Publish shortcut (`POST /publish/:channel/:message`):** publishes `:message` to `:channel` and returns the receiver count, without requiring a command-array body. The shortcut invokes the same operator command gate as generic PUBLISH.

**SSE target limitations:** channel/pattern names cannot contain commas or ASCII control characters. Broad patterns encountering an unsupported external channel emit a safe error event and close; the SDK error listener receives its string message.

## Project Structure

```
src/
  index.ts              # Entry point, Bun.serve + graceful shutdown
  server.ts             # Hono app + middleware registration
  config.ts             # Env var config (Zod validation)
  redis.ts              # Bun.redis client singleton, health probe
  redis-pattern.ts      # Hand-rolled RESP client for PSUBSCRIBE (pattern subscribe)
  commands.ts           # Blocked-command gate (checkBlockedCommand) + parseCommandArray
  logger.ts             # Structured JSON/text logger
  metrics.ts            # Prometheus counters + histograms
  shutdown.ts           # Shutdown state flag (avoids circular dep)
  types.ts              # Shared types
  util/
    timeout.ts          # withTimeout() helper (bounds health/runtime PING)
    route.ts            # requestRoute(): route template for logs
    slot-limiter.ts     # createSlotLimiter(): synchronous counting cap (subscription TOCTOU-safe)
  middleware/
    auth.ts             # Bearer token validation
    error-handler.ts    # Global error → { error } and HTTP status
    logger.ts           # Request logging + request ID
    timeout.ts          # Per-request timeout
  routes/
    health.ts           # GET /, /health, /readyz and /livez
    metrics.ts          # GET /metrics (Prometheus, opt-in)
    command.ts          # POST / and path-style Redis commands
    pipeline.ts         # POST /pipeline (batch execution)
    multi-exec.ts       # POST /multi-exec (transactional execution)
    pubsub.ts           # Channel and pattern SSE, publish shortcut
  translate/
    response.ts         # normalizeResp3(): Map → flat array, Boolean → 0/1 (depth-capped)
    score-pairs.ts      # flattenScorePairs(): RESP3 WITHSCORES/WITHVALUES pairs → RESP2-flat
    encoding.ts         # encodeResult(): recursive, depth-aware base64 encoding
    transaction.ts      # EXEC result shaping (MULTI/EXEC)
    pubsub.ts           # SSE event formatting (subscribe confirmation, message events)
tests/
  unit/                 # Pure logic tests (response normalization, encoding)
  integration/          # Against real Redis
  compatibility/        # Run @upstash/redis SDK against up-redis
```

## Environment Variables

See [configuration](README.md#configuration) for defaults, Compose settings and limits. Keep `src/config.ts`, the Compose files, `scripts/check-compose.ts` and the README in sync when changing settings.

## Bun.redis Gotchas

Inherited from up-vector experience — critical for correctness:

- **`Bun.redis` speaks RESP3** — Redis 6+ returns richer types (Map, Boolean, Set) that must be normalized to RESP2-compatible JSON. See `src/translate/response.ts`.
- **`redis.send(command, args)`** is the primary interface — forwards any Redis command as raw strings. This is all we need since we're a proxy.
- Use `sendCommand(c, command, args)` for shared requests. It waits for a reconnect with a shared `PING`. It also keeps the wait for commands Bun sends separately in the proxy, so the request can expire before the next batch. Keep the final check and `redis.send` synchronous. Recheck Bun’s exclusions on upgrades.
- `createDedicatedConnection()` disables automatic reconnects for transactions and channel subscriptions. Always close these connections in `finally`.

- **`redis.subscribe(channel, listener)`** puts the connection in subscriber mode — only `ping`/`subscribe`/`unsubscribe` allowed. Returns the subscription count. Listener receives `(message: string, channel: string)`.
- **Auto-pipelining** is enabled by default — concurrent `send()` calls are automatically batched over one TCP connection. No connection pool needed.
- **SCAN cursor is a string** — compare with `"0"` not `0`.

## Testing Strategy

Run the SDK tier in both JSON and base64 modes. Tests for commands a backend lacks are skipped.

| Tier | Purpose |
| --- | --- |
| **Unit** | RESP3 normalization (incl. ±inf/nan + depth cap), withscores/withvalues flattening and preserved ZMPOP nesting, base64 encoding (incl. depth-aware "OK"), SSE ordering + newline-safe payloads + backpressure bound, RESP parser (partial reads / malformed / bulk cap), `parseRedisUrl`, subscription slot limiter, arg validation (booleans coerced), stream-option gate parsing (including repeated GROUP headers), fail-closed admin command policy, token strength + placeholder refusal, config coercion traps |
| **Integration** | Full HTTP roundtrips against real Redis (commands, pipelines, transactions, PubSub subscribe/publish, stress, edge cases, health, auth, blocked commands) + spawned config-variant servers incl. stalled-upstream (bounded awaits, shutdown) and idle-SSE (Bun idleTimeout) regression harnesses. A `/health` preflight in setup.ts fails fast on a stale/disconnected server |
| **SDK Compatibility** | Real `@upstash/redis` SDK against up-redis (strings, hashes, lists, sets, sorted sets, SCAN, geo, HyperLogLog, Lua scripting, pipelines, transactions, PubSub `Subscriber` class, newline payload round-trip, withscores/withvalues shape, literal-"OK" fidelity) |

Weekly CI (`compat.yml`) runs against `@upstash/redis@latest` every Monday 9 AM UTC and auto-creates GitHub issues on drift.

## Key References

- [Upstash Redis REST API](https://upstash.com/docs/redis/features/restapi) — the API we're replicating
- [@upstash/redis SDK](https://github.com/upstash/redis-js) — client SDK + compatibility test target
- [SRH](https://github.com/hiett/serverless-redis-http) — predecessor (Elixir), same concept
- [up-vector](https://github.com/Coriou/up-vector) — sibling project, same architecture patterns

## Maintenance

Follow [docs/MAINTENANCE.md](docs/MAINTENANCE.md) and its [annex](docs/MAINTENANCE-ANNEX.md) for triage, sweeps, audits and shipping.
`docs/audit/` is the archive of past findings and runs: search it, don't add to it.
