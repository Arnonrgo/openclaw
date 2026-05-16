import {
  createChannelPluginBase,
  createChatChannelPlugin,
  type ChannelPlugin,
} from "openclaw/plugin-sdk/channel-core";
import { waitUntilAbort } from "openclaw/plugin-sdk/channel-lifecycle";
import { registerPluginHttpRoute } from "openclaw/plugin-sdk/webhook-ingress";

import { resolveAccount, type ResolvedMondayAccount } from "./accounts.js";
import { dispatchMondayInboundTurn } from "./inbound-turn.js";
import { classifyEvent } from "./mention-detection.js";
import {
  createMondayWebhookHandler,
  type MondayInboundDelivery,
} from "./webhook-handler.js";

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

/**
 * Build the deliver callback the webhook handler invokes for each accepted
 * event. Filters via classifyEvent — for v0 we log the decision; agent turn
 * dispatch (rt.channel.turn.run) lands in the next iteration.
 */
export function buildInboundDelivery(params: {
  account: ResolvedMondayAccount;
  log?: MondayGatewayLog;
}): MondayInboundDelivery {
  const { account, log } = params;
  return async ({ event, raw: _raw }) => {
    const decision = classifyEvent(event, account.config);
    if (!decision.match) {
      log?.info?.(
        `monday: drop event type=${event.type ?? "?"} reason=${decision.reason} account=${account.accountId}`,
      );
      return;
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
    const deliver = buildInboundDelivery({ account: resolution.account, log });
    const handler = createMondayWebhookHandler({ deliver, log });

    const unregister = registerPluginHttpRoute({
      path,
      handler,
      auth: "plugin",
      pluginId: CHANNEL_ID,
      accountId,
      log: (msg: string) => log?.info?.(msg),
    });

    log?.info?.(
      `monday: registered webhook at ${path} (account=${accountId}, mode=${resolution.account.config.identityMode})`,
    );

    return waitUntilAbort(abortSignal, () => {
      log?.info?.(`monday: stopping channel for account=${accountId}`);
      unregister();
    });
  },

  stopAccount: async (ctx: MondayGatewayContext) => {
    ctx.log?.info?.(`monday: account ${ctx.accountId} stopped`);
  },
};
