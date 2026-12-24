# Changelog

All notable changes to up-redis are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Tagging a `v*` release publishes the container image to `ghcr.io/coriou/up-redis`
(see `.github/workflows/release.yml`).

## [Unreleased]

## [1.1.2] - 2026-12-24

### Security

- Update Hono to 5.0.5, which includes the fix for
  [GHSA-mw99-gmf7-9h45](https://github.com/honojs/hono/security/advisories/GHSA-mw99-gmf7-9h45).
  Its maintainers rate it as high severity. Update from 1.1.1 or earlier.

### Fixed

- Stop sending commands still waiting in the proxy after a request times out.
  This covers reconnects, mixed pipelines and transactions waiting to send `EXEC`.
  Commands already handed to the Redis client can still run. Check the outcome before retrying.

### Changed

- Use Bun 1.5.0 for the image, CI and types. The minimum runtime remains 1.3.6.
- Keep route templates in request, timeout and error logs on Hono 5. Requests refused
  during shutdown or for an unsupported response format now log their route template too.
- Refresh the bundled Redis 8.12.2 Alpine image index. The amd64 and arm64 images
  are unchanged. Compose may still recreate the container.
- Update TypeScript to 7.1.2, Biome to 2.6.12, CodeQL to v4.39.7 and action-gh-release to v3.1.0.
- Run `bun audit` in the security workflow. Allow manual test runs and run the test workflow
  on documentation-only pull requests.
- Replace the audit runbooks with a [maintenance guide](https://github.com/Coriou/up-redis/blob/main/docs/MAINTENANCE.md).
  Clarify backend setup, health checks, command limits and retries in the README.

## [1.1.1] - 2026-12-09

### Security

- Update Bun to 1.4.5 and Hono to 4.13.24 for HTTP, TLS and request-routing
  security fixes. Bun 1.3.6 remains the tested compatibility floor.
- Pin the bundled Redis image to 8.12.2-alpine, which includes upstream ACL,
  scripting and Vector Sets security fixes. External Redis and Valkey backends
  require separate updates.
- Log route templates for HTTP requests and omit raw PubSub targets from diagnostics.
  This keeps URL-style command arguments and published payloads out of access logs.
- Block Redis BZMOVE and SFLUSH, limit BLESS to GET and SCAN, and limit
  Valkey COMMANDLOG to GET, LEN and HELP.

### Fixed

- Close dedicated PubSub connections when the client disconnects during setup.
  Limit messages queued before confirmation for both channel and pattern subscriptions.
- Preserve stream/entry tuples and requested stream order for XREAD and XREADGROUP
  across single-command, pipeline and transaction responses.
- Reject bearer tokens with leading or trailing whitespace at startup so an unusable
  credential cannot silently pass readiness.
- Give Compose containers the configured application drain window before Docker
  forcibly stops the proxy.

- Make the standalone container health check honor `UPREDIS_PORT`.
- Remove the configured bearer token from integration-test startup diagnostics.

### Changed

- Test against `@upstash/redis` 1.41.1, including encoded PubSub targets,
  prototype-named hash fields and sparse Redis arrays on supporting backends.
- Update Biome, Bun types, CI action pins and the Trivy image scanner.

## [1.1.0] - 2026-10-28

### Security

- Refresh Hono to 4.13.14 and Zod to 4.6.7, clearing six dependency advisories.
- Block new Redis BLMOVEM, BACKUP, HIMPORT, and TRIMSLOTS commands; restrict HOTKEYS to
  HELP-only introspection to preserve shared-connection and server safety.

- Reject blocking stream reads even when repeated/reordered GROUP headers contain
  reserved-word names, preserving shared-connection availability.
- Refuse published placeholder API tokens at startup unless explicitly allowed.
- Forward every documented app setting through Compose, including shell/orchestrator
  variables; provide opt-in bundled Redis authentication and bind development ports
  only to loopback. Existing passwordless stacks continue to boot.

- Hardened the shared-connection command gate against authentication/protocol state changes,
  ACL and module administration, persistence/replication controls, and mutating admin
  subcommands. Mixed command families now use explicit read-only allowlists so newly added
  Redis subcommands fail closed.
- Documented the trust model: built-in command blocks are an accident-prevention net,
  not a security boundary — scripting commands can invoke blocked commands inside Lua
  (see README §Security and SECURITY.md).

### Changed

- Refresh the digest-pinned bundled Redis 8 image to the 2026-10-28 manifest
  (Redis 8.10.3 on amd64/arm64); existing persistence/auth settings stay unchanged.
- Run SDK compatibility with default JSON and explicit base64 encodings in test,
  weekly drift, and release CI; cover SDK 1.40 BOM-aware decoding.
- Refresh Docker, release and CodeQL action SHA pins within their current major
  versions, and pin Trivy 0.76.1.
- Preserve the previous Markdown formatting scope when adopting Biome 2.6.

- Raised the supported runtime floor to Bun 1.3.6 and pinned CI/container builds to Bun 1.4.4.
- Updated Hono to 4.13.14, Zod to 4.6.7, `@upstash/redis` to 1.40.0, Biome to 2.6.3, Bun types to 1.4.4, and TypeScript to 7.0.2.
- Marked the service package private and declared its Bun engine/package-manager metadata.
- Aligned `biome.json` `$schema` with the Biome 2.6.3 CLI.

### Fixed

- Apply the operator PUBLISH blocklist to the dedicated publish shortcut.
- Reject comma-containing PubSub targets and report an explicit stream error when
  a broad pattern receives an unsupported external channel.
- Close pattern subscription sockets on RESP parser failures and repeated cleanup.
- Replace the unsafe Redis 8-to-7 image-only rollback promise with backup and
  migration guidance that accounts for writes after upgrading.

- Accept the SDK's raw boolean command arguments through commands, pipelines, and transactions.
- Preserve multiline PubSub text and JSON payloads without splitting SSE messages, and keep
  quiet subscriptions alive beyond Bun's default idle timeout.
- Bound dedicated transaction and subscription setup waits; close subscriber connections
  immediately during disconnect/shutdown, including when the backend stalls.
- Treat whitespace-only request timeouts as unset. Preserve ZMPOP's native nested response.

- Restored the documented Redis 6 support by capability-skipping Redis 7.4+/8-only hash-field
  expiry tests and sending the Redis 6-compatible lowercase geo unit through the SDK test.
- Switched Dependabot to its native Bun ecosystem so update PRs include `bun.lock` and pass
  frozen-lockfile installs.
- Treated an empty `UPREDIS_REQUEST_TIMEOUT` value as unset so it falls back to the
  30s default instead of silently disabling the per-request timeout.

### CI / Release

- Scan the immutable release image for both amd64 and arm64 before promoting version/latest
  tags; pin the scanner version and refresh security packages on every release attempt.
- Add Compose configuration checks and regression coverage for post-handshake upstream
  stalls, socket cleanup, multiline JSON, raw SDK booleans, and ZMPOP response nesting.
- Preserve and reconcile the maintenance audit ledger and runbooks. Document backend
  backup/restore and safe live AOF migration without changing existing persistence defaults.

- Added Redis 6, Bun runtime-floor, build, and container smoke-test gates.
- Made releases tag-only and added version/changelog verification, full tests, multi-platform
  (`linux/amd64`, `linux/arm64`) images, SBOMs, and max-level provenance.
- Pinned workflow actions and the Bun container base to immutable digests, with Dependabot
  coverage for Bun, Actions, Dockerfiles, and Compose manifests.
- Added CodeQL scanning and pull-request dependency review for public supply-chain coverage.
- Added a required Trivy image scan and refresh Alpine security packages during image builds.
- Refreshed the container's Alpine package layer on every CI build so the Trivy gate
  cannot fail on CVEs whose fixes shipped after a cached layer froze older packages.
- Added a security policy, contributing guide, code of conduct, ownership, issue forms, and a
  pull request template for public maintenance.

## [1.0.1] - 2026-07-17

### Changed

- Bumped `hono` to 4.12.30 and `@biomejs/biome` to 2.5.4 (patch maintenance within the frozen stack).
- Aligned `biome.json` `$schema` with the Biome 2.5.4 CLI.

### Maintenance verification (2026-07-17)

- `@upstash/redis` pin verified against npm latest: **1.38.0** (matches; weekly `compat.yml` last five runs success; no open SDK-compat issues).
- Deps after refresh: hono 4.12.30, zod 4.4.3, `@biomejs/biome` 2.5.4, typescript 6.0.3 (TS 7 available on npm — intentionally not jumped).
- Live test counts: **550** (272 unit · 177 integration · 101 SDK compat) — unchanged and re-confirmed green against redis:8.
- Bun pin: **1.3.6** (unchanged across Dockerfile + CI).
- Result: **1.0.1** tagged for lockfile/dep refresh; no proxy behavior changes; Bun.redis hard limits remain documented only.

## [1.0.0] - 2026-06-29

### Fixed

- **SDK compatibility (sorted sets / hashes):** `ZRANGE`/`ZREVRANGE`/`ZRANGEBYSCORE`
  `WITHSCORES`, `ZPOPMIN`/`ZPOPMAX` (with count), `ZRANDMEMBER`/`ZUNION`/`ZINTER`/`ZDIFF`
  `WITHSCORES`, and `HRANDFIELD WITHVALUES` returned RESP3-nested `[[member, score], …]`
  tuples. The `@upstash/redis` SDK and the Upstash REST API expect a single flat
  `[member, score, …]` array, so these calls were silently broken. They are now
  flattened (command-aware; `GEOPOS`/`XRANGE`-style nesting is preserved).
- **base64 data corruption:** the literal string value `"OK"` inside an array (e.g. read
  back via `LRANGE`/`MGET`/`SMEMBERS`) was left unencoded in the default base64 mode, so
  the SDK decoded it to garbage (`"8"`). Encoding is now depth-aware, matching the SDK's
  `decode()` exactly.

### Security

- **Subscription cap TOCTOU:** the `UPREDIS_MAX_SUBSCRIPTIONS` check now reserves a slot
  synchronously, so concurrent `/subscribe`/`/psubscribe` bursts can no longer overshoot
  the dedicated-connection cap.
- **RESP bulk-string cap:** pattern-subscribe now rejects a bulk string larger than 64MB
  instead of buffering it unbounded (DoS guard).
- **Recursion depth cap:** `normalizeResp3` caps nesting at 64 so a pathologically nested
  reply (e.g. from `EVAL`) throws instead of overflowing the stack.
- **SSE backpressure bound:** a slow/stalled subscriber is torn down past a bounded number
  of outstanding writes instead of growing memory unbounded.
- **Process safety nets:** added `uncaughtException` (log + exit) and `unhandledRejection`
  (log) handlers.
- Documented a lock-down recipe for Lua scripting (`EVAL`/`FCALL`/`FUNCTION`/`SCRIPT`),
  which stays enabled by default for drop-in compatibility but can reach dangerous
  commands.
- Fixed a pattern-subscribe socket leak on `AUTH`/`SELECT` handshake failure.

### Changed

- Bumped `hono` to 4.12.27 and `@biomejs/biome` to 2.5.1.

### CI / Tests

- Test suite expanded to 550 (272 unit · 177 integration · 101 SDK compatibility),
  including the previously-untested RESP parser, `parseRedisUrl`, metrics, subscription
  cap (503), and the dangerous-command / token-query-param toggles.
- CI readiness now gates on `/health` (Redis-aware), fails loudly with logs if the server
  dies during startup, and runs unit tests with advisory coverage.
- Added a release workflow that builds and pushes the container image on a `v*` tag.

### Known limitations (documented)

- Non-UTF-8 / binary values are not byte-exact (Bun.redis decodes bulk strings as UTF-8).
- Integers above 2^53 lose precision (returned as JS numbers).
- Module commands (`JSON.*`, `FT.*`) require a module-enabled backend.
