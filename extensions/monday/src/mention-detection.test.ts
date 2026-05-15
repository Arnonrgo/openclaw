import { describe, expect, it } from "vitest";

import type { MondayChannelConfig } from "./config-schema.js";
import { classifyEvent, resolveTargetUserId } from "./mention-detection.js";

const userConfig: MondayChannelConfig = {
  identityMode: "user",
  apiToken: "tok",
  userId: "12345",
};

const botConfig: MondayChannelConfig = {
  identityMode: "bot",
  apiToken: "tok",
  botUserId: "99999",
};

describe("resolveTargetUserId", () => {
  it("returns the human's user id in user mode", () => {
    expect(resolveTargetUserId(userConfig)).toBe("12345");
  });

  it("returns the bot user id in bot mode", () => {
    expect(resolveTargetUserId(botConfig)).toBe("99999");
  });
});

describe("classifyEvent — create_update", () => {
  it("matches when our user is mentioned in update text", () => {
    const decision = classifyEvent(
      {
        type: "create_update",
        textBody: "hey @[Arnon](user:12345) please review",
      },
      userConfig,
    );
    expect(decision).toEqual({ match: true, reason: "mention" });
  });

  it("does not match when a different user is mentioned", () => {
    const decision = classifyEvent(
      {
        type: "create_update",
        textBody: "hey @[Other](user:67890) please review",
      },
      userConfig,
    );
    expect(decision.match).toBe(false);
    if (!decision.match) expect(decision.reason).toBe("user-not-mentioned");
  });

  it("does not match a mention of a numeric prefix of our id (boundary check)", () => {
    // userId 12345 should not match user:123456789
    const decision = classifyEvent(
      {
        type: "create_update",
        textBody: "@[Other](user:123456789)",
      },
      userConfig,
    );
    expect(decision.match).toBe(false);
  });

  it("does not match when textBody is empty", () => {
    const decision = classifyEvent(
      { type: "create_update", textBody: "" },
      userConfig,
    );
    expect(decision.match).toBe(false);
    if (!decision.match) expect(decision.reason).toBe("no-text-body");
  });

  it("matches the bot user id in bot mode", () => {
    const decision = classifyEvent(
      {
        type: "create_update",
        textBody: "@[BotName](user:99999) status please",
      },
      botConfig,
    );
    expect(decision).toEqual({ match: true, reason: "mention" });
  });

  it("treats create_reply and edit_update like mentions", () => {
    for (const type of ["create_reply", "edit_update"]) {
      const decision = classifyEvent(
        { type, textBody: "@[Me](user:12345) hi" },
        userConfig,
      );
      expect(decision.match).toBe(true);
    }
  });
});

describe("classifyEvent — change_subscriber", () => {
  it("matches when our user is the new subscriber via subscriberId", () => {
    const decision = classifyEvent(
      { type: "change_subscriber", subscriberId: 12345 },
      userConfig,
    );
    expect(decision).toEqual({ match: true, reason: "subscribe" });
  });

  it("matches when our user appears in value.added_subscribers", () => {
    const decision = classifyEvent(
      {
        type: "change_subscriber",
        value: { added_subscribers: [{ id: "12345" }] },
      },
      userConfig,
    );
    expect(decision).toEqual({ match: true, reason: "subscribe" });
  });

  it("does not match when subscriber id differs", () => {
    const decision = classifyEvent(
      { type: "change_subscriber", subscriberId: 67890 },
      userConfig,
    );
    expect(decision.match).toBe(false);
    if (!decision.match) expect(decision.reason).toBe("subscriber-mismatch");
  });

  it("returns missing-target-id when no subscriber field is present", () => {
    const decision = classifyEvent(
      { type: "change_subscriber" },
      userConfig,
    );
    expect(decision.match).toBe(false);
    if (!decision.match) expect(decision.reason).toBe("missing-target-id");
  });
});

describe("classifyEvent — other event types", () => {
  it("ignores unrelated event types", () => {
    const decision = classifyEvent(
      { type: "change_status", boardId: 1 },
      userConfig,
    );
    expect(decision.match).toBe(false);
    if (!decision.match) expect(decision.reason).toBe("not-our-event-type");
  });

  it("ignores missing event type", () => {
    const decision = classifyEvent({}, userConfig);
    expect(decision.match).toBe(false);
    if (!decision.match) expect(decision.reason).toBe("not-our-event-type");
  });
});
