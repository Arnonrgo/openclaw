import type { IncomingMessage, ServerResponse } from "node:http";
import {
  applyBasicWebhookRequestGuards,
  readJsonWebhookBodyOrReject,
} from "openclaw/plugin-sdk/webhook-request-guards";

export type WebhookLog = {
  info?: (message: string) => void;
  warn?: (message: string) => void;
  error?: (message: string) => void;
};

export type MondayWebhookEvent = {
  type?: string;
  boardId?: number | string;
  itemId?: number | string;
  pulseId?: number | string;
  userId?: number | string;
  columnId?: string;
  value?: unknown;
  textBody?: string;
  [key: string]: unknown;
};

export type MondayWebhookBody = {
  challenge?: string;
  event?: MondayWebhookEvent;
};

export type MondayInboundDelivery = (params: {
  event: MondayWebhookEvent;
  raw: MondayWebhookBody;
}) => Promise<void>;

export type CreateMondayWebhookHandlerParams = {
  deliver?: MondayInboundDelivery;
  log?: WebhookLog;
};

const MAX_BODY_BYTES = 1024 * 1024; // 1MB
const BODY_TIMEOUT_MS = 30_000;

export function createMondayWebhookHandler(
  params: CreateMondayWebhookHandlerParams = {},
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  const log = params.log;

  return async (req, res) => {
    const guarded = applyBasicWebhookRequestGuards({
      req,
      res,
      allowMethods: ["POST"],
      requireJsonContentType: true,
    });
    if (!guarded) {
      return true;
    }

    const bodyResult = await readJsonWebhookBodyOrReject({
      req,
      res,
      maxBytes: MAX_BODY_BYTES,
      timeoutMs: BODY_TIMEOUT_MS,
    });
    if (!bodyResult.ok) {
      return true;
    }

    const body = bodyResult.value;
    if (!isPlainObject(body)) {
      log?.warn?.("monday webhook: payload was not a JSON object");
      res.statusCode = 400;
      res.end();
      return true;
    }

    const parsed = body as MondayWebhookBody;

    // Monday's challenge handshake: respond with the same token to verify the endpoint.
    if (typeof parsed.challenge === "string") {
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ challenge: parsed.challenge }));
      log?.info?.("monday webhook: challenge handshake completed");
      return true;
    }

    if (!parsed.event || !isPlainObject(parsed.event)) {
      log?.warn?.("monday webhook: missing event payload");
      res.statusCode = 400;
      res.end();
      return true;
    }

    const event = parsed.event;
    log?.info?.(
      `monday webhook: event type=${event.type ?? "<unknown>"} board=${event.boardId ?? "?"} item=${event.itemId ?? event.pulseId ?? "?"}`,
    );

    if (params.deliver) {
      try {
        await params.deliver({ event, raw: parsed });
      } catch (err) {
        log?.error?.(
          `monday webhook: deliver failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    res.statusCode = 200;
    res.end();
    return true;
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
