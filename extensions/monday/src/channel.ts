import {
  createChannelPluginBase,
  createChatChannelPlugin,
  type ChannelPlugin,
} from "openclaw/plugin-sdk/channel-core";
import { waitUntilAbort } from "openclaw/plugin-sdk/channel-lifecycle";
import { registerPluginHttpRoute } from "openclaw/plugin-sdk/webhook-ingress";

import { resolveAccount, type ResolvedMondayAccount } from "./accounts.js";
import {
  buildMondayEventKey,
  createInboundDedupeStore,
  type DedupeStore,
} from "./dedupe.js";
import { dispatchMondayInboundTurn } from "./inbound-turn.js";
import { classifyEvent } from "./mention-detection.js";
import {
  createMondayWebhookHandler,
  type MondayInboundDelivery,
} from "./webhook-handler.js";
import {
  deregisterMondayWebhooks,
  registerMondayWebhooks,
  type RegisteredMondayWebhook,
} from "./webhook-registration.js";

const CHANNEL_ID = "monday";

type MondayAccount = { accountId?: string | null };

type MondayGatewayLog = {
  info?: (message: string) => void;
  warn?: (message: string) => void;
  error?: (message: string) => void;
};

type MondayGatewayContext = {
  cfg: unknown;
  accountId: string;
  abortSignal: AbortSignal;
  log?: MondayGatewayLog;
};

function buildWebhookPath(accountId: string): string {
  return `/plugin/monday/${accountId}/webhook`;
}

function isBoardAllowlisted(
  event: { boardId?: number | string },
  allowlist: readonly number[] | undefined,
): boolean {
  if (!allowlist || allowlist.length === 0) return true;
  const boardId = typeof event.boardId === "number"
    ? event.boardId
    : typeof event.boardId === "string"
      ? Number(event.boardId)
      : undefined;
  if (boardId === undefined || !Number.isFinite(boardId)) return false;
  return allowlist.includes(boardId);
}

/**
 * Build the deliver callback the webhook handler invokes for each accepted
 * event. Pre-dispatch filters in order: classify → board allowlist → dedupe.
 */
export function buildInboundDelivery(params: {
  account: ResolvedMondayAccount;
  log?: MondayGatewayLog;
  dedupe?: DedupeStore;
}): MondayInboundDelivery {
  const { account, log, dedupe } = params;
  const allowlist = account.config.boards;
  return async ({ event, raw: _raw }) => {
    const decision = classifyEvent(event, account.config);
    if (!decision.match) {
      log?.info?.(
        `monday: drop event type=${event.type ?? "?"} reason=${decision.reason} account=${account.accountId}`,
      );
      return;
    }
    if (!isBoardAllowlisted(event, allowlist)) {
      log?.info?.(
        `monday: drop event type=${event.type ?? "?"} reason=board-not-allowlisted account=${account.accountId} board=${event.boardId ?? "?"}`,
      );
      return;
    }
    if (dedupe) {
      const key = buildMondayEventKey({ accountId: account.accountId, event });
      if (!dedupe.recordIfNew(key)) {
        log?.info?.(
          `monday: drop event type=${event.type ?? "?"} reason=duplicate account=${account.accountId} item=${event.itemId ?? event.pulseId ?? "?"}`,
        );
        return;
      }
    }
    log?.info?.(
      `monday: matched event type=${event.type ?? "?"} reason=${decision.reason} account=${account.accountId} board=${event.boardId ?? "?"} item=${event.itemId ?? event.pulseId ?? "?"}`,
    );
    try {
      const dispatched = await dispatchMondayInboundTurn({ account, event, log });
      if (!dispatched.ok) {
        log?.warn?.(
          `monday: skipped agent turn — ${dispatched.reason} (account=${account.accountId})`,
        );
      }
    } catch (err) {
      log?.error?.(
        `monday: agent turn dispatch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };
}

export const mondayPlugin: ChannelPlugin<MondayAccount> = createChatChannelPlugin({
  base: createChannelPluginBase<MondayAccount>({
    id: CHANNEL_ID,
    setup: {},
  }),
}) as ChannelPlugin<MondayAccount>;

(mondayPlugin as ChannelPlugin<MondayAccount> & {
  gateway?: {
    startAccount: (ctx: MondayGatewayContext) => Promise<unknown>;
    stopAccount: (ctx: MondayGatewayContext) => Promise<void>;
  };
}).gateway = {
  startAccount: async (ctx: MondayGatewayContext) => {
    const { cfg, accountId, abortSignal, log } = ctx;

    const resolution = resolveAccount(cfg, accountId);
    if (!resolution.ok) {
      // Don't start a route for an unconfigured/invalid account; wait until
      // abort so the gateway doesn't loop us.
      const detail = "detail" in resolution ? ` (${resolution.detail})` : "";
      log?.warn?.(
        `monday: not starting account=${accountId} — ${resolution.reason}${detail}`,
      );
      return waitUntilAbort(abortSignal);
    }

    const path = buildWebhookPath(accountId);
    const dedupe = createInboundDedupeStore();
    const deliver = buildInboundDelivery({
      account: resolution.account,
      log,
      dedupe,
    });
    const pathSecret = resolution.account.config.webhookPathSecret;
    const handler = createMondayWebhookHandler({ deliver, log, pathSecret });

    const unregister = registerPluginHttpRoute({
      path,
      handler,
      auth: "plugin",
      pluginId: CHANNEL_ID,
      accountId,
      log: (msg: string) => log?.info?.(msg),
    });

    log?.info?.(
      `monday: registered webhook at ${path} (account=${accountId}, mode=${resolution.account.config.identityMode}, pathSecret=${pathSecret ? "set" : "unset"})`,
    );
    if (!pathSecret) {
      // Monday does not sign personal-token webhook payloads. Without a
      // path-secret the only thing standing between an attacker and a forged
      // event is URL guessability. See webhook-handler.ts header comment.
      log?.warn?.(
        `monday: account=${accountId} has no webhookPathSecret configured — webhook events are unauthenticated. Set channels.monday.webhookPathSecret (>=16 chars) and include ?s=<secret> in webhookUrl.`,
      );
    }

    let registrations: RegisteredMondayWebhook[] = [];
    if (resolution.account.config.autoRegisterWebhooks) {
      try {
        registrations = await registerMondayWebhooks({
          account: resolution.account,
          log,
          signal: abortSignal,
        });
        log?.info?.(
          `monday: webhook auto-registration complete (account=${accountId}, registered=${registrations.length})`,
        );
      } catch (err) {
        log?.error?.(
          `monday: webhook auto-registration failed (account=${accountId}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return waitUntilAbort(abortSignal, () => {
      log?.info?.(`monday: stopping channel for account=${accountId}`);
      unregister();
      if (registrations.length > 0) {
        // Best-effort: deregister our owned webhooks. Don't await — we're in
        // shutdown and the lifecycle hook is sync. Errors are logged inside.
        void deregisterMondayWebhooks({
          account: resolution.account,
          registrations,
          log,
        });
      }
    });
  },

  stopAccount: async (ctx: MondayGatewayContext) => {
    ctx.log?.info?.(`monday: account ${ctx.accountId} stopped`);
  },
};
