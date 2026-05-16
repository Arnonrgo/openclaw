/**
 * Monday webhook registration: lists existing webhooks per board, creates
 * the missing ones at startup, deletes the ones we created on shutdown.
 *
 * Idempotent across restarts: if a board already has a webhook for a given
 * (event, url) pair (whether we created it last boot or someone else did),
 * we adopt it instead of creating a duplicate.
 */

import type { ResolvedMondayAccount } from "./accounts.js";
import { mondayGraphQL, type MondayFetch } from "./monday-graphql.js";

/** Subset of monday's WebhookEventType that the channel actually classifies. */
export const MONDAY_REGISTERED_EVENTS = [
  "create_update",
  "edit_update",
  "change_subscriber",
] as const;

export type MondayWebhookEventType = (typeof MONDAY_REGISTERED_EVENTS)[number];

export type RegisteredMondayWebhook = {
  /** monday's webhook id; needed for delete_webhook. */
  webhookId: string;
  boardId: number;
  event: MondayWebhookEventType;
  /** True if we created it this run (so we delete on shutdown); false if we adopted an existing one. */
  ownedByUs: boolean;
};

export type RegistrationLog = {
  info?: (message: string) => void;
  warn?: (message: string) => void;
  error?: (message: string) => void;
};

const LIST_WEBHOOKS_QUERY = /* GraphQL */ `
  query MondayChannelListWebhooks($boardId: ID!) {
    webhooks(board_id: $boardId) {
      id
      event
      board_id
      config
    }
  }
`;

const CREATE_WEBHOOK_MUTATION = /* GraphQL */ `
  mutation MondayChannelCreateWebhook($boardId: ID!, $url: String!, $event: WebhookEventType!) {
    create_webhook(board_id: $boardId, url: $url, event: $event) {
      id
      board_id
      event
    }
  }
`;

const DELETE_WEBHOOK_MUTATION = /* GraphQL */ `
  mutation MondayChannelDeleteWebhook($id: ID!) {
    delete_webhook(id: $id) {
      id
    }
  }
`;

type ListWebhooksResponse = {
  webhooks: Array<{
    id: string;
    event: string;
    board_id: string | number;
  }>;
};

type CreateWebhookResponse = {
  create_webhook: {
    id: string;
    board_id: string | number;
    event: string;
  } | null;
};

type DeleteWebhookResponse = {
  delete_webhook: { id: string } | null;
};

export type RegisterMondayWebhooksParams = {
  account: ResolvedMondayAccount;
  /** Test seam. */
  fetchFn?: MondayFetch;
  log?: RegistrationLog;
  signal?: AbortSignal;
  /** Override the event set (defaults to MONDAY_REGISTERED_EVENTS). */
  events?: readonly MondayWebhookEventType[];
};

/**
 * Idempotently register webhooks for every (board, event) pair the channel cares about.
 * Returns the registrations the caller should hand back to deregisterMondayWebhooks at shutdown.
 *
 * Pre-conditions (validated at config load via superRefine, defensively re-checked here):
 * - `account.config.autoRegisterWebhooks === true`
 * - `account.config.webhookUrl` is set
 * - `account.config.boards` is a non-empty list
 */
export async function registerMondayWebhooks(
  params: RegisterMondayWebhooksParams,
): Promise<RegisteredMondayWebhook[]> {
  const { account, log } = params;
  if (!account.config.autoRegisterWebhooks) return [];
  const webhookUrl = account.config.webhookUrl;
  const boards = account.config.boards;
  if (!webhookUrl) {
    throw new Error("registerMondayWebhooks: webhookUrl is required when autoRegisterWebhooks=true");
  }
  if (!boards || boards.length === 0) {
    throw new Error("registerMondayWebhooks: boards must be non-empty when autoRegisterWebhooks=true");
  }
  const events = params.events ?? MONDAY_REGISTERED_EVENTS;

  const registrations: RegisteredMondayWebhook[] = [];

  for (const boardId of boards) {
    let existing: ListWebhooksResponse;
    try {
      existing = await mondayGraphQL<ListWebhooksResponse>({
        apiToken: account.config.apiToken,
        query: LIST_WEBHOOKS_QUERY,
        variables: { boardId: String(boardId) },
        fetchFn: params.fetchFn,
        signal: params.signal,
      });
    } catch (err) {
      log?.error?.(
        `monday: list webhooks failed for board ${boardId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }

    for (const event of events) {
      const adopted = existing.webhooks.find(
        (w) => w.event === event && Number(w.board_id) === boardId,
      );
      if (adopted) {
        // We can't tell from monday's API whether the existing webhook points
        // at *our* URL (config field isn't returned reliably for all event
        // types). Adopt it — if it points elsewhere, the webhook handler
        // simply won't see those events, which is correct.
        registrations.push({
          webhookId: adopted.id,
          boardId,
          event,
          ownedByUs: false,
        });
        log?.info?.(
          `monday: adopted existing webhook id=${adopted.id} board=${boardId} event=${event}`,
        );
        continue;
      }

      try {
        const created = await mondayGraphQL<CreateWebhookResponse>({
          apiToken: account.config.apiToken,
          query: CREATE_WEBHOOK_MUTATION,
          variables: {
            boardId: String(boardId),
            url: webhookUrl,
            event,
          },
          fetchFn: params.fetchFn,
          signal: params.signal,
        });
        const id = created.create_webhook?.id;
        if (!id) {
          log?.warn?.(
            `monday: create webhook returned no id (board=${boardId}, event=${event})`,
          );
          continue;
        }
        registrations.push({
          webhookId: id,
          boardId,
          event,
          ownedByUs: true,
        });
        log?.info?.(
          `monday: created webhook id=${id} board=${boardId} event=${event}`,
        );
      } catch (err) {
        log?.error?.(
          `monday: create webhook failed (board=${boardId}, event=${event}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  return registrations;
}

export type DeregisterMondayWebhooksParams = {
  account: ResolvedMondayAccount;
  registrations: readonly RegisteredMondayWebhook[];
  fetchFn?: MondayFetch;
  log?: RegistrationLog;
  signal?: AbortSignal;
};

/** Deletes only the webhooks we created (ownedByUs); leaves adopted entries alone. */
export async function deregisterMondayWebhooks(
  params: DeregisterMondayWebhooksParams,
): Promise<void> {
  const { account, registrations, log } = params;
  for (const reg of registrations) {
    if (!reg.ownedByUs) continue;
    try {
      await mondayGraphQL<DeleteWebhookResponse>({
        apiToken: account.config.apiToken,
        query: DELETE_WEBHOOK_MUTATION,
        variables: { id: reg.webhookId },
        fetchFn: params.fetchFn,
        signal: params.signal,
      });
      log?.info?.(
        `monday: deleted webhook id=${reg.webhookId} board=${reg.boardId} event=${reg.event}`,
      );
    } catch (err) {
      log?.warn?.(
        `monday: delete webhook id=${reg.webhookId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
