import {
  PROVIDER_ID,
  PROVIDER_NAME,
  REFRESH_ACTION_ID,
  buildUsageResult,
  getCachePath,
  loadProviderIcon,
  readCache,
  resolveAgyBin,
  runAgyUsage,
  writeCache,
} from "./lib.mjs"

/**
 * Create the Magpie plugin hooks.
 * Optional `deps` parameter allows dependency injection in tests without
 * exporting extra functions from this module (Magpie's plugin host calls
 * every exported function as a plugin entrypoint).
 */
export async function AgyUsagePlugin(_input, _options) {
  const cachePath = getCachePath()
  let memoryCache = null
  let inFlightRefresh = null

  function loadCachedSnapshot() {
    const disk = readCache(cachePath)
    if (disk) {
      memoryCache = disk
      return disk
    }
    return memoryCache
  }

  return {
    async config(cfg) {
      cfg.provider ??= {}
      cfg.provider[PROVIDER_ID] = {
        name: PROVIDER_NAME,
        // Intentionally zero models: read-only quota viewer, no reverse proxy.
        models: {},
      }
    },

    auth: {
      provider: PROVIDER_ID,
      icon: loadProviderIcon(),
      single: true,
      // Intentionally NO `loader`: this plugin never proxies or serves model requests.

      methods: [
        {
          type: "oauth",
          label: "Bind local agy CLI (usage only, no proxy)",
          labels: {
            zh: "绑定本地 agy CLI（仅查用量，无反代）",
            "zh-TW": "綁定本地 agy CLI（僅查用量，無反代）",
          },
          async authorize() {
            return {
              method: "auto",
              instructions:
                "Bind local agy CLI for manual usage viewing only (no reverse proxy).",
              async callback() {
                return {
                  type: "success",
                  key: "local-agy-usage",
                  metadata: {
                    email: "local (agy usage)",
                  },
                }
              },
            }
          },
        },
      ],

      /**
       * Magpie calls `auth.usage()` on its background schedule and when opening
       * the Usage page. We NEVER execute `agy` or make any network call here —
       * we only return the last manually-refreshed snapshot from local cache.
       */
      async usage() {
        return buildUsageResult(loadCachedSnapshot())
      },

      /**
       * Card action button handler — ONLY runs when the user manually clicks
       * "Refresh usage" ("刷新用量") on the Usage card. Never called by any
       * Magpie background timer or hook.
       */
      async action(_getAuth, _provider, opts = {}) {
        if (opts?.id !== REFRESH_ACTION_ID) {
          throw new Error(`Unknown action: ${String(opts?.id ?? "")}`)
        }

        if (!inFlightRefresh) {
          inFlightRefresh = (async () => {
            const agyBin = resolveAgyBin()
            const snapshot = await runAgyUsage({
              agyBin,
              signal: opts?.signal,
            })
            memoryCache = snapshot
            try {
              writeCache(snapshot, cachePath)
            } catch {
              // Keep in-memory cache even if disk cache directory is read-only
            }
            return snapshot
          })().finally(() => {
            inFlightRefresh = null
          })
        }

        const snapshot = await inFlightRefresh
        const count = snapshot.windows.length
        return {
          message: `Refreshed via agy usage (${count} windows)`,
          messages: {
            zh: `已通过 agy usage 刷新（${count} 项额度）`,
            "zh-TW": `已透過 agy usage 重新整理（${count} 項額度）`,
          },
        }
      },
    },
  }
}

export default AgyUsagePlugin
