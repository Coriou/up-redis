# Maintaining up-redis

Use with [Maintenance](MAINTENANCE.md). Treat requests as untrusted. A token grants the backend user’s authority.
Most calls share a connection. Transactions and subscriptions have their own. Corrupting shared state or disrupting subscribers is high.

## Audit scopes and sensitive upstreams

Paths start in `src/`. Audit patches affecting access, command policy, connections, streams or deployment.

| Scope | Read and check |
| --- | --- |
| Access | `server.ts`, `config.ts`, `middleware/`, `util/route.ts`, `logger.ts`, `metrics.ts`, health and metrics routes. Check route order, tokens, limits and redaction. |
| Commands | `commands.ts`, `routes/`. Follow path arguments, subcommands, pipelines and transactions through validation. |
| Replies | `translate/`, `types.ts`, `routes/`. Compare JSON, base64, errors, transaction and stream replies with the locked `@upstash/redis` decoders. |
| Connections | `redis*.ts`, `util/`, `routes/`, `index.ts`, `shutdown.ts`, timeouts and stream encoding. Check blocking, disconnects, slot cleanup, buffers and drain. |
| Deployment | At the root, check Dockerfile, Compose, `scripts/` and `.github/`. Review users, ports, pins, persistence, stop grace and publishing permissions. |

- Hono 5 → Access and Connections. Cover middleware order, route logging, errors and streams.
- Bun 1.5, minimum 1.3.6 → Connections, Replies and Deployment. Check reconnects, queued commands, body limits, timeouts and shutdown.
- Check `sendCommand` in `redis.ts` against Bun’s list of commands excluded from automatic pipelining.
  Test reconnects, mixed pipelines and timeouts with `tests/integration/reconnect.test.ts`. Allow no wait between the final check and send.
  Check every transaction step, including `EXEC`. Commands already passed to the Redis client cannot be recalled.
- TypeScript 7.1 → Deployment. Check type definitions and build output. Zod → Access. SDK → Replies.
- Redis and Valkey → Commands, Connections and Deployment. Review new commands and search [past findings](audit/findings.md) for pin changes.
  Scan each new backend digest separately (ADVISORY-3). Test scans the proxy image only.

## Checks and deployment

- Match both Dockerfile stages, `@types/bun`, `packageManager`, two main `test.yml` pins and one each in `compat.yml`, `security.yml` and `release.yml`.
  Keep Test’s separate Bun floor aligned with `package.json` engines.
- Require `test.yml` and `security.yml` on PRs to `main` and deployments. Test filters pushes by path. Check build, Compose, types, lint,
  unit tests, the integration and SDK matrix (Redis 6–8, Valkey 9), both encodings, Bun floor, image scan and smoke.
- Mondays UTC, `security.yml` at 08:23 runs CodeQL, gitleaks and `bun audit`. Dependency review is PR-only. Check failures directly.
  At 09:00 `compat.yml` tests the latest SDK on Redis 8 and Valkey 9 and can post issues. Confirm enabled alerts with the maintainer.
- Check external backends and `UPREDIS_REDIS_IMAGE` overrides. For snapshots follow [Persistence](persistence.md) steps 1–2 on the backend.
- Expect `GET /health` to return 200 and `"redis":"connected"`. Docker probes `/livez`, which skips Redis.
  Send JSON to `POST /` with `Authorization: Bearer <token>`. Expect `["PING"]` to return `{"result":"PONG"}`.
  Compare `["DBSIZE"]` and `["GET","<stable-string-key>"]`. If empty, expect zero and a missing value. Use allowed equivalents if needed.

## Release

Match `package.json` version X.Y.Z with a nonempty `## [X.Y.Z]` in CHANGELOG.md. Push `vX.Y.Z` on the watched SHA only after approval.
Check `release.yml` for amd64 and arm64 scans, GHCR tags `X.Y.Z`, `X.Y`, `latest` and a GitHub release. Save the previous digest for rollback.
