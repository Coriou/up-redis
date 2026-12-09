# Pre-release review for v1.1.1, 2026-12-09

The dedicated Astra reviewer covered the five Recipe 1 scopes at
`01c7af6c0f164c0901e36ead45abe58e98525ad8`. The review snapshot used
Bun 1.4.4, Hono 4.13.24, Zod 4.6.7 and the installed SDK 1.41.1.
The candidate ships Bun 1.4.5. The version and changelog preparation
at `5b2424d` changed no runtime code.

## Findings on the initial candidate

| ID | Severity | Evidence at the audited revision |
| --- | --- | --- |
| AUTH-11 | Medium | A configured token containing a trailing newline passes startup at `src/config.ts:4`. Its stored hash includes the newline, while both credential paths trim the presented value at `src/middleware/auth.ts:25,41`. Readiness can succeed with an unusable token. |
| FIDELITY-7 | Medium | On an ordinary two-stream read, Redis RESP2 returns a list of stream/entries tuples. Generic RESP3 map flattening at `src/translate/response.ts:69` instead emits an alternating list. The installed SDK XREAD and XREADGROUP constructors use the default decoder at `chunk-HJPPKKDO.mjs:3200,3228`. The mismatch was independently observed with disposable stream data. |
| CONC-9 | Medium | Messages delivered during subscription confirmation accumulate in `src/translate/pubsub.ts:56–68` or `src/routes/pubsub.ts:317` before the bounded SSE writer sees them. A Redis read can contain both the confirmation and subsequent message frames. |
| CONC-10 | High | A client can disconnect normally during the connection await at `src/routes/pubsub.ts:134`. The subsequently installed listener at line 169 misses Hono's one-shot notification. The handler can retain the dedicated connection and admission slot. Hono's installed `dist/utils/stream.js:33,69,76` defines the cancellation behavior. |
| DEPLOY-12 | Medium | `docker-compose.yml:16` forwards a 30-second default application drain timeout, while Docker's normal Linux stop deadline is 10 seconds. An in-flight request needing 12 seconds can be interrupted. [Docker stop reference](https://docs.docker.com/reference/cli/docker/container/stop/#stop-container-with-timeout--t---timeout) |

The initial candidate failed the release gate on CONC-10. Command-policy review
found no new defect across the generic command, pipeline, transaction and
publish paths (`src/routes/command.ts:12`, `pipeline.ts:61`, `multi-exec.ts:64`,
`pubsub.ts:392`). The fixed-purpose health and subscription routes were
reviewed separately. Previously documented policy decisions and the bundled
Redis BusyBox disposition are recorded in the [ledger](../findings.md).

## Refutation and corrections

Three independent reviewers checked each finding against the original candidate.
All three confirmed each of the five findings. The reviewers used source and
library contracts for the lifecycle and configuration findings, and ordinary
disposable stream data for SDK behavior. No candidate finding was refuted.

Commit `d03a6a4` addresses all five. Both subscription modes cap pending
messages before confirmation and bound the confirmation write. The exact
subscription path registers for cancellation before opening its connection.
The token schema fails startup on edge whitespace. Command-aware stream
normalization preserves stream tuples and request ordering for distinct keys.
Duplicate stream names are a documented limitation of Bun's map representation.
The Compose stop deadline follows the configured shutdown window with one
extra second. The [ledger](../findings.md) records each disposition.

## Local gate

An isolated copy of the corrected source passed on Linux amd64 with Bun 1.4.5
and Redis 8.12.2: 341 unit tests, 226 integration tests and 114 SDK tests
in each of JSON and base64 modes. Frozen install, typecheck, Biome, bundle,
Compose checks, actionlint, and the dependency audit passed. An earlier
integration invocation overlapped a source edit and a spawned process failed
to load its module. The fresh isolated run above covered the entire suite.
Hosted PR checks and the release workflow independently validate the pushed
revision before image promotion.

VERDICT: PASS — all five confirmed findings were corrected and the local release gate passed.
