import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const PROVIDER_ID = "agy-usage"
export const PROVIDER_NAME = "Antigravity Usage"
export const REFRESH_ACTION_ID = "refresh"

export function loadProviderIcon() {
  try {
    const svg = fs.readFileSync(new URL("./icon.svg", import.meta.url))
    return `data:image/svg+xml;base64,${svg.toString("base64")}`
  } catch {
    return ""
  }
}

const DEFAULT_TIMEOUT_MS = 25_000
const MAX_BUFFER_BYTES = 2 * 1024 * 1024

export const CARD_ACTIONS = [
  {
    id: REFRESH_ACTION_ID,
    label: "Refresh usage",
    labels: {
      zh: "刷新用量",
      "zh-TW": "重新整理用量",
      ja: "使用量を更新",
    },
  },
]

/**
 * Resolve the path to the local `agy` binary.
 * Checks AGY_BIN env var, PATH entries, and common macOS/Linux/Windows locations
 * (important when Magpie GUI launches with a minimal PATH).
 */
export function resolveAgyBin({
  env = process.env,
  platform = process.platform,
  homedir = os.homedir(),
  existsSync = fs.existsSync,
} = {}) {
  const explicit = typeof env.AGY_BIN === "string" ? env.AGY_BIN.trim() : ""
  if (explicit) return explicit

  const exeName = platform === "win32" ? "agy.exe" : "agy"
  const pathEnv = typeof env.PATH === "string" ? env.PATH : ""
  const pathSep = platform === "win32" ? ";" : ":"

  for (const dir of pathEnv.split(pathSep)) {
    const trimmed = dir.trim()
    if (!trimmed) continue
    const candidate = path.join(trimmed, exeName)
    if (existsSync(candidate)) return candidate
  }

  const fallbacks =
    platform === "win32"
      ? [
          path.join(homedir, ".local", "bin", exeName),
          path.join(homedir, ".antigravity", "bin", exeName),
        ]
      : [
          path.join(homedir, ".local", "bin", exeName),
          "/opt/homebrew/bin/agy",
          "/usr/local/bin/agy",
          path.join(homedir, ".antigravity", "bin", exeName),
          "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
        ]

  for (const candidate of fallbacks) {
    if (existsSync(candidate)) return candidate
  }

  return exeName
}

export function getCachePath({
  env = process.env,
  homedir = os.homedir(),
} = {}) {
  const base =
    typeof env.XDG_CACHE_HOME === "string" && env.XDG_CACHE_HOME.trim()
      ? env.XDG_CACHE_HOME.trim()
      : path.join(homedir, ".cache")
  return path.join(base, "magpie-agy-usage", "cache.json")
}

export function readCache(cachePath = getCachePath()) {
  try {
    const raw = fs.readFileSync(cachePath, "utf8")
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.windows)) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function writeCache(snapshot, cachePath = getCachePath()) {
  const dir = path.dirname(cachePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${cachePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), "utf8")
  fs.renameSync(tmpPath, cachePath)
}

function shortenGroupName(name) {
  const trimmed = typeof name === "string" ? name.trim() : ""
  if (!trimmed) return "Quota"
  if (/^gemini\s+models$/i.test(trimmed)) return "Gemini"
  if (/^claude\s+and\s+gpt\s+models$/i.test(trimmed)) return "Claude & GPT"
  return trimmed
}

function formatWindowLabel(bucket) {
  const win = typeof bucket?.window === "string" ? bucket.window.trim().toLowerCase() : ""
  if (win === "5h") return "5h"
  if (win === "weekly") return "Weekly"
  if (win === "daily") return "Daily"
  if (win === "monthly") return "Monthly"
  if (win) return bucket.window.trim()
  const name = typeof bucket?.name === "string" ? bucket.name.trim() : ""
  return name || "Limit"
}

function spanSecondsForWindow(bucket) {
  const win = typeof bucket?.window === "string" ? bucket.window.trim().toLowerCase() : ""
  if (win === "5h") return 5 * 3600
  if (win === "daily") return 24 * 3600
  if (win === "weekly") return 7 * 24 * 3600
  if (win === "monthly") return 30 * 24 * 3600
  return 0
}

/**
 * Extract the JSON object from `agy usage --json` stdout, tolerating
 * any stray log lines printed before/after the JSON payload.
 */
function extractJsonObject(raw) {
  const text = String(raw ?? "").trim()
  if (!text) throw new Error("agy usage returned empty output")

  try {
    return JSON.parse(text)
  } catch {
    // Fall back to scanning lines from the end (agy emits a single JSON line)
    const lines = text.split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim()
      if (!line.startsWith("{") || !line.endsWith("}")) continue
      try {
        return JSON.parse(line)
      } catch {
        // continue
      }
    }
    throw new Error("Failed to parse JSON from agy usage output")
  }
}

/**
 * Parse `agy usage --json` output into Magpie usage windows.
 */
export function parseAgyUsageJson(rawStdout) {
  const payload = extractJsonObject(rawStdout)

  if (payload.status && payload.status !== "SUCCESS") {
    const detail = payload.error || payload.response || `status=${payload.status}`
    throw new Error(`agy usage failed: ${String(detail).slice(0, 200)}`)
  }

  const groups = payload?.command?.data?.groups
  if (!Array.isArray(groups) || groups.length === 0) {
    throw new Error("agy usage returned no quota groups")
  }

  const windows = []
  for (const group of groups) {
    const groupLabel = shortenGroupName(group?.name)
    const buckets = Array.isArray(group?.buckets) ? group.buckets : []
    for (const bucket of buckets) {
      const frac = Number(bucket?.remaining_fraction)
      if (!Number.isFinite(frac)) continue

      const clampedRemaining = Math.max(0, Math.min(1, frac))
      const used = Math.round((1 - clampedRemaining) * 1000) / 10
      const span = spanSecondsForWindow(bucket)
      const resetTime =
        typeof bucket?.reset_time === "string" && bucket.reset_time.trim()
          ? bucket.reset_time.trim()
          : ""

      windows.push({
        name: `${groupLabel} · ${formatWindowLabel(bucket)}`,
        used,
        ...(resetTime ? { resetsAt: resetTime } : {}),
        ...(span > 0 ? { span } : {}),
      })
    }
  }

  if (windows.length === 0) {
    throw new Error("agy usage returned no readable quota buckets")
  }

  return {
    windows,
    fetchedAt: new Date().toISOString(),
  }
}

/**
 * Execute `agy usage --json` once. Never runs any inference or proxy command.
 */
export function runAgyUsage({
  agyBin = resolveAgyBin(),
  signal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      agyBin,
      ["usage", "--json"],
      {
        timeout: timeoutMs,
        maxBuffer: MAX_BUFFER_BYTES,
        signal,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) {
          if (err.code === "ENOENT") {
            reject(
              new Error(
                `agy CLI not found at "${agyBin}". Install agy or set AGY_BIN.`
              )
            )
            return
          }
          if (err.name === "AbortError") {
            reject(new Error("agy usage cancelled"))
            return
          }
          const stderrText = String(stderr ?? "").trim()
          const detail = stderrText ? stderrText.split(/\r?\n/).slice(-2).join(" ") : err.message
          reject(new Error(`agy usage failed: ${detail.slice(0, 240)}`))
          return
        }

        try {
          resolve(parseAgyUsageJson(stdout))
        } catch (parseErr) {
          reject(parseErr)
        }
      }
    )
  })
}

function formatLocalTimestamp(isoString) {
  const d = new Date(isoString)
  if (Number.isNaN(d.getTime())) return ""
  const pad = (n) => String(n).padStart(2, "0")
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/**
 * Build the object returned by `auth.usage()`.
 * Pure function over cached snapshot — never triggers any CLI or network call.
 */
export function buildUsageResult(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.windows) || snapshot.windows.length === 0) {
    return {
      plan: "Manual only",
      windows: [
        {
          name: "Status",
          // Must provide a numeric `used` so Magpie does not mark the window as
          // text-only (`text: true`), which triggers an early `norings` return
          // in the menu bar panel and hides `actions` ("Refresh usage" button).
          used: 0,
          aside: true,
          display: "未查询 · 请点击下方「刷新用量」按钮（右上角刷新不触发查询）",
        },
      ],
      actions: CARD_ACTIONS,
    }
  }

  const ts = formatLocalTimestamp(snapshot.fetchedAt)
  const windows = [
    ...snapshot.windows,
    {
      name: "Last refresh",
      aside: true,
      display: ts ? `${ts} (manual)` : "Manual only",
    },
  ]

  return {
    plan: "Manual only",
    windows,
    actions: CARD_ACTIONS,
  }
}
