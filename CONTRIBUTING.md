# Contributing

Thanks for helping improve up-redis.

## Before opening a change

- Use an issue for significant behavior changes so the approach can be discussed.
- Report vulnerabilities privately according to [SECURITY.md](./SECURITY.md).
- Keep changes focused and preserve compatibility with the documented Redis and
  Bun support matrix.

## Local setup

Use Bun 1.5.0 to match CI. The minimum runtime is 1.3.6. Integration and SDK
tests write data. Use an isolated, disposable database and the default ports.
Some tests start a local relay that connects directly to Redis without
authentication. Only use the following settings in this test environment.

```bash
bun install --frozen-lockfile
cp .env.example .env
# Set a random UPREDIS_TOKEN in .env.
# Leave UPREDIS_REDIS_URL unset and UPREDIS_REDIS_PASSWORD empty.
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
```

The development overlay binds Redis to localhost. For real deployments,
[configure backend authentication](README.md#security).

In a second terminal in the project directory, Bun reads `UPREDIS_TOKEN` from
`.env`. Check that `/health` reports a Redis connection before starting the tests.

```bash
curl -fsS http://localhost:8080/health
bun run typecheck
bun run lint
bun run build
bun run check:compose
bun run test:unit
bun run test:integration
bun run test:compat
UPREDIS_TEST_ENCODING=base64 bun run test:compat
```

## Pull requests

- Add or update tests for observable behavior changes.
- Update README.md and CHANGELOG.md when support, configuration, security policy,
  or compatibility changes.
- Do not weaken frozen-lockfile installs or bypass failing checks.
- Keep commits free of generated build output, credentials, and unrelated changes.

By contributing, you agree that your contribution is licensed under the
[MIT License](./LICENSE).
