import { describe, expect, it } from "vitest";

import { buildMondayEventKey, createInboundDedupeStore } from "./dedupe.js";

describe("createInboundDedupeStore", () => {
  it("records a key as new on first sight, duplicate on second", () => {
    const store = createInboundDedupeStore();
    expect(store.recordIfNew("k", 1000)).toBe(true);
    expect(store.recordIfNew("k", 1100)).toBe(false);
  });

  it("re-admits a key after the window has passed", () => {
    const store = createInboundDedupeStore({ windowMs: 1000 });
    expect(store.recordIfNew("k", 0)).toBe(true);
    expect(store.recordIfNew("k", 500)).toBe(false);
    expect(store.recordIfNew("k", 1500)).toBe(true);
  });

  it("evicts oldest entries past max size", () => {
    const store = createInboundDedupeStore({ maxEntries: 2, windowMs: 100_000 });
    store.recordIfNew("a", 1);
    store.recordIfNew("b", 2);
    store.recordIfNew("c", 3); // evicts 'a'
    expect(store.size()).toBe(2);
    // 'a' was evicted at step 3; should be admitted as new.
    expect(store.recordIfNew("a", 4)).toBe(true);
    // 'c' is still in the store and within window.
    expect(store.recordIfNew("c", 5)).toBe(false);
  });
});

describe("buildMondayEventKey", () => {
  it("is deterministic for identical events", () => {
    const ev = {
      type: "create_update",
      boardId: 1,
      itemId: 42,
      userId: 12345,
      textBody: "@[me](user:12345) please look",
    };
    const a = buildMondayEventKey({ accountId: "default", event: ev });
    const b = buildMondayEventKey({ accountId: "default", event: ev });
    expect(a).toBe(b);
  });

  it("differs across accounts even with identical event content", () => {
    const ev = { type: "create_update", boardId: 1, itemId: 42, textBody: "x" };
    const a = buildMondayEventKey({ accountId: "primary", event: ev });
    const b = buildMondayEventKey({ accountId: "secondary", event: ev });
    expect(a).not.toBe(b);
  });

  it("differs when textBody differs", () => {
    const a = buildMondayEventKey({
      accountId: "default",
      event: { type: "create_update", boardId: 1, itemId: 42, textBody: "first" },
    });
    const b = buildMondayEventKey({
      accountId: "default",
      event: { type: "create_update", boardId: 1, itemId: 42, textBody: "second" },
    });
    expect(a).not.toBe(b);
  });
});
