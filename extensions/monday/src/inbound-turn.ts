/**
 * Inbound turn dispatch: takes a recognized monday webhook event and runs an
 * agent turn via the OC plugin runtime, then posts the agent's reply back to
 * the originating monday item via mcli.
 */

import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";

import type { ResolvedMondayAccount } from "./accounts.js";
import type { McliSpawn } from "./mcli-runner.js";
import { postMondayItemUpdate } from "./post-update.js";
import { getMondayRuntime } from "./runtime.js";
import { buildMondayInboundSessionKey } from "./session-key.js";
import type { MondayWebhookEvent } from "./webhook-handler.js";

const CHANNEL_ID = "monday";

type MondayChannelLog = {
  info?: (...args: unknown[]) => void;
  warn?: (...args: unknown[]) => void;
  error?: (...args: unknown[]) => void;
};

function stringifyId(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function resolveMondayInboundRoute(params: {
  cfg: OpenClawConfig;
  account: ResolvedMondayAccount;
  itemId: string;
}) {
  const rt = getMondayRuntime();
  const route = rt.channel.routing.resolveAgentRoute({
    cfg: params.cfg,
    channel: CHANNEL_ID,
    accountId: params.account.accountId,
    peer: {
      kind: "direct",
      id: params.itemId,
    },
  });
  return {
    rt,
    route,
    sessionKey: buildMondayInboundSessionKey({
      agentId: route.agentId,
      accountId: params.account.accountId,
      itemId: params.itemId,
      identityLinks: params.cfg.session?.identityLinks,
    }),
  };
}

export async function dispatchMondayInboundTurn(params: {
  account: ResolvedMondayAccount;
  event: MondayWebhookEvent;
  log?: MondayChannelLog;
  /** Test seam — passed through to the mcli runner so post-update can be mocked. */
  mcliSpawn?: McliSpawn;
}): Promise<{ ok: true } | { ok: false; reason: "missing-item-id" | "missing-text-body" }> {
  const itemId = stringifyId(params.event.itemId) ?? stringifyId(params.event.pulseId);
  if (!itemId) {
    return { ok: false, reason: "missing-item-id" };
  }

  const senderUserId = stringifyId(params.event.userId) ?? "unknown";
  const text = typeof params.event.textBody === "string" ? params.event.textBody : "";
  if (!text) {
    return { ok: false, reason: "missing-text-body" };
  }

  const rt = getMondayRuntime();
  const currentCfg = rt.config.current() as OpenClawConfig;

  const resolved = resolveMondayInboundRoute({
    cfg: currentCfg,
    account: params.account,
    itemId,
  });

  await resolved.rt.channel.turn.run({
    channel: CHANNEL_ID,
    accountId: params.account.accountId,
    raw: params.event,
    adapter: {
      ingest: (event: MondayWebhookEvent) => ({
        id: `${params.account.accountId}:${itemId}:${senderUserId}:${Date.now()}`,
        timestamp: Date.now(),
        rawText: text,
        textForAgent: text,
        textForCommands: text,
        raw: event,
      }),
      resolveTurn: (input) => {
        const msgCtx = resolved.rt.channel.turn.buildContext({
          channel: CHANNEL_ID,
          accountId: params.account.accountId,
          timestamp: input.timestamp,
          from: `monday:user:${senderUserId}`,
          sender: {
            id: senderUserId,
          },
          conversation: {
            kind: "direct",
            id: itemId,
            label: `monday item ${itemId}`,
            routePeer: {
              kind: "direct",
              id: itemId,
            },
          },
          route: {
            agentId: resolved.route.agentId,
            accountId: params.account.accountId,
            routeSessionKey: resolved.sessionKey,
            dispatchSessionKey: resolved.sessionKey,
          },
          reply: {
            to: `monday:item:${itemId}`,
            originatingTo: `monday:item:${itemId}`,
          },
          message: {
            rawBody: input.rawText,
            commandBody: input.textForCommands,
            bodyForAgent: input.textForAgent,
            envelopeFrom: senderUserId,
          },
          extra: {
            EventType: params.event.type ?? "unknown",
            BoardId: params.event.boardId,
            ItemId: itemId,
          },
        });
        const storePath = resolved.rt.channel.session.resolveStorePath(
          currentCfg.session?.store,
          { agentId: resolved.route.agentId },
        );
        return {
          cfg: currentCfg,
          channel: CHANNEL_ID,
          accountId: params.account.accountId,
          agentId: resolved.route.agentId,
          routeSessionKey: resolved.route.sessionKey,
          storePath,
          ctxPayload: msgCtx,
          recordInboundSession: resolved.rt.channel.session.recordInboundSession,
          dispatchReplyWithBufferedBlockDispatcher:
            resolved.rt.channel.reply.dispatchReplyWithBufferedBlockDispatcher,
          delivery: {
            durable: () => ({
              to: `monday:item:${itemId}`,
            }),
            deliver: async (payload) => {
              const replyText = payload.text ?? payload.body ?? "";
              if (!replyText.trim()) {
                params.log?.info?.(
                  `monday: skipping reply for item ${itemId} — empty body`,
                );
                return { visibleReplySent: false };
              }
              try {
                const posted = await postMondayItemUpdate({
                  itemId,
                  body: replyText,
                  apiToken: params.account.config.apiToken,
                  mcliPath: params.account.config.mcliPath,
                  spawnFn: params.mcliSpawn,
                });
                params.log?.info?.(
                  `monday: posted reply update=${posted.updateId} to item ${itemId} (${replyText.length} chars)`,
                );
                return { visibleReplySent: true };
              } catch (err) {
                params.log?.error?.(
                  `monday: post-update failed for item ${itemId}: ${err instanceof Error ? err.message : String(err)}`,
                );
                return { visibleReplySent: false };
              }
            },
          },
          dispatcherOptions: {
            onReplyStart: () => {
              params.log?.info?.(`monday: agent reply started for item ${itemId}`);
            },
          },
          record: {
            onRecordError: (err) => {
              params.log?.info?.(
                `monday: session metadata update failed for item ${itemId}`,
                err,
              );
            },
          },
        };
      },
    },
  });

  return { ok: true };
}
