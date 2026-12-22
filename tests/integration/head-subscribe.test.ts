import { afterAll, beforeAll, expect, test } from "bun:test"
import { type SpawnedServer, spawnServer } from "./spawn-server"
import { type StallableRedisProxy, startStallableRedisProxy } from "./stallable-redis"

let proxy: StallableRedisProxy
let server: SpawnedServer

beforeAll(async () => {
	proxy = await startStallableRedisProxy()
	server = await spawnServer({
		UPREDIS_REDIS_URL: `redis://127.0.0.1:${proxy.port}`,
		UPREDIS_MAX_SUBSCRIPTIONS: "1",
	})
}, 30_000)

afterAll(() => {
	server?.close()
	proxy?.close()
})

for (const endpoint of ["subscribe", "psubscribe"]) {
	test(`HEAD /${endpoint} releases its slot and its Redis connection`, async () => {
		const headers = { Authorization: `Bearer ${server.token}` }
		const head = await fetch(`${server.baseUrl}/${endpoint}/head-probe`, {
			method: "HEAD",
			headers,
		})
		expect(head.status).toBe(200)

		// Only one slot exists, so a subscription succeeds once HEAD has let go of it.
		const controller = new AbortController()
		const deadline = Date.now() + 3000
		let status: number
		do {
			const res = await fetch(`${server.baseUrl}/${endpoint}/after-head`, {
				headers,
				signal: controller.signal,
			})
			status = res.status
			if (status === 503) {
				await res.text()
				await Bun.sleep(20)
			}
		} while (status === 503 && Date.now() < deadline)
		controller.abort()
		expect(status).toBe(200)

		while (proxy.clientCount > 1 && Date.now() < deadline) await Bun.sleep(10)
		expect(proxy.clientCount).toBe(1) // only the shared connection remains
	})
}
