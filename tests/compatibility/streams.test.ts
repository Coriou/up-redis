import { expect, test } from "bun:test"
import { createRedis, randomKey, TOKEN, URL } from "./setup"

const redis = createRedis()

test("XREAD and XREADGROUP preserve stream tuples across command, pipeline and transaction routes", async () => {
	const first = randomKey("stream")
	const second = randomKey("stream")
	const keys = [first, second]
	const ids = ["0-0", "0-0"]
	const expected = [
		[first, [["1-0", ["field", "first"]]]],
		[second, [["1-0", ["field", "second"]]]],
	]
	try {
		await redis.xadd(first, "1-0", { field: "first" })
		await redis.xadd(second, "1-0", { field: "second" })
		await redis.exec(["XGROUP", "CREATE", first, "group", "0-0"])
		await redis.exec(["XGROUP", "CREATE", second, "group", "0-0"])

		// Exercise the single-command route directly even when the SDK auto-pipelines.
		const headers = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }
		const single = await fetch(URL, {
			method: "POST",
			headers,
			body: JSON.stringify(["XREAD", "STREAMS", ...keys, ...ids]),
		})
		expect(await single.json()).toEqual({ result: expected })
		const path = await fetch(`${URL}/XREAD/STREAMS/${first}/${second}/0-0/0-0`, { headers })
		expect(await path.json()).toEqual({ result: expected })

		const [read, empty] = await redis.pipeline().xread(keys, ids).xread(keys, ["1-0", "1-0"]).exec()
		expect(read).toEqual(expected)
		expect(empty).toBeNull()
		const tx = redis.multi()
		tx.xreadgroup("group", "consumer", keys, [">", ">"])
		tx.xreadgroup("group", "consumer", keys, [">", ">"])
		expect(await tx.exec()).toEqual([expected, null])
	} finally {
		await redis.del(...keys)
	}
})
