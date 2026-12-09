import { describe, expect, test } from "bun:test"
import { normalizeCommandResult, normalizeResp3 } from "../../src/translate/response"

test("stream tuples keep numeric key request order and skip streams without matches", () => {
	const entry = [["1-0", ["field", "value"]]]
	const response = { "12": entry, "2": entry }
	const args = [
		"GROUP",
		"streams",
		"consumer",
		"COUNT",
		"1",
		"STREAMS",
		"12",
		"9",
		"2",
		">",
		">",
		">",
	]
	expect(normalizeCommandResult(response, { command: "xreadgroup", args })).toEqual([
		["12", entry],
		["2", entry],
	])
})

describe("normalizeResp3", () => {
	// Passthrough types
	test("string passes through", () => {
		expect(normalizeResp3("hello")).toBe("hello")
	})

	test("throws on pathologically deep nesting instead of overflowing the stack", () => {
		// A hostile/buggy reply (e.g. a deeply-nested array returned by EVAL) must not
		// be able to recurse normalizeResp3 into a stack overflow that crashes the proxy.
		let deep: unknown = "leaf"
		for (let i = 0; i < 200; i++) deep = [deep]
		expect(() => normalizeResp3(deep)).toThrow(/depth/)
	})

	test("normal nesting well within the cap is fine", () => {
		expect(normalizeResp3([[["a"]], [1, 2]])).toEqual([[["a"]], [1, 2]])
	})

	test("empty string passes through", () => {
		expect(normalizeResp3("")).toBe("")
	})

	test("integer passes through", () => {
		expect(normalizeResp3(42)).toBe(42)
	})

	test("float passes through", () => {
		expect(normalizeResp3(3.14)).toBe(3.14)
	})

	test("zero passes through", () => {
		expect(normalizeResp3(0)).toBe(0)
	})

	test("negative number passes through", () => {
		expect(normalizeResp3(-1)).toBe(-1)
	})

	// Non-finite numbers: JSON.stringify turns Infinity/NaN into null, which would
	// corrupt ZSCORE / ZADD INCR / ZINCRBY / GEODIST of infinite scores. Map them to
	// the Redis string forms instead (what real Redis and Upstash return).
	test("positive infinity becomes the string inf", () => {
		expect(normalizeResp3(Number.POSITIVE_INFINITY)).toBe("inf")
	})

	test("negative infinity becomes the string -inf", () => {
		expect(normalizeResp3(Number.NEGATIVE_INFINITY)).toBe("-inf")
	})

	test("NaN becomes the string nan", () => {
		expect(normalizeResp3(Number.NaN)).toBe("nan")
	})

	test("non-finite numbers inside an array are normalized", () => {
		expect(normalizeResp3([Number.POSITIVE_INFINITY, 1, Number.NEGATIVE_INFINITY])).toEqual([
			"inf",
			1,
			"-inf",
		])
	})

	test("null passes through", () => {
		expect(normalizeResp3(null)).toBe(null)
	})

	test("undefined becomes null", () => {
		expect(normalizeResp3(undefined)).toBe(null)
	})

	// Boolean → integer
	test("true becomes 1", () => {
		expect(normalizeResp3(true)).toBe(1)
	})

	test("false becomes 0", () => {
		expect(normalizeResp3(false)).toBe(0)
	})

	// Object → flat alternating array (RESP3 Map)
	test("simple object becomes flat array", () => {
		expect(normalizeResp3({ a: 1, b: 2 })).toEqual(["a", 1, "b", 2])
	})

	test("empty object becomes empty array", () => {
		expect(normalizeResp3({})).toEqual([])
	})

	test("object with string values", () => {
		expect(normalizeResp3({ field: "value", name: "Ben" })).toEqual([
			"field",
			"value",
			"name",
			"Ben",
		])
	})

	test("nested object flattens recursively", () => {
		expect(normalizeResp3({ a: { x: 1 } })).toEqual(["a", ["x", 1]])
	})

	test("null-prototype object (Bun.redis RESP3 Map)", () => {
		const obj = Object.create(null)
		obj.field1 = "val1"
		obj.field2 = "val2"
		expect(normalizeResp3(obj)).toEqual(["field1", "val1", "field2", "val2"])
	})

	// Array handling
	test("simple array passes through", () => {
		expect(normalizeResp3([1, 2, 3])).toEqual([1, 2, 3])
	})

	test("empty array passes through", () => {
		expect(normalizeResp3([])).toEqual([])
	})

	test("array with objects flattens each", () => {
		expect(normalizeResp3([{ a: 1 }])).toEqual([["a", 1]])
	})

	test("array with booleans converts each", () => {
		expect(normalizeResp3([true, false])).toEqual([1, 0])
	})

	test("array with null elements", () => {
		expect(normalizeResp3([null, "a", null])).toEqual([null, "a", null])
	})

	test("deeply nested arrays", () => {
		expect(normalizeResp3([[["a"]]])).toEqual([[["a"]]])
	})

	// Redis command simulations
	test("HGETALL simulation (RESP3 Map → flat array)", () => {
		const resp3Map = { field1: "val1", field2: "val2" }
		expect(normalizeResp3(resp3Map)).toEqual(["field1", "val1", "field2", "val2"])
	})

	test("XRANGE simulation (array of [id, Map])", () => {
		const resp3 = [["stream-id-1", { field: "value" }]]
		expect(normalizeResp3(resp3)).toEqual([["stream-id-1", ["field", "value"]]])
	})

	test("CONFIG GET simulation (RESP3 Map)", () => {
		const resp3Map = { maxmemory: "0", maxclients: "10000" }
		expect(normalizeResp3(resp3Map)).toEqual(["maxmemory", "0", "maxclients", "10000"])
	})

	// Mixed nested structures
	test("mixed nested: object with array containing boolean and nested object", () => {
		expect(normalizeResp3({ k: [true, { x: "y" }] })).toEqual(["k", [1, ["x", "y"]]])
	})

	test("EXEC result simulation (array of mixed types)", () => {
		const execResult = ["OK", 42, null, { f: "v" }, [1, 2]]
		expect(normalizeResp3(execResult)).toEqual(["OK", 42, null, ["f", "v"], [1, 2]])
	})

	// Edge cases
	test("bigint falls back to string", () => {
		expect(normalizeResp3(BigInt(999))).toBe("999")
	})

	test("object with boolean values", () => {
		expect(normalizeResp3({ exists: true, deleted: false })).toEqual(["exists", 1, "deleted", 0])
	})

	// JavaScript Map → flat alternating array (safety net for RESP3)
	test("Map becomes flat alternating array", () => {
		const map = new Map<string, unknown>([
			["a", 1],
			["b", 2],
		])
		expect(normalizeResp3(map)).toEqual(["a", 1, "b", 2])
	})

	test("Map with nested values normalizes recursively", () => {
		const map = new Map<string, unknown>([["key", { nested: true }]])
		expect(normalizeResp3(map)).toEqual(["key", ["nested", 1]])
	})

	test("empty Map becomes empty array", () => {
		expect(normalizeResp3(new Map())).toEqual([])
	})

	// JavaScript Set → array (safety net for RESP3)
	test("Set becomes array", () => {
		const set = new Set([1, 2, 3])
		expect(normalizeResp3(set)).toEqual([1, 2, 3])
	})

	test("Set with mixed types normalizes each element", () => {
		const set = new Set([true, "hello", null])
		const result = normalizeResp3(set) as unknown[]
		expect(result).toContain(1) // true → 1
		expect(result).toContain("hello")
		expect(result).toContain(null)
	})

	test("empty Set becomes empty array", () => {
		expect(normalizeResp3(new Set())).toEqual([])
	})

	// Buffer/Uint8Array → UTF-8 string
	test("Buffer becomes UTF-8 string", () => {
		const buf = Buffer.from("hello", "utf-8")
		expect(normalizeResp3(buf)).toBe("hello")
	})

	test("Uint8Array becomes UTF-8 string", () => {
		const arr = new Uint8Array([104, 105]) // "hi"
		expect(normalizeResp3(arr)).toBe("hi")
	})

	test("empty Buffer becomes empty string", () => {
		expect(normalizeResp3(Buffer.alloc(0))).toBe("")
	})

	test("Buffer with unicode becomes UTF-8 string", () => {
		const buf = Buffer.from("café 🎉", "utf-8")
		expect(normalizeResp3(buf)).toBe("café 🎉")
	})

	// Map keys are coerced to strings
	test("Map with numeric keys coerces to strings", () => {
		const map = new Map<unknown, unknown>([
			[1, "one"],
			[2, "two"],
		])
		expect(normalizeResp3(map)).toEqual(["1", "one", "2", "two"])
	})

	// Other typed arrays — defense in depth (Bun.redis only emits Uint8Array
	// in practice, but the proxy must not silently corrupt other binary views)
	test("Int8Array becomes UTF-8 string", () => {
		const arr = new Int8Array([104, 105]) // "hi"
		expect(normalizeResp3(arr)).toBe("hi")
	})

	test("Uint8ClampedArray becomes UTF-8 string", () => {
		const arr = new Uint8ClampedArray([72, 101, 108, 108, 111]) // "Hello"
		expect(normalizeResp3(arr)).toBe("Hello")
	})

	test("ArrayBuffer becomes UTF-8 string", () => {
		const buf = new TextEncoder().encode("hi").buffer as ArrayBuffer
		expect(normalizeResp3(buf)).toBe("hi")
	})

	test("Uint8Array sliced view preserves byte range", () => {
		// Subarray creates a view with non-zero byteOffset over the same buffer.
		// Naive Buffer.from(view) without offset/length would read the whole buffer.
		const full = new Uint8Array([97, 98, 99, 100, 101]) // "abcde"
		const view = full.subarray(1, 4) // "bcd"
		expect(normalizeResp3(view)).toBe("bcd")
	})
})
