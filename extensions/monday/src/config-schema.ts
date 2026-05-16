import { z } from "zod";

const ApiTokenField = z.string().min(1).describe("monday.com API v2 token used for both reads and writes.");

const BoardsAllowlistField = z
  .array(z.number().int().positive())
  .optional()
  .describe(
    "Optional per-board allowlist. When set, events from boards not in the list are 200-OK'd but produce no agent turn. When omitted, all boards are accepted.",
  );

const McliPathField = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Path to the mcli binary used for outbound monday operations (e.g. posting agent replies). Defaults to looking up 'mcli' on PATH.",
  );

const WebhookUrlField = z
  .string()
  .url()
  .optional()
  .describe(
    "Full public HTTPS URL where monday should POST webhook events. Typically https://<oc-host>/plugin/monday/<accountId>/webhook. Required when autoRegisterWebhooks is enabled.",
  );

const AutoRegisterWebhooksField = z
  .boolean()
  .optional()
  .describe(
    "When true, the channel registers webhooks with monday on startup (and deregisters on shutdown) for every board in the boards allowlist. Requires both webhookUrl and a non-empty boards list.",
  );

// Per-request authenticity defense for webhook events. Monday does NOT sign
// payloads for webhooks created with personal API tokens (no HMAC, no JWT —
// only integration-app OAuth-token webhooks get a JWT). Path/query secrecy is
// the workaround Monday's own ecosystem recommends. See TODO.md — re-check
// Monday's docs periodically; if/when they add HMAC for personal tokens, switch.
const WebhookPathSecretField = z
  .string()
  .min(16)
  .optional()
  .describe(
    "Optional shared secret appended to the webhook URL as ?s=<secret>. The handler 401s requests missing/mismatched secret. Recommended because monday does not sign personal-token webhooks. Generate with `openssl rand -hex 32`.",
  );

const UserModeConfig = z.object({
  identityMode: z.literal("user").describe(
    "The agent acts on behalf of a real monday.com user. Mentions/assignments of this user trigger agent turns. Outbound actions appear as this user.",
  ),
  apiToken: ApiTokenField,
  userId: z.string().min(1).describe(
    "monday.com user ID that the API token belongs to. Channel listens for mentions/assignments of this user.",
  ),
  boards: BoardsAllowlistField,
  mcliPath: McliPathField,
  webhookUrl: WebhookUrlField,
  autoRegisterWebhooks: AutoRegisterWebhooksField,
  webhookPathSecret: WebhookPathSecretField,
});

const BotModeConfig = z.object({
  identityMode: z.literal("bot").describe(
    "The agent has its own dedicated monday.com user (a bot account). Mentions of the bot trigger agent turns. Outbound actions appear as the bot user.",
  ),
  apiToken: ApiTokenField,
  botUserId: z.string().min(1).describe(
    "monday.com user ID of the dedicated bot account. Channel listens for mentions/assignments of this user.",
  ),
  boards: BoardsAllowlistField,
  mcliPath: McliPathField,
  webhookUrl: WebhookUrlField,
  autoRegisterWebhooks: AutoRegisterWebhooksField,
  webhookPathSecret: WebhookPathSecretField,
});

export const MondayChannelConfigSchema = z
  .discriminatedUnion("identityMode", [UserModeConfig, BotModeConfig])
  .describe(
    "monday.com channel config. Two identity modes: 'user' (agent acts as you) or 'bot' (agent is a separate monday user).",
  )
  .superRefine((cfg, ctx) => {
    if (!cfg.autoRegisterWebhooks) return;
    if (!cfg.webhookUrl) {
      ctx.addIssue({
        code: "custom",
        message: "autoRegisterWebhooks=true requires webhookUrl",
        path: ["webhookUrl"],
      });
    }
    if (!cfg.boards || cfg.boards.length === 0) {
      ctx.addIssue({
        code: "custom",
        message:
          "autoRegisterWebhooks=true requires a non-empty boards allowlist (we won't blanket-register on every board the user can see)",
        path: ["boards"],
      });
    }
  });

export type MondayChannelConfig = z.infer<typeof MondayChannelConfigSchema>;
export type MondayUserModeConfig = z.infer<typeof UserModeConfig>;
export type MondayBotModeConfig = z.infer<typeof BotModeConfig>;
