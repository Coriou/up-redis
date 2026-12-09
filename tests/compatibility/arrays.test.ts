import { expect, test } from "bun:test"
import { createRedis, randomKey } from "./setup"

const redis = createRedis()
const commands = await redis.exec<unknown>(["COMMAND", "INFO", "ARSET"])
// An unsupported command has one null entry. Auth, transport and malformed
// responses must still fail the suite on backends offering Redis arrays.
if (!Array.isArray(commands) || commands.length !== 1) {
	throw new Error("Expected one entry from COMMAND INFO ARSET")
}
const lacksArrays = commands[0] === null

test.skipIf(lacksArrays)("SDK: sparse array values, index pairs and metadata", async () => {
	const key = randomKey("compat:array")
	try {
		expect(await redis.arset(key, 3, "hello", "café")).toBe(2)
		expect(await redis.argetrange(key, 2, 4)).toEqual([null, "hello", "café"])
		expect(await redis.arscan(key, 0, 4)).toEqual([
			["3", "hello"],
			["4", "café"],
		])
		expect(
			await redis.argrep(key, 0, 4, { predicates: [{ exact: "café" }], withValues: true }),
		).toEqual([["4", "café"]])
		expect(await redis.arinfo(key)).toMatchObject({ len: "5", count: 2 })
	} finally {
		await redis.del(key)
	}
})
