import { flattenScorePairs } from "./score-pairs"

/**
 * Normalize RESP3 values to RESP2-compatible JSON.
 *
 * Bun.redis speaks RESP3 which returns richer types (Map, Boolean, Set).
 * The @upstash/redis SDK expects RESP2-style JSON responses.
 *
 * Key translations:
 * - RESP3 Boolean → integer (true → 1, false → 0)
 * - RESP3 Map (JS Object) → flat alternating array [key, val, key, val]
 * - Arrays → recursively normalize each element
 * - Strings, numbers, null → pass through
 *
 * `depth` guards against a pathologically deep reply (e.g. a deeply-nested array
 * returned by EVAL) recursing into a stack overflow that would crash the process.
 */
const MAX_NORMALIZE_DEPTH = 64

export function normalizeResp3(value: unknown, depth = 0): unknown {
	if (depth > MAX_NORMALIZE_DEPTH) {
		throw new Error(`Redis reply nesting exceeds maximum depth of ${MAX_NORMALIZE_DEPTH}`)
	}
	if (value === null || value === undefined) return null
	if (typeof value === "boolean") return value ? 1 : 0
	if (typeof value === "number") {
		// JSON.stringify turns Infinity/-Infinity/NaN into null, which would silently
		// corrupt e.g. ZSCORE / ZADD INCR / ZINCRBY / GEODIST of an infinite score.
		// Emit the Redis string forms ("inf"/"-inf"/"nan") that real Redis and Upstash return.
		if (!Number.isFinite(value)) {
			if (value === Number.POSITIVE_INFINITY) return "inf"
			if (value === Number.NEGATIVE_INFINITY) return "-inf"
			return "nan"
		}
		return value
	}
	if (typeof value === "string") return value
	if (Array.isArray(value)) return value.map((v) => normalizeResp3(v, depth + 1))

	if (typeof value === "object") {
		// Binary data → UTF-8 string. Bun.redis may surface bytes as Buffer,
		// Uint8Array, or another typed-array view; ArrayBuffer.isView catches them all.
		if (ArrayBuffer.isView(value)) {
			// DataView has no .buffer-as-bytes contract that matches what Buffer.from
			// expects; fall through to the generic object branch instead.
			if (!(value instanceof DataView)) {
				return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("utf-8")
			}
		}

		// Raw ArrayBuffer (rare, but possible if a caller hands one in directly)
		if (value instanceof ArrayBuffer) {
			return Buffer.from(value).toString("utf-8")
		}

		// JavaScript Map → flat alternating array (safety net)
		if (value instanceof Map) {
			const flat: unknown[] = []
			for (const [k, v] of value) {
				flat.push(String(k), normalizeResp3(v, depth + 1))
			}
			return flat
		}

		// JavaScript Set → array (safety net, Bun.redis usually does this already)
		if (value instanceof Set) return [...value].map((v) => normalizeResp3(v, depth + 1))

		// RESP3 Map → flat alternating array
		// Bun.redis creates null-prototype objects for Maps; Object.entries() handles them
		const entries = Object.entries(value as Record<string, unknown>)
		const flat: unknown[] = []
		for (const [k, v] of entries) {
			flat.push(k, normalizeResp3(v, depth + 1))
		}
		return flat
	}

	return String(value) // fallback for bigint etc.
}

/** Apply the RESP2 shape of the command before the optional base64 encoding step. */
export function normalizeCommandResult(
	value: unknown,
	parsed?: { command: string; args: string[] } | null,
): unknown {
	if (!parsed) return normalizeResp3(value)
	const command = parsed.command.toUpperCase()
	if (
		(command === "XREAD" || command === "XREADGROUP") &&
		value !== null &&
		typeof value === "object" &&
		!Array.isArray(value)
	) {
		// RESP2 returns [stream, entries] tuples. Bun's RESP3 map can enumerate
		// integer-like stream names in numeric order, so use Redis's request order.
		const streams = value instanceof Map ? new Map(value) : new Map(Object.entries(value))
		const result: unknown[] = []
		const args = parsed.args
		for (let i = 0; i < args.length; i++) {
			const option = args[i].toUpperCase()
			if (command === "XREADGROUP" && option === "GROUP") i += 2
			if (option !== "STREAMS") continue
			const keyCount = (args.length - i - 1) / 2
			for (const key of args.slice(i + 1, i + 1 + keyCount)) {
				if (streams.has(key)) {
					result.push([key, normalizeResp3(streams.get(key), 1)])
					streams.delete(key)
				}
			}
			break
		}
		return result
	}
	return flattenScorePairs(command, parsed.args, normalizeResp3(value))
}
