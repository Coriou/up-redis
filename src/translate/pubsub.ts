/** Format an SSE subscribe confirmation event (Upstash protocol) */
export function formatSubscribeEvent(channel: string, count: number): string {
	return `subscribe,${channel},${count}`
}

/** Format an SSE pattern-subscribe confirmation event (Upstash protocol) */
export function formatPatternSubscribeEvent(pattern: string, count: number): string {
	return `psubscribe,${pattern},${count}`
}

/** Format an SSE message event (Upstash protocol) */
export function formatMessageEvent(channel: string, message: string): string {
	return `message,${channel},${normalizeMessagePayload(message)}`
}

/** Format an SSE pattern message event (Upstash protocol) */
export function formatPatternMessageEvent(
	pattern: string,
	channel: string,
	message: string,
): string {
	return `pmessage,${pattern},${channel},${normalizeMessagePayload(message)}`
}

/**
 * Normalize a PubSub message payload for SSE transport.
 *
 * Valid JSON keeps its values and numeric lexemes; physical CR/LF whitespace is
 * removed (JSON strings cannot contain unescaped CR/LF). Other text is
 * JSON-stringified. This
 * guarantees the formatted event is a single line (newlines are escaped), so
 * SSE framing can never split a payload and the SDK's JSON.parse restores the
 * exact original string.
 */
function normalizeMessagePayload(message: string): string {
	try {
		JSON.parse(message)
		return message.replace(/[\r\n]/g, "")
	} catch {
		return JSON.stringify(message)
	}
}

/**
 * Ordering buffer for an SSE subscription.
 *
 * Redis can deliver a message the instant a subscription is established — before
 * the subscribe/psubscribe confirmation has been written to the stream. The
 * Upstash SDK expects the confirmation to be the FIRST event, so data pushed
 * before `release()` is queued and then emitted, in order, once the confirmation
 * has been sent. After release, data is emitted immediately.
 *
 * `emit` is injected so this stays pure and unit-testable.
 */
export function createConfirmationOrderedBuffer(
	emit: (data: string) => void,
	maxPending: number,
): {
	/** False when the pending buffer overflowed and the subscription must close. */
	push: (data: string) => boolean
	release: () => void
} {
	let released = false
	let overflowed = false
	const pending: string[] = []
	return {
		push(data: string) {
			if (overflowed) return false
			if (released) {
				emit(data)
			} else if (pending.length < maxPending) {
				pending.push(data)
			} else {
				pending.length = 0
				overflowed = true
				return false
			}
			return true
		},
		release() {
			released = true
			for (const data of pending.splice(0)) {
				emit(data)
			}
		},
	}
}
