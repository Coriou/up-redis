import type { Context } from "hono"
import { matchedRoutes } from "hono/route"
import { METHOD_NAME_ALL } from "hono/router"

/**
 * Template of the route that handles the request, such as `/publish/:channel/:message`.
 * `routePath(c)` gives the caller's own path, which is always `/*` in a middleware.
 */
export function requestRoute(c: Context): string {
	return matchedRoutes(c).find((route) => route.method !== METHOD_NAME_ALL)?.path ?? "/*"
}
