import type { RedisClient } from "bun"
import type { Context } from "hono"
import { Hono } from "hono"
import { type SSEStreamingApi, streamSSE } from "hono/streaming"
import { checkBlockedCommand } from "../commands"
import { config } from "../config"
import { log } from "../logger"
import { createDedicatedConnection, readyClient } from "../redis"
import { createPatternSubscription, type PatternSubscription } from "../redis-pattern"
import { shuttingDown } from "../shutdown"
import {
	createConfirmationOrderedBuffer,
	formatMessageEvent,
	formatPatternMessageEvent,
	formatPatternSubscribeEvent,
	formatSubscribeEvent,
} from "../translate/pubsub"
import { createSlotLimiter } from "../util/slot-limiter"
import { withTimeout } from "../util/timeout"

// Bound subscription setup after the dedicated TCP connection is established.
const COMMAND_TIMEOUT_MS = 10_000

type ActiveSubscription = {
	target: string
	redis?: RedisClient
	pattern?: PatternSubscription
	stream: SSEStreamingApi
}

const activeSubscriptions = new Set<ActiveSubscription>()

/**
 * Caps concurrent SSE subscriptions. Each holds a dedicated Bun.redis connection, so
 * without a cap an authenticated client could exhaust the proxy's file descriptors.
 * A synchronous counting limiter (rather than checking `activeSubscriptions.size`)
 * closes the TOCTOU window: a slot is reserved in the same tick as the check, before
 * the `await createDedicatedConnection()`, so concurrent bursts can't overshoot.
 */
const subscriptionLimiter = createSlotLimiter(config.maxSubscriptions)

export const pubsubRoutes = new Hono()

const MAX_CHANNEL_NAME_LENGTH = 512
/**
 * SSE keep-alive interval. Many proxies (nginx, CloudFront, Cloudflare) close
 * idle connections after 30–60s. Sending an SSE comment line every 15s keeps
 * the connection warm without polluting the data stream — comments start with
 * `:` and are ignored by the EventSource spec.
 */
const KEEPALIVE_INTERVAL_MS = 15_000

/**
 * Max un-acknowledged SSE writes before we treat the consumer as stuck. SSE writes are
 * fire-and-forget, so a fast publisher feeding a slow/stalled subscriber would otherwise
 * buffer messages without bound and grow memory per connection. Past this many in-flight
 * writes we stop writing and tear the subscription down via `onStuck`.
 */
export const MAX_OUTSTANDING_SSE_WRITES = 1024

/**
 * Wrap an SSE stream with a bounded number of outstanding (un-settled) writes. Returns a
 * writer that drops + signals `onStuck` once the backlog is exceeded, instead of letting
 * a slow consumer grow memory unbounded.
 */
export function createBoundedSseWriter(
	stream: Pick<SSEStreamingApi, "writeSSE">,
	onStuck: () => void,
): (data: string) => void {
	let outstanding = 0
	let stuck = false
	return (data: string) => {
		if (stuck) return
		if (outstanding >= MAX_OUTSTANDING_SSE_WRITES) {
			stuck = true
			onStuck()
			return
		}
		outstanding++
		stream.writeSSE({ data }).then(
			() => {
				outstanding--
			},
			() => {
				outstanding--
				if (!stuck) {
					stuck = true
					onStuck()
				}
			},
		)
	}
}

/** Observe cancellation even when Hono already delivered the abort notification. */
export function subscriptionAbort(
	stream: Pick<SSEStreamingApi, "onAbort" | "aborted">,
): Promise<void> {
	if (stream.aborted) return Promise.resolve()
	return new Promise((resolve) => stream.onAbort(resolve))
}

async function writeConfirmation(stream: SSEStreamingApi, data: string): Promise<boolean> {
	try {
		await withTimeout(stream.writeSSE({ data }), COMMAND_TIMEOUT_MS, "subscription confirmation")
		return !stream.aborted
	} catch {
		stream.abort()
		return false
	}
}

/** Reject null bytes and ASCII control characters (0x00–0x1F, 0x7F) */
function hasControlCharacters(str: string): boolean {
	for (let i = 0; i < str.length; i++) {
		const code = str.charCodeAt(i)
		if (code <= 0x1f || code === 0x7f) return true
	}
	return false
}

async function handleSubscribe(c: Context) {
	const channel = c.req.param("channel") as string

	if (!isValidSubscriptionTarget(channel)) {
		return c.json({ error: "Invalid channel" }, 400)
	}

	// Reject new subscriptions during shutdown — the shutdownGuard middleware
	// already handles this, but check again here in case of any ordering bug.
	if (shuttingDown()) {
		return c.json({ error: "Service Unavailable" }, 503)
	}

	// Reserve a subscription slot synchronously (before any await) so concurrent
	// bursts cannot overshoot the cap. Released on every exit path below.
	if (!subscriptionLimiter.reserve()) {
		log.warn("subscription limit reached", {
			requestId: c.get("requestId"),
			active: subscriptionLimiter.count,
			limit: config.maxSubscriptions,
		})
		return c.json({ error: "Too Many Subscriptions" }, 503)
	}

	return streamSSE(c, async (stream) => {
		// Hono records aborts but does not replay them to new listeners. Observe
		// cancellation before the first await and recheck when connect returns.
		const abortPromise = subscriptionAbort(stream)
		let sub: RedisClient
		try {
			// Dedicated connection with autoReconnect disabled — see redis.ts.
			// A reconnect would silently lose the subscription on the Redis side
			// and the SSE stream would sit idle forever.
			sub = await createDedicatedConnection()
		} catch (err) {
			log.error("pubsub dedicated connection failed", {
				requestId: c.get("requestId"),
				error: err instanceof Error ? err.message : String(err),
			})
			subscriptionLimiter.release()
			try {
				await stream.close()
			} catch {}
			return
		}

		const entry: ActiveSubscription = { target: channel, redis: sub, stream }
		activeSubscriptions.add(entry)

		// Race: shutdown started between request entry and now. Bail to avoid
		// leaking the dedicated connection past closeAllSubscriptions().
		if (stream.aborted || shuttingDown()) {
			activeSubscriptions.delete(entry)
			subscriptionLimiter.release()
			try {
				sub.close()
			} catch {}
			try {
				await stream.close()
			} catch {}
			return
		}

		let keepaliveTimer: ReturnType<typeof setInterval> | null = null

		try {
			// Resolves when Redis connection drops
			const redisClosePromise = new Promise<void>((resolve) => {
				sub.onclose = () => resolve()
			})

			let disconnected = false
			// Tear the subscription down if the consumer stalls: aborting the stream fires
			// onAbort, ending the Promise.race below and running the cleanup finally.
			const onStuck = () => {
				disconnected = true
				try {
					stream.abort()
				} catch {}
			}
			const boundedWrite = createBoundedSseWriter(stream, onStuck)
			// Buffer messages until the subscribe confirmation is written, so the SDK
			// always sees the confirmation first even if a publisher races a message
			// in during subscription setup (mirrors the pattern-subscribe path).
			const ordered = createConfirmationOrderedBuffer(boundedWrite, MAX_OUTSTANDING_SSE_WRITES)
			const listener = (message: string, ch: string) => {
				if (disconnected || stream.aborted) return
				if (!ordered.push(formatMessageEvent(ch, message))) onStuck()
			}

			let count: number
			try {
				const subscribed = await withTimeout(
					Promise.race([sub.subscribe(channel, listener), abortPromise, redisClosePromise]),
					COMMAND_TIMEOUT_MS,
					"SUBSCRIBE",
				)
				if (subscribed === undefined || stream.aborted) return
				count = subscribed
			} catch (err) {
				log.warn("pubsub subscribe failed", {
					requestId: c.get("requestId"),
					error: err instanceof Error ? err.message : String(err),
				})
				return
			}

			// Send subscription confirmation (Upstash protocol) BEFORE any message,
			// then release any messages buffered during subscription setup.
			if (!(await writeConfirmation(stream, formatSubscribeEvent(channel, count)))) return
			ordered.release()

			log.debug("pubsub subscribe", { requestId: c.get("requestId") })

			// Periodic keep-alive comments to defeat idle-connection timeouts at
			// intermediaries (proxies, CDNs). Per SSE spec, lines starting with `:`
			// are comments and are ignored by EventSource clients and the Upstash
			// SDK reader (which only consumes lines starting with `data: `).
			//
			// Send one immediately so a proxy with a sub-15s idle timeout (and
			// no traffic on this channel) sees activity right away — otherwise
			// the connection could be torn down before the first interval fires.
			stream.write(":keep-alive\n\n").catch(() => {
				disconnected = true
			})
			keepaliveTimer = setInterval(() => {
				if (disconnected) return
				stream.write(":keep-alive\n\n").catch(() => {
					disconnected = true
				})
			}, KEEPALIVE_INTERVAL_MS)

			// Block until client disconnects or Redis drops
			await Promise.race([abortPromise, redisClosePromise])
		} finally {
			if (keepaliveTimer) clearInterval(keepaliveTimer)
			activeSubscriptions.delete(entry)
			subscriptionLimiter.release()
			// Closing a dedicated connection removes its Redis subscriptions. Do not
			// wait for UNSUBSCRIBE: teardown must also work with a stalled upstream.
			try {
				sub.close()
			} catch {
				// Idempotent; ignore.
			}
			log.debug("pubsub unsubscribe", { requestId: c.get("requestId") })
		}
	})
}

async function handlePatternSubscribe(c: Context) {
	const pattern = c.req.param("pattern") as string

	if (!isValidSubscriptionTarget(pattern)) {
		return c.json({ error: "Invalid pattern" }, 400)
	}

	if (shuttingDown()) {
		return c.json({ error: "Service Unavailable" }, 503)
	}

	if (!subscriptionLimiter.reserve()) {
		log.warn("subscription limit reached", {
			requestId: c.get("requestId"),
			active: subscriptionLimiter.count,
			limit: config.maxSubscriptions,
		})
		return c.json({ error: "Too Many Subscriptions" }, 503)
	}

	return streamSSE(c, async (stream) => {
		let disconnected = false

		const onStuck = () => {
			disconnected = true
			try {
				stream.abort()
			} catch {}
		}
		const writeData = createBoundedSseWriter(stream, onStuck)
		const ordered = createConfirmationOrderedBuffer(writeData, MAX_OUTSTANDING_SSE_WRITES)
		const abortPromise = subscriptionAbort(stream)

		let sub: PatternSubscription
		try {
			sub = await createPatternSubscription(pattern, (matchedPattern, channel, message) => {
				if (disconnected || stream.aborted) return
				// A broad pattern can match names that cannot be represented in the
				// SDK's comma-delimited wire format, even from an external publisher.
				if (!isValidSubscriptionTarget(channel)) {
					disconnected = true
					log.warn("pubsub channel cannot be represented in SSE", {
						requestId: c.get("requestId"),
					})
					// The SDK dispatches the error event with a string message. Never
					// interpolate the untrusted channel into the delimiter fields.
					stream
						.writeSSE({
							data: 'error,,"Channel cannot be represented in the PubSub SSE format"',
						})
						.then(onStuck, onStuck)
					return
				}
				const data = formatPatternMessageEvent(matchedPattern, channel, message)
				if (!ordered.push(data)) onStuck()
			})
		} catch (err) {
			log.error("pubsub pattern connection failed", {
				requestId: c.get("requestId"),
				error: err instanceof Error ? err.message : String(err),
			})
			subscriptionLimiter.release()
			try {
				await stream.close()
			} catch {}
			return
		}

		const entry: ActiveSubscription = { target: pattern, pattern: sub, stream }
		activeSubscriptions.add(entry)

		if (disconnected || stream.aborted || shuttingDown()) {
			activeSubscriptions.delete(entry)
			subscriptionLimiter.release()
			sub.close()
			try {
				await stream.close()
			} catch {}
			return
		}

		let keepaliveTimer: ReturnType<typeof setInterval> | null = null

		try {
			if (!(await writeConfirmation(stream, formatPatternSubscribeEvent(pattern, sub.count))))
				return
			ordered.release()

			log.debug("pubsub psubscribe", { requestId: c.get("requestId") })

			stream.write(":keep-alive\n\n").catch(() => {
				disconnected = true
			})
			keepaliveTimer = setInterval(() => {
				if (disconnected) return
				stream.write(":keep-alive\n\n").catch(() => {
					disconnected = true
				})
			}, KEEPALIVE_INTERVAL_MS)

			await Promise.race([abortPromise, sub.closed])
		} finally {
			if (keepaliveTimer) clearInterval(keepaliveTimer)
			activeSubscriptions.delete(entry)
			subscriptionLimiter.release()
			sub.close()
			log.debug("pubsub punsubscribe", { requestId: c.get("requestId") })
		}
	})
}

async function handlePublish(c: Context) {
	const channel = c.req.param("channel") as string
	const message = c.req.param("message") as string

	if (!isValidSubscriptionTarget(channel)) {
		return c.json({ error: "Invalid channel name" }, 400)
	}

	try {
		const blocked = checkBlockedCommand("PUBLISH", [channel, message])
		if (blocked) return c.json({ error: blocked }, 400)
		const result = await (await readyClient(c)).publish(channel, message)
		return c.json({ result })
	} catch (err) {
		const errorMessage = err instanceof Error ? err.message : String(err)
		return c.json({ error: errorMessage }, 400)
	}
}

// SDK uses POST, custom clients (like resumable-stream adapter) use GET
pubsubRoutes.post("/subscribe/:channel", handleSubscribe)
pubsubRoutes.get("/subscribe/:channel", handleSubscribe)
pubsubRoutes.post("/psubscribe/:pattern", handlePatternSubscribe)
pubsubRoutes.get("/psubscribe/:pattern", handlePatternSubscribe)
pubsubRoutes.post("/publish/:channel/:message", handlePublish)

/** Close all active subscriptions (called during graceful shutdown) */
export async function closeAllSubscriptions(): Promise<void> {
	const entries = [...activeSubscriptions]
	if (entries.length === 0) return

	log.info("closing active subscriptions", { count: entries.length })

	await Promise.allSettled(
		entries.map(async (entry) => {
			activeSubscriptions.delete(entry)
			try {
				entry.stream.abort()
			} catch {}
			if (entry.redis) {
				try {
					entry.redis.close()
				} catch {}
			}
			entry.pattern?.close()
		}),
	)
}

/** Get count of active subscriptions */
export function activeSubscriptionCount(): number {
	return activeSubscriptions.size
}

function isValidSubscriptionTarget(target: string): boolean {
	return Boolean(
		target &&
			target.length <= MAX_CHANNEL_NAME_LENGTH &&
			!target.includes(",") &&
			!hasControlCharacters(target),
	)
}
