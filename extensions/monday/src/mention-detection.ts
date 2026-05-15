import type { MondayChannelConfig } from "./config-schema.js";
import type { MondayWebhookEvent } from "./webhook-handler.js";

/**
 * Why an event is (or is not) considered "for us" — useful for logs and tests.
 */
export type MentionDecision =
  | { match: true; reason: "mention" | "subscribe" | "assignment" }
  | {
      match: false;
      reason:
        | "not-our-event-type"
        | "no-text-body"
        | "user-not-mentioned"
        | "subscriber-mismatch"
        | "missing-target-id";
    };

const MENTION_EVENT_TYPES = new Set([
  "create_update",
  "create_reply",
  "edit_update",
]);

const SUBSCRIPTION_EVENT_TYPES = new Set(["change_subscriber"]);

/**
 * The monday user ID that should trigger an agent turn when mentioned/subscribed,
 * derived from the channel config.
 *
 * - In `user` mode: the human's own user ID. The agent acts on their behalf, so
 *   any @-mention of the human in a watched board becomes an agent turn.
 * - In `bot` mode:  the dedicated bot user's ID. Standard chatbot pattern.
 */
export function resolveTargetUserId(config: MondayChannelConfig): string {
  return config.identityMode === "user" ? config.userId : config.botUserId;
}

export function classifyEvent(
  event: MondayWebhookEvent,
  config: MondayChannelConfig,
): MentionDecision {
  const targetUserId = resolveTargetUserId(config);
  const eventType = event.type ?? "";

  if (MENTION_EVENT_TYPES.has(eventType)) {
    const text = typeof event.textBody === "string" ? event.textBody : "";
    if (!text) {
      return { match: false, reason: "no-text-body" };
    }
    if (textMentionsUserId(text, targetUserId)) {
      return { match: true, reason: "mention" };
    }
    return { match: false, reason: "user-not-mentioned" };
  }

  if (SUBSCRIPTION_EVENT_TYPES.has(eventType)) {
    // Monday emits change_subscriber when users are added or removed from an item.
    // Either subscriberId or value can carry the affected user id depending on the
    // event variant — accept both shapes.
    const subscriberId =
      stringifyId(event.subscriberId) ??
      stringifyId((event.value as { added_subscribers?: { id?: unknown }[] } | undefined)?.added_subscribers?.[0]?.id);
    if (!subscriberId) {
      return { match: false, reason: "missing-target-id" };
    }
    if (subscriberId === targetUserId) {
      return { match: true, reason: "subscribe" };
    }
    return { match: false, reason: "subscriber-mismatch" };
  }

  return { match: false, reason: "not-our-event-type" };
}

function textMentionsUserId(text: string, userId: string): boolean {
  // monday.com mentions in updates render as `@[Display Name](user:<id>)` in the
  // textBody. We match on the user:<id> token.
  const pattern = new RegExp(`user:${escapeRegExp(userId)}\\b`);
  return pattern.test(text);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stringifyId(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}
