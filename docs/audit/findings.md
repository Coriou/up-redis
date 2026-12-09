<!-- Recovery reconciliation: 2026-09-08. Current statuses below supersede
historical fix proposals; see runs/2026-09-08-recovery.md for validation. -->

# Findings Ledger

Single source of truth for audit findings across all workflowz runs
(`docs/workflowz.md`). One entry per distinct finding, permanent IDs, newest
status at the bottom of each entry. When a run re-encounters an existing
finding, update that entry — never create a duplicate.

Status vocabulary: `open` · `fixed (<sha or PR>)` · `refuted (<date>, reason)`
· `accepted-risk (<note>)`.

Runs:

- **2026-12-09 prerelease** — [v1.1.1 audit](runs/2026-12-09-prerelease.md).
  Five findings independently confirmed and fixed in `d03a6a4`.

- **2026-12-09** — [ecosystem sweep](runs/2026-12-09-sweep.md) and
  [advisory triage](runs/2026-12-09-advisory.md). Candidate `562bd44`
  addresses GATE-8, AUTH-10, DEPLOY-11, and the FIDELITY-5 coverage gap.
  ADVISORY-2 tracks the security update through integration.

- **2026-10-28 prerelease** — five-scope Astra finder plus three independent
  Astra refuters per medium finding; four findings confirmed 3/3 and fixed in
  `d68758d`. See `runs/2026-10-28-prerelease.md` for final validation/gate.

- **2026-10-28** — ecosystem sweep and advisory triage of `dd44f98` plus local
  maintenance changes; see `runs/2026-10-28-sweep.md`. Redis command
  drift overlaps GATE-3..5 already fixed by upstream September maintenance;
  six dependency advisories (ADVISORY-1) addressed locally.

- **Baseline** — pre-release audit of 2026-08-22 (`6b702ae`), 18 verified
  findings → 16 confirmed, 2 refuted. Report predates the `runs/` directory;
  details were summarized in `docs/workflowz.md` before this ledger existed.
- **2026-09-06** — pre-release audit of `1066418`; report:
  `docs/audit/runs/2026-09-06-prerelease.md`. AUTH-1 fix verified; AUTH-2..7,
  DEPLOY-1..4 re-confirmed open; FIDELITY-2 / CONC-3 refutations stand; 12 new
  findings (GATE-2, CONC-4..7, FIDELITY-3..4, DEPLOY-6..9, AUTH-9); AUTH-8
  severity raised low → medium (folded DEPLOY-5).
- **2026-09-24** — ecosystem sweep of `dd44f98`; report:
  `docs/audit/runs/2026-09-24-sweep.md`. New GATE-3 (high), GATE-4, GATE-5
  (medium), GATE-6 (low, open), FIDELITY-5 (low, open); DEPLOY-8 digest refreshed.

---

## GATE-1 — Scripting bypasses the blocked-command gate (policy decision pending)

- Found: 2026-08-22 · Sev: high · Location: `src/commands.ts`
- Status: accepted-risk (README §Security documents the bypass and the operator
  mitigation — `UPREDIS_BLOCKED_COMMANDS` scripting entries. The 2026-09-06
  verdict counted only GATE-2/CONC-6 as blocking highs. Revisit if a policy
  decision to enforce lands.)
- Resolution: documented in README §Security; gate is an accident-prevention
  net, not a security boundary. Operator mitigation: add scripting commands to
  `UPREDIS_BLOCKED_COMMANDS`. Awaiting explicit policy decision (enforce vs
  document).

## GATE-2 — XREADGROUP BLOCK detection blinded by a group/consumer named "STREAMS"; real BLOCK option reaches Redis and wedges the shared connection

- Found: 2026-09-06 · Sev: high · Location: `src/commands.ts:286-296`
- Status: fixed (dd44f98; independently reverified 2026-10-28)
- Fix: `checkBlockedCommand` parses XREAD/XREADGROUP positionally like Redis:
  opaque GROUP header values and COUNT values are skipped at every option
  position, including repeated/reordered GROUP headers accepted by Redis.
  The first-STREAMS-token heuristic is gone, so a
  group/consumer named `STREAMS` can no longer blind the BLOCK scan. Unit +
  integration regression tests cover the original repro.
- Resolution: the gate takes the FIRST `STREAMS` token as the options boundary,
  but Redis parses `GROUP <group> <consumer>` positionally with no
  reserved-word check. A group or consumer literally named `STREAMS` makes
  `optionsEnd <= optionsStart`, the slice is empty, and a real `BLOCK 0` at
  args[3]/[4] is never scanned — the command executes and blocks the shared
  auto-pipelined connection indefinitely (the 504 does not cancel the
  in-flight handler). Verified empirically (gate allows the repro args; a
  bystander PING on the same connection stays pending until an external XADD).
  Affects `POST /`, `/pipeline`, `/multi-exec` (shared gate). Fix direction:
  scan all args except the LAST `STREAMS` boundary (or reject BLOCK whenever
  any token after the header equals `STREAMS` before the final keyword).

## GATE-3 — Redis 8.10 `BLMOVEM` is a blocking command the gate allowed; wedges the shared connection

- Found: 2026-09-24 · Sev: high · Location: `src/commands.ts` (`BLOCKED_COMMANDS`, `BLOCKING_CMDS`)
- Status: fixed (8075ab0; independently reverified 2026-10-28)
- Resolution: Redis 8.10.0 added `BLMOVEM` (`COMMAND INFO` flags: `blocking`).
  Repro before fix against Redis 8.10.2: `POST / ["BLMOVEM","src","dst","LEFT","RIGHT","0"]`
  hangs, and a bystander `POST / ["PING"]` also times out until an external
  `RPUSH src …` releases the shared connection. Now blocked on `/`, `/pipeline`,
  and `/multi-exec`; non-blocking `LMOVEM` stays allowed. Unit + integration
  regression tests added. Root cause is structural (new top-level commands
  default to allowed); Recipe 2 item 4 is the detection mechanism.

## GATE-4 — Redis 8.x server-admin commands `BACKUP`, `HOTKEYS`, `TRIMSLOTS` allowed

- Found: 2026-09-24 · Sev: medium · Location: `src/commands.ts`
- Status: fixed (8075ab0; independently reverified 2026-10-28)
- Resolution: `BACKUP` (8.10, all subcommands flagged `admin` except HELP)
  starts/seals server-side backups; `HOTKEYS` (8.6, same flag pattern) enables
  server-wide tracking; `TRIMSLOTS` (8.4, `@dangerous`) mass-deletes keys by slot
  range (cluster-only, inert on standalone). `BACKUP`/`HOTKEYS` join the
  fail-closed read-only allowlist map with `HELP` only; `TRIMSLOTS` is blocked as
  admin.

## GATE-5 — Redis 8.10 `HIMPORT` fieldsets are per-connection state shared by every proxy user

- Found: 2026-09-24 · Sev: medium · Location: `src/commands.ts`
- Status: fixed (8075ab0; independently reverified 2026-10-28)
- Resolution: `HIMPORT PREPARE/SET/DISCARD/DISCARDALL` keep fieldsets on the
  client connection. On the shared connection one token holder's
  `HIMPORT DISCARDALL` wipes other users' sessions and fieldsets accumulate
  without bound. Blocked with the connection-state message (like `SELECT`).

## GATE-6 — `RESTORE` accepts raw serialized payloads (backend parser attack surface)

- Found: 2026-09-24 · Sev: low · Location: `src/commands.ts` (not in gate)
- Status: open (policy decision; token holders can already run arbitrary data
  commands and scripting, so this is defense-in-depth only)
- Resolution: Redis 6.2.23 fixed an RCE via a crafted stream `RESTORE`
  payload. Backends at or above 6.2.24 / 7.4.11 / 8.10.2 are patched. Options:
  document "keep the backend patched" (current), or add `RESTORE` to the
  dangerous-by-default set. No action taken in the sweep.

## AUTH-1 — Empty `UPREDIS_REQUEST_TIMEOUT=` silently disables the per-request timeout

- Found: 2026-08-22 · Sev: medium · Location: `src/config.ts`
- Status: fixed (bb69d68)
- Resolution: empty value now falls back to the default request timeout.
  Fix verified empirically 2026-09-06; residual whitespace-only variant
  tracked as AUTH-9.

## AUTH-2 — `?_token=` auth on by default; bearer token persists in proxies' access logs

- Found: 2026-08-22 · Sev: low · Location: `src/config.ts`
- Status: accepted-risk (SDK compatibility)
- Resolution: README recommends bearer headers and documents UPREDIS_ALLOW_TOKEN_QUERY_PARAM=false. Changing the default would break existing SDK query-token clients.

## AUTH-3 — Weak-token warning misses long dictionary tokens; `.env.example` overstates coverage

- Found: 2026-08-22 · Sev: low · Location: `src/config.ts`
- Status: deferred (heuristic hardening)
- Resolution: Placeholder refusal and corrected example guidance are implemented. No entropy estimator can establish that an operator-chosen token is random; long dictionary detection remains heuristic and is outside this maintenance candidate.

## AUTH-4 — `/health` + `/readyz` disclose Redis connectivity state to anonymous clients

- Found: 2026-08-22 · Sev: low · Location: `src/routes/health.ts`
- Status: accepted-risk (documented health probe contract)
- Resolution: These unauthenticated endpoints deliberately expose readiness, without key names or values. Operators can restrict them at their reverse proxy.

## AUTH-5 — `/metrics` fully unauthenticated when enabled (aggregate traffic patterns public)

- Found: 2026-08-22 · Sev: low · Location: `src/server.ts`
- Status: accepted-risk (opt-in metrics)
- Resolution: Metrics remain disabled by default. README requires restricting access when enabled; changing scrape authentication is a separate compatibility decision.

## AUTH-6 — No upper bounds on `MAX_BODY_SIZE` / `MAX_PIPELINE_COMMANDS` / `SHUTDOWN_TIMEOUT` / `MAX_SUBSCRIPTIONS`

- Found: 2026-08-22 · Sev: low · Location: `src/config.ts`
- Status: deferred (operator-controlled resource configuration)
- Resolution: Positive integer validation and operational defaults remain. Platform-specific upper bounds and timer overflow handling merit a separate focused change; all settings are trusted deployment inputs.

## AUTH-7 — `UPREDIS_BLOCKED_COMMANDS` entries with subcommand names (`"CONFIG SET"`) silently never match

- Found: 2026-08-22 · Sev: low · Location: `src/config.ts`
- Status: deferred (configuration validation)
- Resolution: The documented format is comma-separated whole command names. Subcommand syntax validation should fail clearly in a separate config change; no subcommand matching is promised.

## AUTH-8 — `.env.example` ships an active placeholder token that passes validation

- Found: 2026-08-22 · Sev: medium (raised from low 2026-09-06) · Location:
  `.env.example:4`, `src/config.ts:4,75-76,86-91`
- Status: fixed (2026-09-08 recovery candidate; independent review pending)
- Fix: startup refuses well-known placeholder tokens unless
  `UPREDIS_ALLOW_PLACEHOLDER_TOKEN=true` (gate lives in `src/config.ts` module
  load, exit with an actionable message). `.env.example` default now fails
  fast instead of booting with a public credential.
- Resolution: `UPREDIS_TOKEN=your-secret-token-here` is the one uncommented
  value; it passes the min(1) check and the placeholder gate is warn-only by
  design. Severity raised because the token string is published in the public
  repo and README documents `cp .env.example .env; docker compose up -d` as
  the standalone deployment — the default outcome is a working credential
  readable by anyone. Fix direction: refuse startup (or require explicit
  `UPREDIS_ALLOW_PLACEHOLDER_TOKEN=true`) on placeholder tokens.

## AUTH-9 — Whitespace-only `UPREDIS_REQUEST_TIMEOUT` bypasses the empty-string guard and silently disables the timeout (AUTH-1 residual)

- Found: 2026-09-06 · Sev: low · Location: `src/config.ts:18-20`
- Status: fixed (2026-09-08 recovery candidate; independent review pending)
- Fix: the preprocess trims whitespace-only values to `undefined` (space, tab,
  NBSP all fall through to the default); explicit `0` still disables.
- Resolution: the preprocess guard is exact-match `v === ""`; `Number(" ") ===
  0` (ECMA-262 whitespace stripping), so `" "` coerces to 0 and
  `src/middleware/timeout.ts` skips the gate. Verified empirically (space,
  tab, NBSP all parse to 0). Fix direction: trim in the preprocess guard.

## FIDELITY-1 — ZMPOP pair-list flattening was incorrectly proposed

- Found: 2026-08-22 · Sev: low · Location: `src/translate/score-pairs.ts`
- Status: refuted (2026-09-08, direct Redis 8 RESP2 probe and Redis command reference)
- Resolution: Redis RESP2 and RESP3 both return `[key, [[member, score], ...]]`.
  The proposed flattening would corrupt that contract and was removed during
  recovery. Unit and HTTP command/pipeline/transaction regressions preserve nesting.
  Evidence: [Redis ZMPOP](https://redis.io/docs/latest/commands/zmpop/) and
  `redis-cli -2 --json ZMPOP` against disposable Redis. The installed SDK has no
  ZMPOP deserializer that would justify flattening.

## FIDELITY-2 — `LMPOP` nested shape

- Found: 2026-08-22 · Sev: low · Location: `src/translate/score-pairs.ts`
- Status: refuted (2026-08-22, the SDK's own types declare `[key, values[]]`)
- Resolution: do not re-flag without new evidence. 2026-09-06 re-check: BZMPOP
  shares the nested shape but is unreachable with SDK mangling (blocked
  command; no SDK deserializer exists for it).

## FIDELITY-3 — Boolean command arguments rejected with 400 although the SDK sends raw JSON booleans

- Found: 2026-09-06 · Sev: medium · Location: `src/commands.ts:342-347`
  (premise comment `src/commands.ts:317-318`)
- Status: fixed (2026-09-08 recovery candidate; independent review pending)
- Fix: `parseCommandArray` accepts JSON booleans and coerces to
  `"true"`/`"false"` — matching `@upstash/redis` `defaultSerializer`
  (nodejs.js:570-577), which passes booleans through raw. Objects/arrays/null
  still rejected.
- Resolution: the comment claims the SDK pre-stringifies booleans, but
  `@upstash/redis` 1.38.2 `defaultSerializer` passes booleans through raw
  (`nodejs.js:570-577`); `set(key, true)`, `hset(k, {f: true})`,
  `mset({k: true})` all 400 against up-redis (verified with the real SDK) and
  succeed against Upstash per the SDK's `TData` round-trip contract. Fix
  direction: accept booleans and coerce to `"true"`/`"false"` (or document +
  test the divergence).

## FIDELITY-4 — Newline in a PubSub message splits the SSE data field; SDK Subscriber silently truncates

- Found: 2026-09-06 · Sev: medium · Location: `src/translate/pubsub.ts:12-14`
  via `src/routes/pubsub.ts:190`
- Status: fixed (2026-09-08 recovery candidate; independent review pending)
- Fix: `formatMessageEvent` routes payloads through a shared
  `normalizeMessagePayload` (valid JSON has physical CR/LF whitespace removed;
  everything else is
  JSON-stringified), mirroring the pattern path and the SDK's
  `parseWithTryCatch` — every message event is a single SSE line and the SDK
  round-trips the exact original string.
- Resolution: `formatMessageEvent` emits the payload raw; Hono's writeSSE
  splits on newlines and the SDK reader dispatches each `data:` line as an
  independent message, so `line1\nline2` delivers as `line1` and drops `line2`
  with no error (verified end-to-end with the SDK Subscriber). The pmessage
  path already JSON-stringifies payloads — the exact-subscribe path needs the
  same defense (mirror `formatPatternMessagePayload`).

## FIDELITY-5 — No SDK compatibility coverage for `@upstash/redis` 1.39 array (`AR*`) commands

- Found: 2026-09-24 · Sev: low · Location: `tests/compatibility/`
- Status: fixed (562bd44). The real SDK reads sparse values, nested scan/grep
  pairs and ARINFO metadata in both encodings on Redis 8.12.2.
- Resolution: SDK 1.39.0 adds Redis 8.8 `AR*` helpers. `ARSCAN` / `ARGREP
  WITHVALUES` return nested `[idx, value]` pairs in both RESP2 and RESP3, and
  `flattenScorePairs` does not touch `AR*`, so the shape is preserved by
  construction. `tests/compatibility/arrays.test.ts` also verifies ARINFO through
  the SDK and detects backends without ARSET using COMMAND INFO.

## CONC-1 — `RespParser` buffers unboundedly on a never-terminating upstream stream

- Found: 2026-08-22 · Sev: low · Location: `src/redis-pattern.ts`
- Status: deferred (trusted-backend parser bound)
- Resolution: The existing 64 MiB bulk cap remains. A total-buffer cap for malformed unterminated responses is additional defense against a compromised Redis backend.

## CONC-2 — `KEYS` (when allowed) stalls all traffic on the shared connection and flips `/health`

- Found: 2026-08-22 · Sev: low · Location: `src/redis.ts`
- Status: accepted-risk (explicit dangerous-command opt-in)
- Resolution: KEYS is blocked by default. Enabling dangerous commands permits the documented shared-connection blocking behavior; use SCAN instead.

## CONC-3 — Multi-exec connect-failure socket leak

- Found: 2026-08-22 · Sev: low · Location: `src/routes/multi-exec.ts`
- Status: refuted (2026-08-22, `Bun.RedisClient` self-closes on rejected
  `connect()` — verified empirically)
- Resolution: do not re-flag without new evidence.

## CONC-4 — `/multi-exec` has no post-handshake command timeout; stalled upstream leaks a dedicated connection and a suspended handler per request

- Found: 2026-09-06 · Sev: medium · Location: `src/routes/multi-exec.ts:71-77`
  (cleanup `finally` at 95-101 never reached)
- Status: fixed (2026-09-08 recovery candidate; independent review pending)
- Fix: the MULTI / queued / EXEC awaits are bounded by
  `withTimeout(…, COMMAND_TIMEOUT_MS)` (10s, matching the pattern client); a
  timeout rejects into the route's 400 path and the `finally` closes the
  dedicated connection, releasing the fd. Integration relay completes HELLO, then stalls MULTI; the test requires the
  exact 400 MULTI timeout, socket release, and continued service afterwards.
- Resolution: MULTI/queued/EXEC awaits are unbounded; `connectionTimeout`
  bounds only establishment and `idleTimeout` defaults to 0. Verified
  empirically: 504 at 1.5s while the transaction connection stayed ESTABLISHED
  past 10s+ with no error log. Impact nuance (from verification): busy-script
  stalls fail fast (400 BUSY) and do not accumulate; silent stalls (wedged
  backend, partition) leak one fd + one suspended handler per request. Fix
  direction: wrap the transaction awaits in `withTimeout` (or set
  `idleTimeout` on dedicated connections).

## CONC-5 — Subscriber disconnect cleanup waits indefinitely for stalled UNSUBSCRIBE

- Found: 2026-09-06 · Sev: medium · Location: `src/routes/pubsub.ts`
- Status: fixed (2026-09-08 recovery candidate; independent review pending)
- Resolution: close the dedicated connection immediately. Redis removes all
  subscriptions on connection close, so teardown needs no UNSUBSCRIBE round trip.
  A regression stalls Redis after confirmation, disconnects HTTP, and verifies
  that only the shared connection remains within two seconds.

## CONC-6 — SSE keep-alive (15s) exceeds Bun.serve's default idleTimeout (10s) — Bun kills every message-free subscription after ~8-10s

- Found: 2026-09-06 · Sev: high · Location: `src/routes/pubsub.ts:46`,
  `src/index.ts:34-39`
- Status: fixed (dd44f98; independently reverified 2026-10-28)
- Fix: `Bun.serve` now sets `idleTimeout: 255` (Bun's max) — SSE keep-alives
  (15s) reset the timer, quiet subscriptions are no longer reaped, and plain
  HTTP keep-alive sockets still get idle reaping. Regression test keeps an
  idle subscription open through the old ~10s kill window.
- Resolution: `Bun.serve` is configured without `idleTimeout` (default 10s
  applies to streaming responses per Bun docs) and the keep-alive interval is
  15s — it can never rescue a quiet channel. Verified repeatedly (~8.4-9.6s
  teardown, stderr `[Bun.serve]: request timed out after 10 seconds`; fed
  channels survive). Severity high because idle-channel subscriptions are torn
  down continuously: the SDK consumer loses subscriber state, and messages
  published during the reconnect gap are lost (PubSub is fire-and-forget).
  Fix direction: set `idleTimeout: 0` (or a value > 15s) on `Bun.serve` and/or
  drop the keep-alive below 10s.

## CONC-7 — Graceful shutdown waits indefinitely on stalled subscription cleanup

- Found: 2026-09-06 · Sev: medium · Location: `src/routes/pubsub.ts`
- Status: fixed (2026-09-08 recovery candidate; independent review pending)
- Resolution: abort SSE and close the dedicated connection without awaiting
  Redis. The stalled-upstream SIGTERM regression exits with code 0 within the
  shutdown budget. SUBSCRIBE setup itself also has a 10-second deadline, with
  a separate regression that stalls only after HELLO completes.

## DEPLOY-1 — Ignored local Redis snapshot in repository directory

- Found: 2026-08-22 · Sev: low · Location: repository root
- Status: fixed locally (2026-09-08)
- Resolution: preserved outside the repository in owner-only storage, verified
  the SHA-256 copy, then removed the original from the repository directory.
  No snapshot contents were inspected or published; ignore rules remain.

## DEPLOY-2 — Compose defines no memory/CPU limits on either service

- Found: 2026-08-22 · Sev: low · Location: `docker-compose.yml`
- Status: deferred (deployment-specific sizing)
- Resolution: Backend memory, maxmemory eviction policy, and CPU limits need workload-specific values. Arbitrary global defaults could evict durable records or trigger OOM in established deployments.

## DEPLOY-3 — Development overlay exposes backend on every host interface

- Found: 2026-08-22 · Sev: low · Location: `docker-compose.dev.yml`
- Status: fixed (2026-09-08 recovery candidate; independent review pending)
- Resolution: both development HTTP and Redis published ports bind to 127.0.0.1.
  `bun run check:compose` validates the rendered bindings.

## DEPLOY-4 — Named volume does not guarantee durability of every write

- Found: 2026-08-22 · Sev: low · Location: `docker-compose.yml`
- Status: documented; live durability work requires verified backend access
- Resolution: preserve default RDB policy during upgrades. `docs/persistence.md`
  distinguishes volume persistence, snapshot loss windows, AOF, and off-host
  backups, and describes a running-instance migration with backup/restore gates.
  A disposable RDB restore and live AOF conversion/restart were verified locally.
  This candidate does not change any live persistence settings.

## DEPLOY-6 — Compose fails to forward documented application settings

- Found: 2026-09-06 · Sev: medium · Location: Compose manifests
- Status: fixed (2026-09-08 recovery candidate; independent review pending)
- Resolution: explicitly forward all app settings from `.env` or shell/orchestrator
  variables. This supersedes the initial env_file-only patch, which missed host
  variables and forwarded unrelated secrets. A schema-key coverage check validates
  non-default settings, external overrides, custom ports, and default upgrade config.

## DEPLOY-7 — Release images bypass complete architecture-specific vulnerability gates

- Found: 2026-09-06 · Sev: medium · Location: `.github/workflows/release.yml`
- Status: fixed (2026-09-08 recovery candidate; independent review pending)
- Resolution: build/push an untagged immutable digest, scan that exact digest with
  explicit amd64 and arm64 selection and a pinned Trivy version, then publish
  version/latest tags only after both scans pass. GitHub Release follows promotion.
  This also fixes the proposed scan's nonexistent v-prefixed image reference.
  Actionlint passes. A tagged publication is intentionally not performed during
  recovery; registry promotion will be exercised by the next real version release.

## DEPLOY-8 — Bundled backend image `redis:8-alpine` is a mutable tag, not digest-pinned

- Found: 2026-09-06 · Sev: low · Location: `docker-compose.yml:21`
- Status: fixed (2026-09-08 recovery candidate; independent review pending)
- Fix: the compose default is digest-pinned
  `redis:8-alpine@sha256:becdda6c7f4b3fb42e42fd7f120bbf5c54c4caaaf16f26da24e4563d2c1f0576`
  (fetched 2026-09-07); `UPREDIS_REDIS_IMAGE` remains the documented override.
- 2026-09-24 sweep: digest refreshed to Redis 8.10.2 (security release)
  `sha256:3811787313eba226a2ef38658c6ccb91cd5e110edc89c37767de373120a0e5a0`.
  Dependabot's `docker-compose` ecosystem did not propose this bump (the image
  sits inside `${UPREDIS_REDIS_IMAGE:-…}` interpolation), so the sweep must keep
  refreshing it manually.
- Resolution: the app base is digest-pinned (Dockerfile:1); the data-plane
  image that owns `redis-data` floats. Fix direction: default to a
  `@sha256:`-pinned image, keep the plain tag as a documented override value.

## DEPLOY-9 — Bundled Redis has no authentication unless configured

- Found: 2026-09-06 · Sev: low · Location: `docker-compose.yml`
- Status: mitigated, opt-in (2026-09-08); unauthenticated default remains for upgrades
- Resolution: `UPREDIS_REDIS_PASSWORD` enables requirepass and credentials in the
  default app URL. A generated hex password is recommended for new deployments.
  Requiring a new variable during an automatic upgrade would break existing
  production stacks; an unset value therefore preserves the previous behavior.
  Actual bundled Compose smoke tests verify both no-password and authenticated
  boot, HTTP PING, and the expected Redis NOAUTH behavior. External URLs need
  their own credentials; this option does not configure managed backends.

## ADVISORY-1 — Pinned Hono and Zod versions have six known advisories

- Found: 2026-10-28 · Sev: medium (application exposure; upstream Zod severity high)
- Location: `package.json:26` (dependencies), `src/middleware/auth.ts:20` (query parser),
  `src/config.ts:3` (scalar env validation)
- Status: fixed (7b1d1c7; revalidated in the 2026-10-28 prerelease candidate)
- Repro: `bun audit` on the baseline reports GHSA-gqvv-2mrq-wpjv,
  GHSA-g6gw-c38x-mqfc, GHSA-crvj-82cr-hjcx, GHSA-hxh3-vqpv-xpqv,
  GHSA-5r4p-p66f-jhc7 and GHSA-mrhx-c7xc-m3w5.
- Fix: pin Hono 4.13.14 and Zod 4.6.7, regenerate lockfile. Final audit reports
  no known vulnerabilities. The sweep report records per-advisory exposure.
  Remote Dependabot alert #8 remains open until this fix lands on the default branch.

## GATE-7 — Publish shortcut bypasses the operator command blocklist

- Found: 2026-10-28 · Sev: medium · Location at audited HEAD: `src/routes/pubsub.ts:380`
- Status: fixed (d68758d)
- Repro: with UPREDIS_BLOCKED_COMMANDS=PUBLISH, generic POST / returns 400 while
  POST /publish/audit/hello returned 200. Independent refuters: 3/3 real.
- Fix: invoke the existing command gate before shortcut publishing; config-variant
  regression checks both endpoints. See the 2026-10-28 prerelease report.

## FIDELITY-6 — Commas in accepted PubSub names corrupt SDK SSE framing

- Found: 2026-10-28 · Sev: medium · Location at audited HEAD: `src/translate/pubsub.ts:13,22`
- Status: fixed (d68758d)
- Repro: SDK subscribe("audit,comma") then publish("audit,comma","hello") delivered
  channel "audit" and message 'comma,"hello"'. Broad patterns also matched names
  they cannot represent. Independent refuters: 3/3 real.
- Fix: HTTP 400 for unsupported targets; a broad pattern receiving an unsupported
  channel emits a safe SDK error event and closes. Real SDK and HTTP regressions
  verify no corrupted message escapes. Name restrictions are documented.

## CONC-8 — Pattern parser rejection closes logically but leaks its socket

- Found: 2026-10-28 · Sev: medium · Location at audited HEAD: `src/redis-pattern.ts:288,316`
- Status: fixed (d68758d)
- Repro: oversized bulk declaration rejects the parser; await sub.closed then
  sub.close() leaves one upstream socket open. Independent refuters: 3/3 real.
- Fix: terminate/clear the transport on every closure path, before the idempotent
  logical-close guard. Original probe reports zero sockets after the fix;
  real-socket regression passes on Bun 1.4.4 and 1.3.6.

## DEPLOY-10 — README promises an invalid image-only Redis 8-to-7 rollback

- Found: 2026-10-28 · Sev: medium · Location at audited HEAD: `README.md:431–434`
- Status: fixed (d68758d)
- Repro: Redis 8.8 SAVE of one ordinary string writes REDIS0014; Redis 7.4.12
  redis-check-rdb fails "Can't handle RDB format version 14". Independent
  refuters: 3/3 real, using disposable data.
- Fix: replace downgrade promise with current-data preservation, verified
  compatible backup or tested migration into a separate volume, and explicit
  reconciliation of writes made since the backup.

## GATE-8 — Unclassified blocking and administrative Redis/Valkey commands

- Found: 2026-12-09 · Sev: high · Status: fixed (562bd44).
- Evidence: the default gate on `32046a9` had no entries for BZMOVE, SFLUSH,
  BLESS or COMMANDLOG. Upstream command metadata classifies BZMOVE as blocking.
  A blocking command on an empty source holds the shared Redis connection.
- Fix: `src/commands.ts:86,106,153,158` blocks BZMOVE and SFLUSH and explicitly
  allows read-only BLESS and COMMANDLOG subcommands. Unit and HTTP regression
  cases cover default and privileged policy and the batch error conventions.

## AUTH-10 — Application request logs include Redis arguments in URL paths

- Found: 2026-12-09 · Sev: medium · Status: fixed (562bd44).
- At the baseline, the request logger recorded the literal path after every
  request. An ordinary path-style ECHO or publish request copied its argument
  into the info log. The integration preflight also echoed the configured
  bearer token when it could not connect.
- Fix: `src/middleware/logger.ts:32` records the route template, including on
  early rejection. Timeout/error path fields use the same API. PubSub
  diagnostics omit explicit channel/pattern fields, the startup endpoint
  omits Redis userinfo and query parameters, and the preflight gives startup
  guidance without printing the secret. See `tests/integration/config-variants.test.ts`.

## DEPLOY-11 — Standalone image health check ignores the configured port

- Found: 2026-12-09 · Sev: medium · Status: fixed (562bd44).
- With `UPREDIS_PORT=18080` the process listens on 18080 and the old image
  health check probes 8080. Compose overrides that probe, masking the defect.
- Fix: `Dockerfile:29` expands the port inside the container. Container CI
  requires Docker health, Redis readiness, and an authenticated PING on 18080.

## ADVISORY-2 — Five Hono dependency alerts on main

- Found: 2026-12-09 · Sev: medium · Status: fixed (562bd44, included in the v1.1.1 release PR).
- `bun audit` on baseline `package.json:26` reported four moderate and one
  low advisory. The wildcard middleware alert concerns an API used by the
  authentication guard. The [triage report](runs/2026-12-09-advisory.md) records
  individual reachability and disposition. The patched 4.13.24 lockfile audits clean.

## ADVISORY-3 — BusyBox httpd advisory in the bundled Redis image

- Found: 2026-12-09 · Sev: low (deployment exposure) · Status: accepted-risk
  for the bundled 8.12.2-alpine digest and current Compose entrypoint.
- Trivy reported CVE-2026-140044 for three Alpine packages on linux/amd64.
  `docker-compose.yml:42–57` launches redis-server and probes with redis-cli.
  BusyBox httpd is not running. Re-scan the next upstream digest and revisit
  if the entrypoint changes. See the [triage report](runs/2026-12-09-advisory.md).

## AUTH-11 — Configured token with outer whitespace can never authenticate

- Found: 2026-12-09 · Sev: medium · Status: fixed (d03a6a4).
- A trailing newline passed token validation, but presented credentials were
  trimmed before comparison. The config schema now rejects edge whitespace
  without echoing the secret. Unit cases include a newline and whitespace-only input.

## FIDELITY-7 — Stream reads lose RESP2 stream/entries tuples

- Found: 2026-12-09 · Sev: medium · Status: fixed (d03a6a4).
- Generic RESP3 map normalization flattened the stream/entry pairs for XREAD
  and XREADGROUP. Command, pipeline, and transaction results now share
  command-aware shaping. Tests cover requested order, missing results, and
  both SDK encodings. Redis replies containing the same stream key more than
  once are collapsed by Bun's map representation, as documented in the README.

## CONC-9 — Pre-confirmation PubSub messages bypass the writer backlog limit

- Found: 2026-12-09 · Sev: medium · Status: fixed (d03a6a4).
- Messages received during subscription establishment entered unbounded
  queues. Both subscription paths now bound pending messages, abandon overflowed
  subscriptions, and bound the wait for the confirmation write.

## CONC-10 — Disconnect during channel setup can retain subscription resources

- Found: 2026-12-09 · Sev: high · Status: fixed (d03a6a4).
- The exact-subscription handler registered Hono's one-shot cancellation
  listener after awaiting the connection. A disconnect in that interval
  could leave the handler waiting indefinitely. Setup now records cancellation
  before the first await and closes the dedicated connection and releases the
  admission slot when an aborted setup completes.

## DEPLOY-12 — Compose can forcibly stop the proxy before its drain deadline

- Found: 2026-12-09 · Sev: medium · Status: fixed (d03a6a4).
- A normal Compose stop allowed 10 seconds, while the proxy's default drain
  window was 30 seconds. Compose now grants the configured drain time plus
  one second. Config rendering tests exercise the default and custom settings.
