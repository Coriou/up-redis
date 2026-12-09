import { assessTokenStrength, config } from "./config"
import { log } from "./logger"
import { closeRedis, initRedis } from "./redis"
import { closeAllSubscriptions } from "./routes/pubsub"
import { app } from "./server"
import { setShuttingDown } from "./shutdown"

// Process-level safety nets, registered before startup so they also cover boot.
// An uncaught exception leaves the process in an unknown state — log loudly and exit
// non-zero so the orchestrator restarts us. An unhandled rejection is logged but is
// NOT fatal: e.g. a late next() rejection after the timeout middleware already
// responded shouldn't take the whole server down.
process.on("uncaughtException", (err: Error) => {
	log.error("uncaught exception, exiting", { error: err.message, stack: err.stack })
	process.exit(1)
})
process.on("unhandledRejection", (reason: unknown) => {
	const err = reason instanceof Error ? reason : new Error(String(reason))
	log.error("unhandled promise rejection", { error: err.message, stack: err.stack })
})

async function main(): Promise<void> {
	await initRedis()
	log.info("connected to redis", { url: redisEndpointForLog(config.redisUrl) })

	const tokenWarning = assessTokenStrength(config.token)
	if (tokenWarning) {
		log.warn("weak UPREDIS_TOKEN", {
			reason: tokenWarning,
			hint: "use a long, random secret, e.g. `openssl rand -hex 32`",
		})
	}

	const server = Bun.serve({
		fetch: app.fetch,
		port: config.port,
		hostname: config.host,
		maxRequestBodySize: config.maxBodySize,
		// Bun's default idleTimeout (10s) tears down quiet SSE subscriptions:
		// the keep-alive comment interval (15s, KEEPALIVE_INTERVAL_MS in
		// routes/pubsub.ts) never fires inside the idle window, so every
		// idle-channel subscriber is killed after ~10s and loses subscriber
		// state plus any messages published during the reconnect gap. 255 is
		// Bun's max (seconds): it preserves idle-socket reaping for plain HTTP
		// keep-alive connections while SSE keep-alives reset the timer.
		idleTimeout: 255,
	})

	log.info("server started", {
		host: server.hostname,
		port: server.port,
		metricsEnabled: config.metricsEnabled,
	})

	let shuttingDownInProgress = false

	const shutdown = async (signal: string) => {
		if (shuttingDownInProgress) {
			log.warn("forced exit on second signal", { signal })
			process.exit(1)
		}
		shuttingDownInProgress = true
		setShuttingDown()
		log.info("shutdown signal received", { signal })

		// Force exit if drain takes too long
		const forceTimer = setTimeout(() => {
			log.warn("shutdown timeout exceeded, forcing exit", {
				timeout_ms: config.shutdownTimeout,
			})
			process.exit(1)
		}, config.shutdownTimeout)

		try {
			// Close SSE subscriptions so server.stop() can drain
			await closeAllSubscriptions()
			log.info("subscriptions closed")

			// Wait for in-flight requests to complete
			await server.stop()
			log.info("requests drained")

			await closeRedis()
			log.info("shutdown complete")

			clearTimeout(forceTimer)
			process.exit(0)
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err)
			log.error("shutdown error, forcing exit", { error: msg })
			process.exit(1)
		}
	}

	process.on("SIGTERM", () => shutdown("SIGTERM"))
	process.on("SIGINT", () => shutdown("SIGINT"))
}

/** Retain the backend endpoint without credentials, database path or query options. */
function redisEndpointForLog(url: string): string {
	try {
		const parsed = new URL(url)
		return `${parsed.protocol}//${parsed.host}`
	} catch {
		return "[invalid-url]"
	}
}

main().catch((err) => {
	log.error("failed to start", { error: err.message, stack: err.stack })
	process.exit(1)
})
