import { describe, expect, it } from "vitest";

import type { ResolvedMondayAccount } from "./accounts.js";
import { buildInboundDelivery, mondayPlugin } from "./channel.js";
import { MondayChannelConfigSchema } from "./config-schema.js";

describe("mondayPlugin", () => {
  it("registers as the 'monday' channel", () => {
    expect(mondayPlugin.id).toBe("monday");
  });

  it("provides channel meta", () => {
    expect(mondayPlugin.meta).toBeDefined();
  });

  it("exposes a setup adapter", () => {
    expect(mondayPlugin.setup).toBeDefined();
  });

  it("exposes a gateway adapter with startAccount/stopAccount", () => {
    const gw = (
      mondayPlugin as unknown as { gateway?: { startAccount?: unknown; stopAccount?: unknown } }
    ).gateway;
    expect(gw).toBeDefined();
    expect(typeof gw?.startAccount).toBe("function");
    expect(typeof gw?.stopAccount).toBe("function");
  });
});

describe("MondayChannelConfigSchema", () => {
  it("accepts user-mode config", () => {
    const parsed = MondayChannelConfigSchema.parse({
      identityMode: "user",
      apiToken: "tok",
      userId: "12345",
    });
    expect(parsed.identityMode).toBe("user");
  });

  it("accepts bot-mode config", () => {
    const parsed = MondayChannelConfigSchema.parse({
      identityMode: "bot",
      apiToken: "tok",
      botUserId: "67890",
    });
    expect(parsed.identityMode).toBe("bot");
  });

  it("rejects user-mode missing userId", () => {
    expect(() =>
      MondayChannelConfigSchema.parse({ identityMode: "user", apiToken: "tok" }),
    ).toThrow();
  });

  it("rejects bot-mode missing botUserId", () => {
    expect(() =>
      MondayChannelConfigSchema.parse({ identityMode: "bot", apiToken: "tok" }),
    ).toThrow();
  });

  it("rejects unknown identityMode", () => {
    expect(() =>
      MondayChannelConfigSchema.parse({
        identityMode: "admin",
        apiToken: "tok",
        userId: "12345",
      }),
    ).toThrow();
  });
});

describe("buildInboundDelivery", () => {
  function makeAccount(): ResolvedMondayAccount {
    return {
      accountId: "default",
      config: {
        identityMode: "user",
        apiToken: "tok",
        userId: "12345",
      },
    };
  }

  it("logs a 'matched' line when the event mentions our user", async () => {
    const lines: string[] = [];
    const deliver = buildInboundDelivery({
      account: makeAccount(),
      log: { info: (m) => lines.push(m) },
    });
    await deliver({
      event: {
        type: "create_update",
        boardId: 1,
        itemId: 42,
        textBody: "hey @[Arnon](user:12345) please look",
      },
      raw: { event: {} },
    });
    expect(lines.some((l) => l.startsWith("monday: matched"))).toBe(true);
    expect(lines.some((l) => l.includes("reason=mention"))).toBe(true);
  });

  it("logs a 'drop' line when the event isn't for our user", async () => {
    const lines: string[] = [];
    const deliver = buildInboundDelivery({
      account: makeAccount(),
      log: { info: (m) => lines.push(m) },
    });
    await deliver({
      event: {
        type: "create_update",
        textBody: "hey @[Other](user:67890)",
      },
      raw: { event: {} },
    });
    expect(lines.some((l) => l.startsWith("monday: drop"))).toBe(true);
    expect(lines.some((l) => l.includes("reason=user-not-mentioned"))).toBe(true);
  });

  it("drops events whose type we don't handle", async () => {
    const lines: string[] = [];
    const deliver = buildInboundDelivery({
      account: makeAccount(),
      log: { info: (m) => lines.push(m) },
    });
    await deliver({
      event: { type: "change_status", boardId: 1 },
      raw: { event: {} },
    });
    expect(lines.some((l) => l.includes("reason=not-our-event-type"))).toBe(true);
  });

  it("matches a change_subscriber event for our user", async () => {
    const lines: string[] = [];
    const deliver = buildInboundDelivery({
      account: makeAccount(),
      log: { info: (m) => lines.push(m) },
    });
    await deliver({
      event: { type: "change_subscriber", subscriberId: 12345 },
      raw: { event: {} },
    });
    expect(lines.some((l) => l.includes("reason=subscribe"))).toBe(true);
  });
});
