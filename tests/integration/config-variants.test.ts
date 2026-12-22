import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { type SpawnedServer, spawnServer } from "./spawn-server"
import { startStallableRedisProxy } from "./stallable-redis"

const TOKEN = "test-token-123"
const authHeaders = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }

test("request logs record route templates for authenticated and rejected requests", async () => {
	const server = await spawnServer({ UPREDIS_LOG_LEVEL: "info", UPREDIS_LOG_FORMAT: "json" })
	const marker = "private-url-data"
	const stdout = new Response(server.proc.stdout as ReadableStream).text()
	try {
		const echo = await fetch(`${server.baseUrl}/ECHO/${marker}`, { headers: authHeaders })
		expect(await echo.json()).toEqual({ result: marker })
		const published = await fetch(`${server.baseUrl}/publish/${marker}-channel/${marker}-message`, {
			method: "POST",
			headers: authHeaders,
		})
		expect(published.status).toBe(200)
		const denied = await fetch(`${server.baseUrl}/subscribe/${marker}?_token=${marker}-token`)
		expect(denied.status).toBe(401)
	} finally {
		server.close()
	}
	const output = await stdout
	expect(output).not.toContain(marker)
	const requests = output
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line))
	expect(requests).toContainEqual(
		expect.objectContaining({ msg: "request", path: "/livez", status: 200 }),
	)
	expect(requests).toContainEqual(
		expect.objectContaining({ msg: "request", path: "/*", status: 200 }),
	)
	expect(requests).toContainEqual(
		expect.objectContaining({ msg: "request", path: "/publish/:channel/:message", status: 200 }),
	)
	expect(requests).toContainEqual(
		expect.objectContaining({ msg: "request", path: "/*", status: 401 }),
	)
})

test("timeout and error logs record the route template", async () => {
	const proxy = await startStallableRedisProxy()
	const server = await spawnServer({
		UPREDIS_REDIS_URL: `redis://127.0.0.1:${proxy.port}`,
		UPREDIS_REQUEST_TIMEOUT: "1000",
		UPREDIS_LOG_LEVEL: "info",
		UPREDIS_LOG_FORMAT: "json",
	})
	const output = Promise.all([
		new Response(server.proc.stdout as ReadableStream).text(),
		new Response(server.proc.stderr as ReadableStream).text(),
	])
	const post = (path: string) =>
		fetch(`${server.baseUrl}${path}`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify([["PING"]]),
		})
	try {
		proxy.stall()
		expect((await post("/pipeline")).status).toBe(504)
		proxy.close() // the transaction can no longer open its own connection
		expect((await post("/multi-exec")).status).toBe(500)
	} finally {
		server.close()
		proxy.close()
	}
	const logs = (await output)
		.join("\n")
		.split("\n")
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line))
	for (const [msg, path] of [
		["request timeout", "/pipeline"],
		["unhandled error", "/multi-exec"],
	]) {
		expect(logs).toContainEqual(expect.objectContaining({ msg, path }))
	}
	expect(logs).toContainEqual(
		expect.objectContaining({ msg: "request", path: "/pipeline", status: 504 }),
	)
	expect(logs).toContainEqual(
		expect.objectContaining({ msg: "request", path: "/multi-exec", status: 500 }),
	)
})

describe("UPREDIS_MAX_BODY_SIZE bounds every request body", () => {
	let server: SpawnedServer
	beforeAll(async () => {
		server = await spawnServer({ UPREDIS_MAX_BODY_SIZE: "64" })
	}, 30_000)
	afterAll(() => server?.close())

	const value = "x".repeat(100)
	const stored = async (key: string) => {
		const res = await fetch(`${server.baseUrl}/get/${key}`, { headers: authHeaders })
		return ((await res.json()) as { result: string | null }).result
	}

	test("a body declared over the limit gets 413 and never reaches Redis", async () => {
		const key = `body-limit:${crypto.randomUUID()}`
		const res = await fetch(`${server.baseUrl}/set/${key}`, {
			method: "POST",
			headers: authHeaders,
			body: value,
		})
		expect(res.status).toBe(413)
		expect(await stored(key)).toBeNull()
	})

	test("a streamed body over the limit is never stored truncated", async () => {
		const key = `body-limit:${crypto.randomUUID()}`
		const half = new TextEncoder().encode(value.slice(50))
		const res = await fetch(`${server.baseUrl}/set/${key}?ex=60`, {
			method: "POST",
			headers: authHeaders,
			body: new ReadableStream({
				async start(controller) {
					controller.enqueue(half)
					await Bun.sleep(50)
					controller.enqueue(half)
					controller.close()
				},
			}),
		}).catch(() => null) // the server may also cut the connection

		// The minimum Bun does not apply the limit to a body without a declared length.
		if (Bun.semver.satisfies(Bun.version, "<1.4.5") && res?.status === 200) {
			expect(await stored(key)).toBe(value)
		} else {
			expect(res?.status).not.toBe(200)
			expect(await stored(key)).toBeNull()
		}
	})
})

describe("UPREDIS_METRICS=true exposes Prometheus metrics", () => {
	let server: SpawnedServer
	beforeAll(async () => {
		server = await spawnServer({ UPREDIS_METRICS: "true" })
	}, 30_000)
	afterAll(() => server?.close())

	test("/metrics is mounted, unauthenticated, and reflects recorded requests", async () => {
		// Generate at least one recorded request.
		await fetch(`${server.baseUrl}/`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify(["PING"]),
		})

		const res = await fetch(`${server.baseUrl}/metrics`) // no auth on purpose
		expect(res.status).toBe(200)
		expect(res.headers.get("content-type")).toContain("text/plain")
		const body = await res.text()
		expect(body).toContain("upredis_info 1")
		expect(body).toContain("# TYPE http_requests_total counter")
		expect(body).toMatch(/http_requests_total\{method="POST",status="200"\}\s+\d+/)
		// Histogram exposition: cumulative buckets + +Inf + sum + count.
		expect(body).toContain('http_request_duration_seconds_bucket{method="POST",le="+Inf"}')
		expect(body).toContain('http_request_duration_seconds_count{method="POST"}')
	})
})

describe("UPREDIS_MAX_SUBSCRIPTIONS enforces the cap", () => {
	let server: SpawnedServer
	beforeAll(async () => {
		server = await spawnServer({ UPREDIS_MAX_SUBSCRIPTIONS: "1" })
	}, 30_000)
	afterAll(() => server?.close())

	test("a second concurrent subscription is rejected with 503", async () => {
		const ac = new AbortController()
		try {
			// Hold one subscription open — fetch resolves once SSE headers arrive, by
			// which point the handler has already reserved the only slot.
			const first = await fetch(`${server.baseUrl}/subscribe/chan-a`, {
				headers: { Authorization: `Bearer ${TOKEN}` },
				signal: ac.signal,
			})
			expect(first.status).toBe(200)

			const second = await fetch(`${server.baseUrl}/subscribe/chan-b`, {
				headers: { Authorization: `Bearer ${TOKEN}` },
			})
			expect(second.status).toBe(503)
			const body = (await second.json()) as { error: string }
			expect(body.error).toContain("Too Many Subscriptions")
		} finally {
			ac.abort()
		}
	})
})

describe("UPREDIS_ALLOW_DANGEROUS_COMMANDS=true permits KEYS over HTTP", () => {
	let server: SpawnedServer
	beforeAll(async () => {
		server = await spawnServer({ UPREDIS_ALLOW_DANGEROUS_COMMANDS: "true" })
	}, 30_000)
	afterAll(() => server?.close())

	test("KEYS runs instead of returning 400", async () => {
		const res = await fetch(`${server.baseUrl}/`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify(["KEYS", "config-variants:nonexistent:*"]),
		})
		expect(res.status).toBe(200)
		const body = (await res.json()) as { result: unknown }
		expect(Array.isArray(body.result)).toBe(true)
	})
})

describe("UPREDIS_ALLOW_TOKEN_QUERY_PARAM=false requires the header", () => {
	let server: SpawnedServer
	beforeAll(async () => {
		server = await spawnServer({ UPREDIS_ALLOW_TOKEN_QUERY_PARAM: "false" })
	}, 30_000)
	afterAll(() => server?.close())

	test("?_token auth is rejected with 401 when disabled", async () => {
		const res = await fetch(`${server.baseUrl}/?_token=${TOKEN}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(["PING"]),
		})
		expect(res.status).toBe(401)
	})

	test("the Authorization header still works", async () => {
		const res = await fetch(`${server.baseUrl}/`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify(["PING"]),
		})
		expect(res.status).toBe(200)
	})
})

describe("PUBLISH blocklist covers every publishing endpoint", () => {
	let server: SpawnedServer
	beforeAll(async () => {
		server = await spawnServer({ UPREDIS_BLOCKED_COMMANDS: "PUBLISH" })
	}, 30_000)
	afterAll(() => server?.close())

	test("generic command and publish shortcut both reject the configured command", async () => {
		for (const path of ["/", "/publish/blocklist-audit/hello"]) {
			const res = await fetch(`${server.baseUrl}${path}`, {
				method: "POST",
				headers: authHeaders,
				...(path === "/" ? { body: JSON.stringify(["PUBLISH", "blocklist-audit", "hello"]) } : {}),
			})
			expect(res.status).toBe(400)
			expect(await res.json()).toEqual({
				error: "PUBLISH is not allowed — it is in the UPREDIS_BLOCKED_COMMANDS blocklist",
			})
		}
	})
})
