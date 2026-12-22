import { RedisClient } from "bun"
import type { Context } from "hono"
import { config } from "./config"
import { log } from "./logger"
import { withTimeout } from "./util/timeout"

let client: RedisClient | null = null
let lastPingOk = true
let lastPingTime = 0
const PING_CACHE_MS = 1000
const STARTUP_PING_TIMEOUT_MS = 10_000
const RUNTIME_PING_TIMEOUT_MS = 5_000

export function getClient(): RedisClient {
	if (!client) {
		throw new Error("Redis client not initialized. Call initRedis() first.")
	}
	return client
}

// Bun sends these commands separately, after outstanding replies arrive.
// Keep that wait here so we can check the request again before each batch.
// See AUTO_PIPELINE_DISALLOWED_COMMANDS in Bun's src/valkey/command.rs.
// Other entries are blocked by commands.ts (UNPSUBSCRIBE is in Bun 1.3.6).
const separate = new Set(["INFO", "SCRIPT", "CLUSTER", "PIPELINE", "UNPSUBSCRIBE"])
const batch = new Set<Promise<void>>()
let barrier: Promise<void> | undefined
let reconnectPing: Promise<unknown> | undefined

export function sendCommand(c: Context, command: string, args: string[]) {
	const alone = separate.has(command.toUpperCase())
	const wait = alone ? Promise.all(batch) : barrier
	if (alone) batch.clear()

	async function send() {
		if (wait) await wait
		const redis = getClient()
		// Only a PING may wait in Bun's offline queue. Share it across callers.
		while (!c.get("timedOut") && (reconnectPing || !redis.connected)) {
			reconnectPing ??= redis.ping().finally(() => {
				reconnectPing = undefined
			})
			await reconnectPing
		}
		if (c.get("timedOut")) throw new Error("Request timed out before reaching Redis")
		return redis.send(command, args)
	}

	return track(send(), alone)
}

function track<T>(result: Promise<T>, alone = false) {
	// Command errors belong to their own caller. A later batch still runs.
	const finish = (): void => {
		batch.delete(done)
		if (barrier === done) barrier = undefined
	}
	const done = result.then(finish, finish)
	batch.add(done)
	if (alone) barrier = done
	return result
}

export async function initRedis(): Promise<void> {
	client = new RedisClient(config.redisUrl, {
		connectionTimeout: 10_000,
		autoReconnect: true,
		maxRetries: 10,
		enableAutoPipelining: true,
		enableOfflineQueue: true,
	})

	client.onconnect = () => {
		lastPingOk = true
		log.info("redis connected")
	}
	client.onclose = (error?: Error) => {
		// On a clean `client.close()` Bun does not always pass an Error.
		// Defensive against undefined to avoid TypeError on shutdown.
		lastPingOk = false
		log.warn("redis disconnected", { error: error?.message ?? "connection closed" })
	}

	// Bound startup so a hung Redis doesn't wedge the entire process forever.
	// connectionTimeout above bounds the TCP handshake; this bounds the PING reply.
	const pong = await withTimeout(client.ping(), STARTUP_PING_TIMEOUT_MS, "Redis PING")
	if (pong !== "PONG") {
		throw new Error(`Redis PING failed: ${pong}`)
	}
}

/**
 * Create a dedicated Redis connection for use cases that need an isolated
 * connection: MULTI/EXEC transactions and PubSub subscriptions.
 *
 * Both autoReconnect and enableOfflineQueue are disabled because:
 *
 * - Subscriber state is per-connection on the Redis server. If the connection
 *   silently reconnects, the server forgets the subscription and the SSE
 *   stream sits idle waiting for messages that never arrive.
 * - MULTI state is per-connection. A reconnect mid-transaction would either
 *   send queued commands without MULTI context (corrupting state) or run them
 *   on a fresh connection (silent transaction abort).
 *
 * Disabling auto-reconnect makes the failure mode loud: any drop surfaces as
 * an error and `onclose` fires so cleanup paths can run.
 *
 * Auto-pipelining is disabled because dedicated connections handle
 * single-flight command sequences (subscribe, then wait; or MULTI → cmds → EXEC),
 * not concurrent traffic, so batching has nothing to batch.
 */
export async function createDedicatedConnection(): Promise<RedisClient> {
	const conn = new RedisClient(config.redisUrl, {
		connectionTimeout: 10_000,
		autoReconnect: false,
		maxRetries: 0,
		enableAutoPipelining: false,
		enableOfflineQueue: false,
	})
	await conn.connect()
	return conn
}

export async function isRedisHealthy(): Promise<boolean> {
	if (!client) return false

	// Fast path: client reports disconnected
	if (!client.connected) {
		lastPingOk = false
		return false
	}

	// Return cached result within the cache window
	const now = Date.now()
	if (now - lastPingTime < PING_CACHE_MS) return lastPingOk

	// Set time before PING to prevent concurrent callers from stampeding
	lastPingTime = now
	try {
		// /health is registered before the request-timeout middleware, so bound the
		// probe here — otherwise a wedged-but-TCP-alive Redis would hang the request.
		const pong = await withTimeout(track(client.ping()), RUNTIME_PING_TIMEOUT_MS, "Redis PING")
		lastPingOk = pong === "PONG"
	} catch {
		lastPingOk = false
	}
	return lastPingOk
}

export async function closeRedis(): Promise<void> {
	if (client) {
		try {
			client.close()
		} catch {
			// Already closed or in a bad state — nothing to do.
		}
		client = null
	}
}
