import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"

import * as pluginModule from "../index.mjs"
import {
  PROVIDER_ID,
  REFRESH_ACTION_ID,
  buildUsageResult,
  parseAgyUsageJson,
  readCache,
  resolveAgyBin,
  writeCache,
} from "../lib.mjs"

const SAMPLE_AGY_JSON = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response:
    "Gemini Models\tWeekly Limit Remaining\t90%\t2026-12-22T06:43:38Z\nGemini Models\tFive Hour Limit Remaining\t98%\t2026-12-18T09:50:21Z\n",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.8970187902450562,
              reset_time: "2026-12-22T06:43:38Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.9784578084945679,
              reset_time: "2026-12-18T09:50:21Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
            },
          ],
        },
      ],
    },
  },
})

test("parseAgyUsageJson parses real agy usage --json output", () => {
  const result = parseAgyUsageJson(SAMPLE_AGY_JSON)
  assert.equal(result.windows.length, 4)

  assert.deepEqual(result.windows[0], {
    name: "Gemini · Weekly",
    used: 10.3,
    resetsAt: "2026-12-22T06:43:38Z",
    span: 7 * 24 * 3600,
  })
  assert.deepEqual(result.windows[1], {
    name: "Gemini · 5h",
    used: 2.2,
    resetsAt: "2026-12-18T09:50:21Z",
    span: 5 * 3600,
  })
  assert.deepEqual(result.windows[2], {
    name: "Claude & GPT · Weekly",
    used: 0,
    span: 7 * 24 * 3600,
  })
  assert.deepEqual(result.windows[3], {
    name: "Claude & GPT · 5h",
    used: 0,
    span: 5 * 3600,
  })
  assert.ok(result.fetchedAt)
})

test("parseAgyUsageJson tolerates noisy log lines before JSON", () => {
  const noisy = `I1218 14:11:28 server.go:1] Starting...\n${SAMPLE_AGY_JSON}\n`
  const result = parseAgyUsageJson(noisy)
  assert.equal(result.windows.length, 4)
})

test("parseAgyUsageJson throws on non-SUCCESS status", () => {
  assert.throws(
    () => parseAgyUsageJson(JSON.stringify({ status: "ERROR", error: "not signed in" })),
    /not signed in/
  )
})

test("resolveAgyBin respects AGY_BIN, PATH, and fallback directories", () => {
  assert.equal(
    resolveAgyBin({ env: { AGY_BIN: "/custom/bin/agy" }, existsSync: () => false }),
    "/custom/bin/agy"
  )

  assert.equal(
    resolveAgyBin({
      env: { PATH: "/usr/bin:/bin" },
      platform: "darwin",
      homedir: "/Users/alice",
      existsSync: (p) => p === "/Users/alice/.local/bin/agy",
    }),
    "/Users/alice/.local/bin/agy"
  )
})

test("readCache and writeCache round-trip cleanly", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agy-usage-test-"))
  try {
    const cacheFile = path.join(tmpDir, "cache.json")
    assert.equal(readCache(cacheFile), null)

    const snapshot = parseAgyUsageJson(SAMPLE_AGY_JSON)
    writeCache(snapshot, cacheFile)

    const loaded = readCache(cacheFile)
    assert.deepEqual(loaded, snapshot)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test("buildUsageResult returns placeholder when no snapshot exists", () => {
  const empty = buildUsageResult(null)
  assert.equal(empty.windows.length, 1)
  assert.equal(empty.windows[0].used, 0)
  assert.equal(empty.windows[0].aside, true)
  assert.equal(empty.actions.length, 1)
  assert.equal(empty.actions[0].id, REFRESH_ACTION_ID)
})

test("index.mjs exports only one unique plugin function for Magpie host", () => {
  const uniqueFns = new Set(
    Object.values(pluginModule).filter((v) => typeof v === "function")
  )
  assert.equal(uniqueFns.size, 1)
  assert.equal(pluginModule.default, pluginModule.AgyUsagePlugin)
})

test("plugin exposes zero models, no loader, never polls in usage(), and refreshes only on action()", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agy-plugin-test-"))
  const counterFile = path.join(tmpDir, "invocations.txt")
  const fakeAgy = path.join(tmpDir, "fake-agy")

  // Fake agy CLI that logs every invocation and prints sample JSON
  fs.writeFileSync(
    fakeAgy,
    `#!/bin/sh\necho "called:$*" >> "${counterFile}"\nprintf '%s\\n' '${SAMPLE_AGY_JSON.replace(/'/g, "'\\''")}'\n`,
    { mode: 0o755 }
  )

  const prevAgyBin = process.env.AGY_BIN
  const prevXdgCache = process.env.XDG_CACHE_HOME
  process.env.AGY_BIN = fakeAgy
  process.env.XDG_CACHE_HOME = path.join(tmpDir, "cache")

  try {
    const hooks = await pluginModule.AgyUsagePlugin({})

    // 1. Zero models in config
    const cfg = {}
    await hooks.config(cfg)
    assert.deepEqual(cfg.provider[PROVIDER_ID].models, {})

    // 2. Zero reverse-proxy loader
    assert.equal(hooks.auth.provider, PROVIDER_ID)
    assert.equal(hooks.auth.loader, undefined)

    // 3. Repeated usage() calls (simulating Magpie's background timer) NEVER run agy
    const u1 = await hooks.auth.usage()
    const u2 = await hooks.auth.usage()
    assert.equal(fs.existsSync(counterFile), false)
    assert.equal(u1.windows[0].aside, true)
    assert.equal(u2.actions[0].id, REFRESH_ACTION_ID)

    // 4. Unknown action rejects
    await assert.rejects(() => hooks.auth.action(null, null, { id: "other" }), /Unknown action/)
    assert.equal(fs.existsSync(counterFile), false)

    // 5. Manual click on "refresh" action runs `agy usage --json` ONCE
    const actionRes = await hooks.auth.action(null, null, { id: REFRESH_ACTION_ID })
    assert.match(actionRes.message, /4 windows/)
    assert.equal(fs.readFileSync(counterFile, "utf8").trim(), "called:usage --json")

    // 6. Subsequent usage() calls read cache and still NEVER run agy again
    const u3 = await hooks.auth.usage()
    const u4 = await hooks.auth.usage()
    assert.equal(u3.windows.length, 5) // 4 quota windows + 1 "Last refresh" aside row
    assert.equal(u3.windows[0].name, "Gemini · Weekly")
    assert.equal(u3.windows[0].used, 10.3)
    assert.equal(u4.windows[4].aside, true)
    assert.equal(fs.readFileSync(counterFile, "utf8").trim(), "called:usage --json")
  } finally {
    if (prevAgyBin === undefined) delete process.env.AGY_BIN
    else process.env.AGY_BIN = prevAgyBin
    if (prevXdgCache === undefined) delete process.env.XDG_CACHE_HOME
    else process.env.XDG_CACHE_HOME = prevXdgCache
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
