import { buildAgentSessionKey } from "openclaw/plugin-sdk/routing";

const CHANNEL_ID = "monday";

/**
 * Build a deterministic session key per (agent, account, monday item).
 *
 * Each monday.com item is a thread of updates, so we treat the item id as the
 * conversation peer. This keeps replies on the same item tied to the same
 * agent session even across multiple inbound turns.
 */
export function buildMondayInboundSessionKey(params: {
  agentId: string;
  accountId: string;
  itemId: string;
  identityLinks?: Record<string, string[]>;
}): string {
  return buildAgentSessionKey({
    agentId: params.agentId,
    channel: CHANNEL_ID,
    accountId: params.accountId,
    peer: { kind: "direct", id: params.itemId },
    dmScope: "per-account-channel-peer",
    identityLinks: params.identityLinks,
  });
}
