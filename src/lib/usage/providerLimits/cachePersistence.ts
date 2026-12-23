import {
  getProviderLimitsCache,
  getStoredProviderLimitsFetchedAt,
  setProviderLimitsCache,
  type ProviderLimitsCacheEntry,
} from "@/lib/db/providerLimits";
import { invalidateCodexQuotaCache } from "@omniroute/open-sse/services/codexQuotaFetcher.ts";
import { mergeProviderLimitsCacheEntry, toProviderLimitsCacheEntry } from "../providerLimitsCache";
import type { ProviderConnectionLike } from "./credentialRefresh";
import { resyncKiroCatalogOnPlanChange } from "./kiroPlanResync";

type JsonRecord = Record<string, unknown>;
type SyncSource = "manual" | "scheduled";

export function cacheReadObservedAt(
  connection: ProviderConnectionLike,
  usage: JsonRecord,
  readStartedAt: string
): string | undefined {
  const timedProvider = ["codex", "codex-app-server"].includes(connection.provider);
  return timedProvider && usage._stale !== true ? readStartedAt : undefined;
}

/** Reads are dated at dispatch, so a later stored date means a newer read already landed. */
function isOlderThanStoredRead(connectionId: string, fetchedAt: string): boolean {
  const stored = Date.parse(getStoredProviderLimitsFetchedAt(connectionId) ?? "");
  return Number.isFinite(stored) && stored > Date.parse(fetchedAt);
}

type PersistedLimits = {
  connection: ProviderConnectionLike;
  usage: JsonRecord;
  cache: ProviderLimitsCacheEntry;
};

/** A later flight already stored a newer read: serve that read instead of this one. */
function serveNewerStoredRead(
  connection: ProviderConnectionLike,
  usage: JsonRecord,
  previous: ProviderLimitsCacheEntry
): PersistedLimits {
  return {
    connection,
    usage: {
      ...usage,
      quotas: previous.quotas,
      fetchedAt: previous.fetchedAt,
      source: previous.source,
      oauthUsageFetchedAt: previous.oauthUsageFetchedAt,
    },
    cache: previous,
  };
}

/** Codex serves the row as stored now, and drops the quota cache once this read is the current one. */
function serveCodexCurrentRead(
  connectionId: string,
  connection: ProviderConnectionLike,
  usage: JsonRecord,
  mergedUsage: JsonRecord,
  cache: ProviderLimitsCacheEntry
): PersistedLimits {
  const current = getProviderLimitsCache(connectionId) ?? cache;
  if (!usage._stale && !usage.message && current.fetchedAt === cache.fetchedAt) {
    invalidateCodexQuotaCache(connectionId);
  }
  const { quotas, fetchedAt, source: cacheSource, oauthUsageFetchedAt } = current;
  return {
    connection,
    usage: {
      ...mergedUsage,
      quotas,
      fetchedAt,
      source: cacheSource,
      oauthUsageFetchedAt,
    },
    cache: current,
  };
}

export function persistMergedProviderLimitsCache(
  connectionId: string,
  connection: ProviderConnectionLike,
  usage: JsonRecord,
  source: SyncSource,
  readStartedAt: string,
  appServer: { appServerBinding?: string; appServerAccountKey?: string },
  serveFailedRead: (
    newCache: ProviderLimitsCacheEntry,
    previous: ProviderLimitsCacheEntry | null,
    keptPrevious: boolean
  ) => PersistedLimits | null
): { connection: ProviderConnectionLike; usage: JsonRecord; cache: ProviderLimitsCacheEntry } {
  const newCache = toProviderLimitsCacheEntry(
    usage,
    source,
    cacheReadObservedAt(connection, usage, readStartedAt)
  );
  const previous = getProviderLimitsCache(connectionId);
  const cache = mergeProviderLimitsCacheEntry(connection.provider, newCache, previous);

  // Don't persist error-only entries (429 etc.) — would wipe prior good cache.
  if (!newCache.quotas && newCache.message) {
    const fallback = serveFailedRead(newCache, previous, cache === previous);
    if (fallback) return fallback;
  }
  // A flight detached by the flight cap still persists when it settles: it must not replace
  // the read a later flight already stored.
  if (
    connection.provider === "codex" &&
    previous &&
    isOlderThanStoredRead(connectionId, newCache.fetchedAt)
  ) {
    return serveNewerStoredRead(connection, usage, previous);
  }

  const mergedUsage: JsonRecord = {
    ...usage,
    ...(cache.billing ? { billing: cache.billing } : {}),
  };
  const stored = setProviderLimitsCache(
    connectionId,
    cache,
    appServer?.appServerBinding,
    appServer?.appServerAccountKey
  );
  resyncKiroCatalogOnPlanChange(connection.provider, connectionId, previous?.plan, cache.plan);
  if (
    typeof stored.resetCreditRedemptionAvailable === "boolean" ||
    typeof cache.resetCreditRedemptionAvailable === "boolean"
  ) {
    return { connection, usage: { ...stored }, cache: stored };
  }
  if (connection.provider === "codex") {
    return serveCodexCurrentRead(connectionId, connection, usage, mergedUsage, cache);
  }
  return { connection, usage: mergedUsage, cache };
}
