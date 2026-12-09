import { describe, expect, test } from "bun:test"
import { withTimeout } from "../../src/util/timeout"
import { createRedis, randomKey } from "./setup"

const redis = createRedis()

describe("SDK PubSub target names", () => {
	for (const mode of ["subscribe", "psubscribe"] as const) {
		test(`${mode} round-trips URL-reserved characters and literal percent escapes`, async () => {
			const prefix = `${randomKey("encoded")}/price?#%2F`
			const channel = `${prefix}:updates`
			const target = mode === "psubscribe" ? `${prefix}:*` : channel
			const sub = redis[mode]([target])
			const ready = Promise.withResolvers<number>()
			const message = Promise.withResolvers<{
				channel: string
				pattern?: string
				message: unknown
			}>()
			sub.on(mode, ready.resolve)
			sub.on(mode === "psubscribe" ? "pmessage" : "message", message.resolve)
			try {
				await withTimeout(ready.promise, 3000, "subscribe confirmation")
				expect(await redis.publish(channel, "hello")).toBe(1)
				expect(await withTimeout(message.promise, 3000, "message delivery")).toEqual(
					mode === "psubscribe"
						? { channel, pattern: target, message: "hello" }
						: { channel, message: "hello" },
				)
			} finally {
				await sub.unsubscribe()
			}
		})

		test(`${mode} reports an error for comma-containing targets`, async () => {
			const sub = redis[mode]([`${randomKey("delimiter")},comma`])
			const error = Promise.withResolvers<Error>()
			sub.on("error", error.resolve)
			try {
				expect((await withTimeout(error.promise, 3000, "invalid target")).message).toContain(
					"Invalid",
				)
			} finally {
				await sub.unsubscribe()
			}
		})
	}

	test("a broad pattern reports an unsupported external channel without corrupting messages", async () => {
		const prefix = randomKey("pattern-delimiter")
		const sub = redis.psubscribe([`${prefix}*`])
		const ready = Promise.withResolvers<void>()
		const message = Promise.withResolvers<{ channel: string; message: unknown }>()
		const error = Promise.withResolvers<Error>()
		const received: unknown[] = []
		sub.on("psubscribe", () => ready.resolve())
		sub.on("pmessage", (data) => {
			received.push(data)
			message.resolve(data)
		})
		sub.on("error", error.resolve)
		try {
			await withTimeout(ready.promise, 3000, "pattern confirmation")
			await redis.publish(`${prefix}:valid`, "hello")
			expect(await withTimeout(message.promise, 3000, "valid message")).toMatchObject({
				channel: `${prefix}:valid`,
				message: "hello",
			})
			// Generic commands and external Redis publishers can use any Redis channel.
			await redis.publish(`${prefix},comma`, "must not be delivered under a different name")
			expect((await withTimeout(error.promise, 3000, "unsupported channel")).message).toContain(
				"Channel cannot be represented",
			)
			expect(received).toHaveLength(1)
		} finally {
			await sub.unsubscribe()
		}
	})
})
