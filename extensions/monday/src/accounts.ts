/**
 * Account resolution: reads cfg.channels.monday.accounts.<accountId>
 * (and the channel-level fields as the implicit "default" account)
 * and validates with the Zod config schema.
 *
 * Env-var fallback (MONDAY_API_TOKEN, MONDAY_USER_ID, MONDAY_BOT_USER_ID,
 * MONDAY_IDENTITY_MODE) is NOT applied here — that arrives in a follow-up
 * once we wire setup/secret-input. Today, config must be present in
 * cfg.channels.monday.
 */

import {
  type MondayChannelConfig,
  MondayChannelConfigSchema,
} from "./config-schema.js";

const CHANNEL_KEY = "monday";

export type ResolvedMondayAccount = {
  accountId: string;
  config: MondayChannelConfig;
};

type RawConfigShape = Record<string, unknown> & {
  channels?: { monday?: RawChannelShape };
};

type RawChannelShape = Record<string, unknown> & {
  accounts?: Record<string, Record<string, unknown>>;
};

function getChannelConfig(cfg: unknown): RawChannelShape | undefined {
  if (!isPlainObject(cfg)) return undefined;
  const channels = (cfg as RawConfigShape).channels;
  if (!isPlainObject(channels)) return undefined;
  const ch = (channels as Record<string, unknown>)[CHANNEL_KEY];
  return isPlainObject(ch) ? (ch as RawChannelShape) : undefined;
}

/**
 * Pull the raw config object for a given accountId. The channel-level config
 * itself is treated as the "default" account when no explicit accountId is
 * configured (or when accountId === "default").
 */
function getRawAccountConfig(
  channelCfg: RawChannelShape,
  accountId: string,
): Record<string, unknown> {
  if (accountId === "default") {
    // strip the `accounts` key and return the rest as the default account body
    const { accounts: _accounts, ...rest } = channelCfg;
    return rest as Record<string, unknown>;
  }
  return channelCfg.accounts?.[accountId] ?? {};
}

export function listAccountIds(cfg: unknown): string[] {
  const channelCfg = getChannelConfig(cfg);
  if (!channelCfg) return [];
  const ids = Object.keys(channelCfg.accounts ?? {});
  // include the implicit default if there's any top-level config
  const hasDefault = Object.keys(getRawAccountConfig(channelCfg, "default")).length > 0;
  if (hasDefault && !ids.includes("default")) {
    ids.unshift("default");
  }
  return ids;
}

export type AccountResolutionResult =
  | { ok: true; account: ResolvedMondayAccount }
  | { ok: false; reason: "no-channel-config" | "no-account-config" | "schema-invalid"; detail?: string };

export function resolveAccount(
  cfg: unknown,
  accountId: string = "default",
): AccountResolutionResult {
  const channelCfg = getChannelConfig(cfg);
  if (!channelCfg) {
    return { ok: false, reason: "no-channel-config" };
  }

  const raw = getRawAccountConfig(channelCfg, accountId);
  if (Object.keys(raw).length === 0) {
    return { ok: false, reason: "no-account-config" };
  }

  const parsed = MondayChannelConfigSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      reason: "schema-invalid",
      detail: parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    };
  }

  return {
    ok: true,
    account: {
      accountId,
      config: parsed.data,
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
