import { afterAll, beforeAll, expect, test } from "bun:test"
import { createServer, type Socket } from "node:net"
import { RespParser } from "../../src/redis-pattern"
import { type SpawnedServer, spawnServer } from "./spawn-server"

/** A Redis stand-in that can drop its clients, then hold their next handshake until told. */
async function startRedisStandIn() {
	const sockets = new Set<Socket>()
	const held = new Set<Socket>()
	const written: string[] = []
	const received: string[] = []
	let resume: (() => void) | undefined
	let offline = false
	let stalled = Promise.withResolvers<void>()
	const greet = (socket: Socket) => socket.write("%1\r\n+proto\r\n:3\r\n")
	const server = createServer((socket) => {
		sockets.add(socket)
		socket.on("close", () => sockets.delete(socket))
		socket.on("error", () => {})
		const parser = new RespParser()
		let transaction: string[] | null = null
		socket.on("data", (chunk) => {
			for (const command of parser.push(Buffer.from(chunk))) {
				if (!Array.isArray(command)) continue
				const [name, key] = command.map(String)
				received.push(name.toUpperCase())
				switch (name.toUpperCase()) {
					case "HELLO":
						if (offline) {
							held.add(socket)
							stalled.resolve()
						} else greet(socket)
						break
					case "PING":
						socket.write("+PONG\r\n")
						break
					case "ECHO":
						resume = () => socket.write(transaction ? "+QUEUED\r\n" : "+hello\r\n")
						break
					case "INFO":
						socket.write("+info\r\n")
						break
					case "MULTI":
						transaction = []
						socket.write("+OK\r\n")
						break
					case "EXEC":
						written.push(...(transaction ?? []))
						socket.write("*1\r\n+OK\r\n")
						break
					case "SET":
						;(transaction ?? written).push(key)
						socket.write(transaction ? "+QUEUED\r\n" : "+OK\r\n")
						break
					case "PUBLISH":
						written.push(key)
						socket.write(":0\r\n")
						break
					default:
						socket.write("-ERR unexpected command\r\n")
				}
			}
		})
	})
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
	const address = server.address()
	if (!address || typeof address === "string") throw new Error("No listener port")
	return {
		url: `redis://127.0.0.1:${address.port}`,
		written,
		received,
		resume: () => resume?.(),
		get clientCount() {
			return sockets.size
		},
		/** Resolves once the shared client is back and waiting for its handshake. */
		drop() {
			offline = true
			stalled = Promise.withResolvers<void>()
			for (const socket of sockets) socket.destroy()
			return stalled.promise
		},
		recover() {
			offline = false
			for (const socket of held) if (!socket.destroyed) greet(socket)
			held.clear()
		},
		close() {
			for (const socket of sockets) socket.destroy()
			server.close()
		},
	}
}

let redis: Awaited<ReturnType<typeof startRedisStandIn>>
let server: SpawnedServer

beforeAll(async () => {
	redis = await startRedisStandIn()
	server = await spawnServer({
		UPREDIS_REDIS_URL: redis.url,
		UPREDIS_REQUEST_TIMEOUT: "1000",
	})
}, 30_000)

afterAll(() => {
	server?.close()
	redis?.close()
})

async function post(path: string, body?: unknown): Promise<number> {
	const res = await fetch(`${server.baseUrl}${path}`, {
		method: "POST",
		headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json" },
		body: body ? JSON.stringify(body) : undefined,
	})
	await res.text()
	return res.status
}

test("a command waits out a Redis cut shorter than the request timeout", async () => {
	redis.written.length = 0
	await redis.drop()
	const pending = post("/", ["SET", "short-cut", "1"])
	await Bun.sleep(100)
	expect(redis.written).toEqual([])
	redis.recover()
	expect(await pending).toBe(200)
	expect(redis.written).toEqual(["short-cut"])
})

test("nothing runs after its request timed out while Redis was away", async () => {
	redis.written.length = 0
	redis.received.length = 0
	await redis.drop()
	const statuses = await Promise.all([
		post("/", ["SET", "command", "1"]),
		post("/pipeline", [["SET", "pipeline", "1"]]),
		post("/publish/publish/1"),
		post("/multi-exec", [["SET", "transaction", "1"]]),
	])
	expect(statuses).toEqual([504, 504, 504, 504])

	redis.recover()
	expect(await post("/", ["SET", "fresh", "1"])).toBe(200)
	// The transaction has a connection of its own: let it finish before looking.
	const deadline = Date.now() + 3000
	while (redis.clientCount > 1 && Date.now() < deadline) await Bun.sleep(10)
	expect(redis.clientCount).toBe(1)
	expect(redis.written).toEqual(["fresh"])
	expect(redis.received).not.toContain("MULTI")
})

test("a mixed pipeline stops at the last batch sent before the timeout", async () => {
	redis.received.length = 0
	const status = await post("/pipeline", [["ECHO", "hello"], ["INFO"], ["PING"]])
	redis.resume()
	expect(status).toBe(504)
	expect(await post("/", ["SET", "after-pipeline", "1"])).toBe(200)
	expect(redis.received).toEqual(["ECHO", "SET"])
})

test("a transaction stops queuing when the request times out", async () => {
	redis.received.length = 0
	const status = await post("/multi-exec", [["ECHO", "hello"], ["PING"]])
	redis.resume()
	expect(status).toBe(504)
	const deadline = Date.now() + 3000
	while (redis.clientCount > 1 && Date.now() < deadline) await Bun.sleep(10)
	expect(redis.clientCount).toBe(1)
	expect(redis.received).toEqual(["HELLO", "MULTI", "ECHO"])
})
