import { describe, expect, it } from "vitest";

import { mondayPlugin } from "./channel.js";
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
