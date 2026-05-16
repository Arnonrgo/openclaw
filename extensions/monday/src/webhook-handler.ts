import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  applyBasicWebhookRequestGuards,
  readJsonWebhookBodyOrReject,
} from "openclaw/plugin-sdk/webhook-request-guards";

// Per-request authenticity for monday webhooks (researched 2026-05-16):
//
// Monday does NOT HMAC-sign payloads for webhooks created via the UI or with
// personal API tokens — there is no signature header to verify. JWTs in the
// `Authorization` header are sent only for webhooks registered through a
// monday integration-app OAuth token. Sources:
//   - https://hookdeck.com/webhooks/platforms/guide-to-monday-webhooks-features-and-best-practices
//   - https://monday-client.readthedocs.io/en/latest/webhooks.html
//
// Since this channel uses personal API tokens, we have no per-event signature
// available. The defense is URL secrecy: the operator can configure
// `webhookPathSecret`, the channel includes it in the public webhookUrl as
// `?s=<secret>`, and this handler 401s requests that lack/mismatch it. The
// challenge handshake (`{challenge: ...}` echo) only verifies endpoint
// ownership at registration — it does not authenticate later requests.
//
// TODO (extensions/monday/TODO.md): re-check monday's webhook docs
// periodically. If/when monday adds HMAC for personal-token webhooks, switch
// from path-secret to signature verification.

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
  // Optional shared secret. When set, requests must arrive with `?s=<secret>`
  // matching exactly; otherwise the handler returns 401 before parsing the
  // body. The challenge handshake is also gated — monday will hit it once at
  // registration time using the registered URL (which includes the secret).
  pathSecret?: string;
};

const MAX_BODY_BYTES = 1024 * 1024; // 1MB
const BODY_TIMEOUT_MS = 30_000;

export function createMondayWebhookHandler(
  params: CreateMondayWebhookHandlerParams = {},
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  const log = params.log;
  const pathSecret = params.pathSecret;

  return async (req, res) => {
    if (pathSecret && !hasMatchingPathSecret(req, pathSecret)) {
      log?.warn?.(
        `monday webhook: rejecting request with missing/invalid path secret (url=${req.url ?? "?"})`,
      );
      res.statusCode = 401;
      res.end();
      return true;
    }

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

function hasMatchingPathSecret(req: IncomingMessage, expected: string): boolean {
  const rawUrl = req.url;
  if (!rawUrl) return false;
  // Use a base because req.url is path+query without a host.
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, "http://internal");
  } catch {
    return false;
  }
  const provided = parsed.searchParams.get("s");
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
