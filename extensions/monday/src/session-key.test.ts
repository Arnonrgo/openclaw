import { describe, expect, it } from "vitest";

import { buildMondayInboundSessionKey } from "./session-key.js";

describe("buildMondayInboundSessionKey", () => {
  it("returns a non-empty string keyed by account+item", () => {
    const key = buildMondayInboundSessionKey({
      agentId: "agent-1",
      accountId: "default",
      itemId: "12345",
    });
    expect(typeof key).toBe("string");
    expect(key.length).toBeGreaterThan(0);
  });

  it("is deterministic — same inputs yield same key", () => {
    const a = buildMondayInboundSessionKey({
      agentId: "agent-1",
      accountId: "default",
      itemId: "12345",
    });
    const b = buildMondayInboundSessionKey({
      agentId: "agent-1",
      accountId: "default",
      itemId: "12345",
    });
    expect(a).toBe(b);
  });

  it("differs across distinct items", () => {
    const a = buildMondayInboundSessionKey({
      agentId: "agent-1",
      accountId: "default",
      itemId: "11111",
    });
    const b = buildMondayInboundSessionKey({
      agentId: "agent-1",
      accountId: "default",
      itemId: "22222",
    });
    expect(a).not.toBe(b);
  });

  it("differs across distinct accounts (per-account-channel-peer scope)", () => {
    const a = buildMondayInboundSessionKey({
      agentId: "agent-1",
      accountId: "primary",
      itemId: "12345",
    });
    const b = buildMondayInboundSessionKey({
      agentId: "agent-1",
      accountId: "secondary",
      itemId: "12345",
    });
    expect(a).not.toBe(b);
  });
});
