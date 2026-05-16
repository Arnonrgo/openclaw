/**
 * Time-windowed inbound dedupe for monday webhook events.
 *
 * Monday has no native event id, so duplicates can arise from:
 * - retries on transient 5xx (Monday retries failed deliveries)
 * - operator-initiated webhook re-sends
 *
 * We synthesize a content-derived key and reject the same key twice within
 * a sliding window. The window is short (default 5 minutes) — long enough
 * to cover Monday retry windows, short enough that legitimate identical
 * follow-up actions later are not silently dropped.
 */

import { createHash } from "node:crypto";

import type { MondayWebhookEvent } from "./webhook-handler.js";

export type DedupeStore = {
  /** Returns true if the key was newly recorded; false if it was already seen within the window. */
  recordIfNew: (key: string, now?: number) => boolean;
  /** Visible only for tests. */
  size: () => number;
};

export type CreateInboundDedupeStoreParams = {
  windowMs?: number;
  /** Hard cap; oldest entries are evicted first. */
  maxEntries?: number;
};

const DEFAULT_WINDOW_MS = 5 * 60_000;
const DEFAULT_MAX_ENTRIES = 1024;

export function createInboundDedupeStore(
  params: CreateInboundDedupeStoreParams = {},
): DedupeStore {
  const windowMs = params.windowMs ?? DEFAULT_WINDOW_MS;
  const maxEntries = params.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const seen = new Map<string, number>();

  function evictExpired(now: number): void {
    const cutoff = now - windowMs;
    for (const [k, ts] of seen) {
      if (ts < cutoff) seen.delete(k);
      else break; // Map preserves insertion order; once we hit a fresh entry, the rest are fresher
    }
  }

  return {
    recordIfNew(key, now = Date.now()) {
      evictExpired(now);
      const prev = seen.get(key);
      if (prev !== undefined && prev >= now - windowMs) {
        return false;
      }
      // We're going to insert. Make room first, but never evict the key we're about to set.
      seen.delete(key);
      while (seen.size >= maxEntries) {
        const oldest = seen.keys().next().value;
        if (oldest === undefined) break;
        seen.delete(oldest);
      }
      seen.set(key, now);
      return true;
    },
    size() {
      return seen.size;
    },
  };
}

export function buildMondayEventKey(params: {
  accountId: string;
  event: MondayWebhookEvent;
}): string {
  const { accountId, event } = params;
  const parts = [
    accountId,
    String(event.type ?? ""),
    String(event.boardId ?? ""),
    String(event.itemId ?? event.pulseId ?? ""),
    String(event.userId ?? ""),
    String(event.columnId ?? ""),
    hashContent(event.textBody ?? ""),
    hashContent(stableStringify(event.value)),
  ];
  return parts.join("|");
}

function hashContent(s: string): string {
  if (!s) return "";
  return createHash("sha256").update(s).digest("hex").slice(0, 16);
}

function stableStringify(value: unknown): string {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, Object.keys(value as object).sort());
  } catch {
    return "";
  }
}
