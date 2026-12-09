import { describe, expect, test } from "bun:test"
import { checkBlockedCommand, parseCommandArray } from "../../src/commands"

describe("checkBlockedCommand", () => {
	// Subscriber mode commands
	test("SUBSCRIBE is blocked", () => {
		expect(checkBlockedCommand("SUBSCRIBE")).not.toBe(null)
	})

	test("PSUBSCRIBE is blocked", () => {
		expect(checkBlockedCommand("PSUBSCRIBE")).not.toBe(null)
	})

	test("SSUBSCRIBE is blocked", () => {
		expect(checkBlockedCommand("SSUBSCRIBE")).not.toBe(null)
	})

	test("UNSUBSCRIBE is blocked", () => {
		expect(checkBlockedCommand("UNSUBSCRIBE")).not.toBe(null)
	})

	test("PUNSUBSCRIBE is blocked", () => {
		expect(checkBlockedCommand("PUNSUBSCRIBE")).not.toBe(null)
	})

	test("SUNSUBSCRIBE is blocked", () => {
		expect(checkBlockedCommand("SUNSUBSCRIBE")).not.toBe(null)
	})

	// Monitor mode
	test("MONITOR is blocked", () => {
		expect(checkBlockedCommand("MONITOR")).not.toBe(null)
	})

	// Transaction commands
	test("MULTI is blocked with helpful message", () => {
		const msg = checkBlockedCommand("MULTI")
		expect(msg).toContain("/multi-exec")
	})

	test("EXEC is blocked with helpful message", () => {
		const msg = checkBlockedCommand("EXEC")
		expect(msg).toContain("/multi-exec")
	})

	test("DISCARD is blocked", () => {
		expect(checkBlockedCommand("DISCARD")).not.toBe(null)
	})

	test("WATCH is blocked", () => {
		expect(checkBlockedCommand("WATCH")).not.toBe(null)
	})

	test("UNWATCH is blocked", () => {
		expect(checkBlockedCommand("UNWATCH")).not.toBe(null)
	})

	// Database switching
	test("SELECT is blocked", () => {
		expect(checkBlockedCommand("SELECT")).not.toBe(null)
	})

	// Connection termination
	test("QUIT is blocked", () => {
		expect(checkBlockedCommand("QUIT")).not.toBe(null)
	})

	test("RESET is blocked", () => {
		expect(checkBlockedCommand("RESET")).not.toBe(null)
	})

	for (const command of ["AUTH", "HELLO", "READONLY", "READWRITE", "ASKING"]) {
		test(`${command} shared-connection state is blocked`, () => {
			expect(checkBlockedCommand(command)).not.toBe(null)
		})
	}

	// Case insensitivity
	test("case insensitive: subscribe", () => {
		expect(checkBlockedCommand("subscribe")).not.toBe(null)
	})

	test("case insensitive: Multi", () => {
		expect(checkBlockedCommand("Multi")).not.toBe(null)
	})

	test("case insensitive: select", () => {
		expect(checkBlockedCommand("select")).not.toBe(null)
	})

	// Blocking commands — would hold the shared connection
	test("BLPOP is blocked", () => {
		const msg = checkBlockedCommand("BLPOP")
		expect(msg).not.toBe(null)
		expect(msg).toContain("blocking")
	})

	test("BRPOP is blocked", () => {
		expect(checkBlockedCommand("BRPOP")).not.toBe(null)
	})

	test("BRPOPLPUSH is blocked", () => {
		expect(checkBlockedCommand("BRPOPLPUSH")).not.toBe(null)
	})

	test("BLMOVE is blocked", () => {
		expect(checkBlockedCommand("BLMOVE")).not.toBe(null)
	})

	test("BLMOVEM is blocked (Redis 8.10 blocking multi-move)", () => {
		expect(checkBlockedCommand("BLMOVEM", ["src", "dst", "LEFT", "RIGHT", "0"])).toContain(
			"blocking commands",
		)
		expect(checkBlockedCommand("LMOVEM", ["src", "dst", "LEFT", "RIGHT", "1"])).toBe(null)
	})

	test("BLMPOP is blocked", () => {
		expect(checkBlockedCommand("BLMPOP")).not.toBe(null)
	})

	test("BZPOPMIN is blocked", () => {
		expect(checkBlockedCommand("BZPOPMIN")).not.toBe(null)
	})

	test("BZPOPMAX is blocked", () => {
		expect(checkBlockedCommand("BZPOPMAX")).not.toBe(null)
	})

	test("BZMPOP is blocked", () => {
		expect(checkBlockedCommand("BZMPOP")).not.toBe(null)
	})

	test("BZMOVE is blocked even when dangerous commands are enabled", () => {
		expect(checkBlockedCommand("bzmove", [], { allowDangerous: true })).toContain("blocking")
		for (const command of ["ZMOVE", "ZMOVEMEMBER"]) {
			expect(checkBlockedCommand(command)).toBeNull()
		}
	})

	test("WAIT is blocked", () => {
		expect(checkBlockedCommand("WAIT")).not.toBe(null)
	})

	test("WAITAOF is blocked", () => {
		expect(checkBlockedCommand("WAITAOF")).not.toBe(null)
	})

	test("XREAD BLOCK is blocked", () => {
		expect(checkBlockedCommand("XREAD", ["BLOCK", "0", "STREAMS", "s", "$"])).not.toBe(null)
	})

	test("XREADGROUP BLOCK is blocked", () => {
		expect(
			checkBlockedCommand("XREADGROUP", ["GROUP", "g", "c", "BLOCK", "0", "STREAMS", "s", ">"]),
		).not.toBe(null)
	})

	// BLOCK detection parses the options range positionally, mirroring Redis' own
	// parser: XREAD options run from index 0 up to the first STREAMS keyword; for
	// XREADGROUP the opaque "GROUP <group> <consumer>" header occupies args[0..3) and
	// options run up to the next STREAMS keyword. A stream, group, or consumer named
	// BLOCK or STREAMS must neither false-positive nor blind the scan (a group named
	// STREAMS sits inside the header, so the first STREAMS token is not the boundary).
	test("XREAD with a stream named BLOCK is allowed", () => {
		expect(checkBlockedCommand("XREAD", ["COUNT", "10", "STREAMS", "BLOCK", "$"])).toBe(null)
	})

	test("XREADGROUP with a consumer named BLOCK is allowed", () => {
		expect(checkBlockedCommand("XREADGROUP", ["GROUP", "g", "BLOCK", "STREAMS", "s", ">"])).toBe(
			null,
		)
	})

	test("XREADGROUP with a group named BLOCK is allowed", () => {
		expect(checkBlockedCommand("XREADGROUP", ["GROUP", "BLOCK", "c", "STREAMS", "s", ">"])).toBe(
			null,
		)
	})

	test("XREAD with a stream key named STREAMS is allowed", () => {
		expect(checkBlockedCommand("XREAD", ["STREAMS", "STREAMS", "0"])).toBe(null)
	})

	test("XREADGROUP with a group named STREAMS and a real BLOCK option is blocked", () => {
		// The GATE-2 repro: a group named STREAMS sits at args[1], so a first-STREAMS
		// scan would yield an empty options slice and the BLOCK 0 would execute.
		expect(
			checkBlockedCommand("XREADGROUP", [
				"GROUP",
				"STREAMS",
				"c",
				"BLOCK",
				"0",
				"STREAMS",
				"k",
				"$",
			]),
		).not.toBe(null)
	})

	test("XREADGROUP with a group named STREAMS and no BLOCK option is allowed", () => {
		expect(checkBlockedCommand("XREADGROUP", ["GROUP", "STREAMS", "c", "STREAMS", "k", "$"])).toBe(
			null,
		)
	})

	test("XREAD BLOCK detection is case-insensitive", () => {
		expect(checkBlockedCommand("XREAD", ["block", "0", "streams", "s", "$"])).not.toBe(null)
	})

	test("XREADGROUP BLOCK detection is case-insensitive", () => {
		expect(
			checkBlockedCommand("XREADGROUP", ["group", "g", "c", "Block", "0", "Streams", "s", ">"]),
		).not.toBe(null)
	})

	test("malformed XREADGROUP without a GROUP header rejects any BLOCK token (fail safe)", () => {
		expect(checkBlockedCommand("XREADGROUP", ["g", "c", "BLOCK", "0"])).not.toBe(null)
	})

	test("XREADGROUP with a stream key named STREAMS is allowed", () => {
		expect(checkBlockedCommand("XREADGROUP", ["GROUP", "g", "c", "STREAMS", "STREAMS", ">"])).toBe(
			null,
		)
	})

	// Server admin commands
	test("SHUTDOWN is blocked", () => {
		const msg = checkBlockedCommand("SHUTDOWN")
		expect(msg).not.toBe(null)
		expect(msg).toContain("admin")
	})

	test("REPLICAOF is blocked", () => {
		expect(checkBlockedCommand("REPLICAOF")).not.toBe(null)
	})

	test("SLAVEOF is blocked", () => {
		expect(checkBlockedCommand("SLAVEOF")).not.toBe(null)
	})

	test("FAILOVER is blocked", () => {
		expect(checkBlockedCommand("FAILOVER")).not.toBe(null)
	})

	test("DEBUG is blocked", () => {
		expect(checkBlockedCommand("DEBUG", "SLEEP")).not.toBe(null)
		expect(checkBlockedCommand("DEBUG", "OBJECT")).not.toBe(null)
	})

	for (const command of [
		"ACL",
		"MODULE",
		"MIGRATE",
		"SAVE",
		"BGSAVE",
		"BGREWRITEAOF",
		"REPLCONF",
		"SYNC",
		"PSYNC",
	]) {
		test(`${command} server administration is blocked`, () => {
			expect(checkBlockedCommand(command)).not.toBe(null)
		})
	}

	// CLIENT subcommands — read-only allowed, dangerous blocked
	test("CLIENT KILL is blocked", () => {
		expect(checkBlockedCommand("CLIENT", "KILL")).not.toBe(null)
	})

	test("CLIENT PAUSE is blocked", () => {
		expect(checkBlockedCommand("CLIENT", "PAUSE")).not.toBe(null)
	})

	test("CLIENT UNPAUSE is blocked", () => {
		expect(checkBlockedCommand("CLIENT", "UNPAUSE")).not.toBe(null)
	})

	test("CLIENT REPLY is blocked", () => {
		expect(checkBlockedCommand("CLIENT", "REPLY")).not.toBe(null)
	})

	test("CLIENT NO-EVICT is blocked", () => {
		expect(checkBlockedCommand("CLIENT", "NO-EVICT")).not.toBe(null)
	})

	test("CLIENT SETNAME is blocked", () => {
		expect(checkBlockedCommand("CLIENT", "SETNAME")).not.toBe(null)
	})

	test("CLIENT SETINFO is blocked (per-connection state on shared connection)", () => {
		expect(checkBlockedCommand("CLIENT", "SETINFO")).not.toBe(null)
	})

	test("CLIENT NO-TOUCH is blocked (per-connection state on shared connection)", () => {
		expect(checkBlockedCommand("CLIENT", "NO-TOUCH")).not.toBe(null)
	})

	test("CLIENT subcommand check is case insensitive", () => {
		expect(checkBlockedCommand("CLIENT", "kill")).not.toBe(null)
		expect(checkBlockedCommand("client", "Kill")).not.toBe(null)
	})

	// Allowed CLIENT subcommands (read-only)
	test("CLIENT INFO is allowed", () => {
		expect(checkBlockedCommand("CLIENT", "INFO")).toBe(null)
	})

	test("CLIENT GETNAME is allowed", () => {
		expect(checkBlockedCommand("CLIENT", "GETNAME")).toBe(null)
	})

	test("CLIENT ID is allowed", () => {
		expect(checkBlockedCommand("CLIENT", "ID")).toBe(null)
	})

	test("CLIENT LIST is allowed", () => {
		expect(checkBlockedCommand("CLIENT", "LIST")).toBe(null)
	})

	test("CLIENT TRACKINGINFO is allowed but unknown subcommands fail closed", () => {
		expect(checkBlockedCommand("CLIENT", "TRACKINGINFO")).toBe(null)
		expect(checkBlockedCommand("CLIENT", "FUTURE-MUTATOR")).not.toBe(null)
	})

	test("CLIENT without subcommand is allowed", () => {
		expect(checkBlockedCommand("CLIENT")).toBe(null)
	})

	// CLUSTER subcommands — read-only allowed, topology mutators blocked
	test("CLUSTER FAILOVER is blocked", () => {
		const msg = checkBlockedCommand("CLUSTER", "FAILOVER")
		expect(msg).not.toBe(null)
		expect(msg).toContain("CLUSTER FAILOVER")
	})

	test("CLUSTER RESET is blocked", () => {
		expect(checkBlockedCommand("CLUSTER", "RESET")).not.toBe(null)
	})

	test("CLUSTER MEET is blocked", () => {
		expect(checkBlockedCommand("CLUSTER", "MEET")).not.toBe(null)
	})

	test("CLUSTER FORGET is blocked", () => {
		expect(checkBlockedCommand("CLUSTER", "FORGET")).not.toBe(null)
	})

	test("CLUSTER REPLICATE is blocked", () => {
		expect(checkBlockedCommand("CLUSTER", "REPLICATE")).not.toBe(null)
	})

	test("CLUSTER ADDSLOTS is blocked", () => {
		expect(checkBlockedCommand("CLUSTER", "ADDSLOTS")).not.toBe(null)
	})

	test("CLUSTER DELSLOTS is blocked", () => {
		expect(checkBlockedCommand("CLUSTER", "DELSLOTS")).not.toBe(null)
	})

	test("CLUSTER SETSLOT is blocked", () => {
		expect(checkBlockedCommand("CLUSTER", "SETSLOT")).not.toBe(null)
	})

	test("CLUSTER FAILOVER subcommand check is case insensitive", () => {
		expect(checkBlockedCommand("cluster", "failover")).not.toBe(null)
		expect(checkBlockedCommand("Cluster", "Failover")).not.toBe(null)
	})

	// Allowed CLUSTER subcommands (read-only)
	test("CLUSTER INFO is allowed", () => {
		expect(checkBlockedCommand("CLUSTER", "INFO")).toBe(null)
	})

	test("CLUSTER NODES is allowed", () => {
		expect(checkBlockedCommand("CLUSTER", "NODES")).toBe(null)
	})

	test("CLUSTER MYID is allowed", () => {
		expect(checkBlockedCommand("CLUSTER", "MYID")).toBe(null)
	})

	test("CLUSTER SHARDS is allowed", () => {
		expect(checkBlockedCommand("CLUSTER", "SHARDS")).toBe(null)
	})

	test("CLUSTER SLOTS is allowed", () => {
		expect(checkBlockedCommand("CLUSTER", "SLOTS")).toBe(null)
	})

	test("unknown CLUSTER subcommands fail closed", () => {
		expect(checkBlockedCommand("CLUSTER", "FUTURE-MUTATOR")).not.toBe(null)
	})

	test("CLUSTER without subcommand is allowed", () => {
		expect(checkBlockedCommand("CLUSTER")).toBe(null)
	})

	// Allowed commands
	test("GET is allowed", () => {
		expect(checkBlockedCommand("GET")).toBe(null)
	})

	test("SET is allowed", () => {
		expect(checkBlockedCommand("SET")).toBe(null)
	})

	test("HGETALL is allowed", () => {
		expect(checkBlockedCommand("HGETALL")).toBe(null)
	})

	test("PING is allowed", () => {
		expect(checkBlockedCommand("PING")).toBe(null)
	})

	test("DEL is allowed", () => {
		expect(checkBlockedCommand("DEL")).toBe(null)
	})

	test("PUBLISH is allowed", () => {
		expect(checkBlockedCommand("PUBLISH")).toBe(null)
	})

	test("CONFIG GET is allowed while CONFIG mutations are blocked", () => {
		expect(checkBlockedCommand("CONFIG", "GET")).toBe(null)
		expect(checkBlockedCommand("CONFIG", "SET")).not.toBe(null)
		expect(checkBlockedCommand("CONFIG", "RESETSTAT")).not.toBe(null)
	})

	test("mixed server command families allow reads and block writes", () => {
		expect(checkBlockedCommand("FUNCTION", "LIST")).toBe(null)
		expect(checkBlockedCommand("FUNCTION", "LOAD")).not.toBe(null)
		expect(checkBlockedCommand("LATENCY", "LATEST")).toBe(null)
		expect(checkBlockedCommand("LATENCY", "RESET")).not.toBe(null)
		expect(checkBlockedCommand("MEMORY", "USAGE")).toBe(null)
		expect(checkBlockedCommand("MEMORY", "PURGE")).not.toBe(null)
		expect(checkBlockedCommand("SLOWLOG", "GET")).toBe(null)
		expect(checkBlockedCommand("SLOWLOG", "RESET")).not.toBe(null)
	})

	test("Redis 8.x admin families are blocked except HELP", () => {
		for (const sub of ["START", "SEAL", "ABORT", "CLEANUP", "LIST", "STATUS"]) {
			expect(checkBlockedCommand("BACKUP", sub)).not.toBe(null)
		}
		for (const sub of ["START", "STOP", "RESET", "GET"]) {
			expect(checkBlockedCommand("HOTKEYS", sub)).not.toBe(null)
		}
		expect(checkBlockedCommand("BACKUP", "HELP")).toBe(null)
		expect(checkBlockedCommand("HOTKEYS", "HELP")).toBe(null)
		expect(checkBlockedCommand("TRIMSLOTS", ["RANGES", "1", "0", "100"])).toContain("admin")
	})

	test("HIMPORT is blocked (per-connection fieldsets would leak across users)", () => {
		for (const sub of ["PREPARE", "SET", "DISCARD", "DISCARDALL"]) {
			expect(checkBlockedCommand("HIMPORT", sub)).toContain("shared Redis connection")
		}
	})

	test("SCRIPT keeps EVALSHA helpers and blocks global/debug operations", () => {
		expect(checkBlockedCommand("SCRIPT", "EXISTS")).toBe(null)
		expect(checkBlockedCommand("SCRIPT", "LOAD")).toBe(null)
		expect(checkBlockedCommand("SCRIPT", "DEBUG")).not.toBe(null)
		expect(checkBlockedCommand("SCRIPT", "FLUSH")).not.toBe(null)
		expect(checkBlockedCommand("SCRIPT", "KILL")).not.toBe(null)
	})

	test("LPOP (non-blocking) is allowed", () => {
		expect(checkBlockedCommand("LPOP")).toBe(null)
	})

	test("RPOP (non-blocking) is allowed", () => {
		expect(checkBlockedCommand("RPOP")).toBe(null)
	})

	test("ZPOPMIN (non-blocking) is allowed", () => {
		expect(checkBlockedCommand("ZPOPMIN")).toBe(null)
	})

	test("non-blocking XREAD is allowed", () => {
		expect(checkBlockedCommand("XREAD", ["STREAMS", "s", "$"])).toBe(null)
	})

	// SUBSCRIBE hint
	test("SUBSCRIBE hint mentions /subscribe/:channel", () => {
		const msg = checkBlockedCommand("SUBSCRIBE")
		expect(msg).toContain("/subscribe/")
	})
})

describe("parseCommandArray", () => {
	test("returns the command and string args", () => {
		expect(parseCommandArray(["SET", "k", "v"])).toEqual({ command: "SET", args: ["k", "v"] })
	})

	test("coerces a numeric argument to a string (e.g. EXPIRE key 100)", () => {
		expect(parseCommandArray(["EXPIRE", "k", 100])).toEqual({
			command: "EXPIRE",
			args: ["k", "100"],
		})
	})

	test("rejects an object argument instead of coercing to [object Object]", () => {
		expect(() => parseCommandArray(["SET", "k", { a: 1 }])).toThrow()
	})

	test("rejects an array argument", () => {
		expect(() => parseCommandArray(["SET", "k", ["a", "b"]])).toThrow()
	})

	test("rejects a null argument instead of coercing to the string null", () => {
		expect(() => parseCommandArray(["SET", "k", null])).toThrow()
	})

	test("coerces a boolean argument to the string true/false (SDK serializer passes booleans raw)", () => {
		expect(parseCommandArray(["SET", "k", true]).args).toEqual(["k", "true"])
		expect(parseCommandArray(["SET", "k", false]).args).toEqual(["k", "false"])
	})

	test("coerces mixed string/boolean/number arguments", () => {
		expect(parseCommandArray(["SET", "k", true, "EX", 100]).args).toEqual([
			"k",
			"true",
			"EX",
			"100",
		])
	})

	test("rejects an empty command array", () => {
		expect(() => parseCommandArray([])).toThrow()
	})

	test("rejects a non-string command name", () => {
		expect(() => parseCommandArray([123, "k"])).toThrow()
	})
})

describe("checkBlockedCommand — dangerous + configurable", () => {
	test("KEYS is blocked by default with a hint about the env var", () => {
		const msg = checkBlockedCommand("KEYS", ["*"])
		expect(msg).not.toBe(null)
		expect(msg).toContain("UPREDIS_ALLOW_DANGEROUS_COMMANDS")
	})

	test("FLUSHALL is blocked by default", () => {
		expect(checkBlockedCommand("FLUSHALL")).not.toBe(null)
	})

	test("FLUSHDB is blocked by default", () => {
		expect(checkBlockedCommand("FLUSHDB")).not.toBe(null)
	})

	test("SWAPDB is blocked by default", () => {
		expect(checkBlockedCommand("SWAPDB", ["0", "1"])).not.toBe(null)
	})

	test("dangerous command check is case-insensitive", () => {
		expect(checkBlockedCommand("keys", ["*"])).not.toBe(null)
	})

	test("KEYS is allowed when allowDangerous is set", () => {
		expect(checkBlockedCommand("KEYS", ["*"], { allowDangerous: true })).toBe(null)
	})

	test("FLUSHALL is allowed when allowDangerous is set", () => {
		expect(checkBlockedCommand("FLUSHALL", [], { allowDangerous: true })).toBe(null)
	})

	test("extraBlocked blocks an otherwise-allowed command", () => {
		expect(checkBlockedCommand("GET", ["k"], { extraBlocked: new Set(["GET"]) })).not.toBe(null)
	})

	test("extraBlocked matches case-insensitively against the uppercased command", () => {
		expect(checkBlockedCommand("get", ["k"], { extraBlocked: new Set(["GET"]) })).not.toBe(null)
	})

	test("a normal command is still allowed with default options", () => {
		expect(checkBlockedCommand("GET", ["k"])).toBe(null)
	})
})

for (const args of [
	["GROUP", "g", "c", "GROUP", "STREAMS", "c", "BLOCK", "0", "STREAMS", "s", ">"],
	["COUNT", "1", "GROUP", "STREAMS", "c", "BLOCK", "0", "STREAMS", "s", ">"],
]) {
	test("reordered/repeated GROUP header cannot hide BLOCK", () => {
		expect(checkBlockedCommand("XREADGROUP", args)).toContain("BLOCK is not allowed")
	})
}

// Redis 8.4–8.10 introduced new blocking/server-wide commands.
describe("new Redis command safety", () => {
	test("HIMPORT cannot share session-local fieldsets between callers", () => {
		expect(checkBlockedCommand("HIMPORT", ["PREPARE", "fields", "name"])).toContain(
			"shared Redis connection",
		)
	})
	test("BLMOVEM cannot block the shared connection", () => {
		expect(checkBlockedCommand("blmovem", ["src", "dst", "LEFT", "RIGHT", "0"])).toContain(
			"blocking",
		)
	})
	for (const command of ["BACKUP", "TRIMSLOTS"]) {
		test(`${command} server-wide operations are blocked`, () => {
			expect(checkBlockedCommand(command, "START")).toContain("admin")
		})
	}
	test("HOTKEYS allows introspection and rejects tracking mutations and unknown operations", () => {
		for (const sub of ["HELP"]) expect(checkBlockedCommand("HOTKEYS", sub)).toBeNull()
		for (const sub of ["GET", "START", "STOP", "RESET", "FUTURE"])
			expect(checkBlockedCommand("HOTKEYS", sub)).toContain("admin")
	})
	test("BLESS allows eviction-protection inspection and rejects changes", () => {
		for (const sub of ["get", "scan"]) expect(checkBlockedCommand("BLESS", sub)).toBeNull()
		for (const sub of ["set", "clear", "future"]) {
			expect(checkBlockedCommand("bless", sub, { allowDangerous: true })).toContain("admin")
		}
	})
	test("SFLUSH slot deletion is blocked even when dangerous commands are enabled", () => {
		expect(checkBlockedCommand("sflush", [], { allowDangerous: true })).toContain("admin")
	})
	test("Valkey COMMANDLOG allows inspection and rejects administrative changes", () => {
		for (const sub of ["get", "len", "help"])
			expect(checkBlockedCommand("COMMANDLOG", sub)).toBeNull()
		for (const sub of ["reset", "future"])
			expect(checkBlockedCommand("commandlog", sub)).toContain("admin")
	})
})
