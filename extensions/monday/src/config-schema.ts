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
});

export const MondayChannelConfigSchema = z
  .discriminatedUnion("identityMode", [UserModeConfig, BotModeConfig])
  .describe(
    "monday.com channel config. Two identity modes: 'user' (agent acts as you) or 'bot' (agent is a separate monday user).",
  );

export type MondayChannelConfig = z.infer<typeof MondayChannelConfigSchema>;
export type MondayUserModeConfig = z.infer<typeof UserModeConfig>;
export type MondayBotModeConfig = z.infer<typeof BotModeConfig>;
