import { expect, test } from "bun:test"
import { Hono } from "hono"
import { errorHandler } from "../../src/middleware/error-handler"

test("anything thrown by a handler becomes a generic 500 envelope", async () => {
	const app = new Hono()
	app.onError(errorHandler)
	app.get("/:thrown", (c) => {
		throw c.req.param("thrown") === "error" ? new Error("private detail") : "private detail"
	})
	for (const path of ["/error", "/string"]) {
		const res = await app.request(path)
		expect(res.status).toBe(500)
		expect(await res.json()).toEqual({ error: "Internal Server Error" })
	}
})
