import {
  createChannelPluginBase,
  createChatChannelPlugin,
  type ChannelPlugin,
} from "openclaw/plugin-sdk/channel-core";
import { waitUntilAbort } from "openclaw/plugin-sdk/channel-lifecycle";
import { registerPluginHttpRoute } from "openclaw/plugin-sdk/webhook-ingress";

import { createMondayWebhookHandler } from "./webhook-handler.js";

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

export const mondayPlugin: ChannelPlugin<MondayAccount> = createChatChannelPlugin({
  base: createChannelPluginBase<MondayAccount>({
    id: CHANNEL_ID,
    setup: {},
  }),
}) as ChannelPlugin<MondayAccount>;

// Attach the gateway lifecycle separately so the base + factory handle the
// type/shape concerns and we keep this concern colocated.
(mondayPlugin as ChannelPlugin<MondayAccount> & {
  gateway?: {
    startAccount: (ctx: MondayGatewayContext) => Promise<unknown>;
    stopAccount: (ctx: MondayGatewayContext) => Promise<void>;
  };
}).gateway = {
  startAccount: async (ctx: MondayGatewayContext) => {
    const { accountId, abortSignal, log } = ctx;
    const path = buildWebhookPath(accountId);
    const handler = createMondayWebhookHandler({ log });

    const unregister = registerPluginHttpRoute({
      path,
      handler,
      auth: "plugin",
      pluginId: CHANNEL_ID,
      accountId,
      log: (msg: string) => log?.info?.(msg),
    });

    log?.info?.(`monday: registered webhook route at ${path} (account=${accountId})`);

    return waitUntilAbort(abortSignal, () => {
      log?.info?.(`monday: stopping channel for account=${accountId}`);
      unregister();
    });
  },

  stopAccount: async (ctx: MondayGatewayContext) => {
    ctx.log?.info?.(`monday: account ${ctx.accountId} stopped`);
  },
};
