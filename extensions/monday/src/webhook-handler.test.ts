import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";

import { createMondayWebhookHandler } from "./webhook-handler.js";

function makeReq(
  method: string,
  body: string | undefined,
  opts: { headers?: Record<string, string>; url?: string } = {},
): IncomingMessage {
  const req = new EventEmitter() as IncomingMessage & { destroyed: boolean };
  req.method = method;
  req.headers = {
    "content-type": "application/json",
    "content-length": String(body ? Buffer.byteLength(body) : 0),
    ...opts.headers,
  };
  req.url = opts.url ?? "/plugin/monday/default/webhook";
  req.socket = { remoteAddress: "127.0.0.1" } as unknown as IncomingMessage["socket"];
  req.destroyed = false;
  req.destroy = ((_e?: Error) => {
    req.destroyed = true;
    return req;
  }) as IncomingMessage["destroy"];

  if (body !== undefined) {
    process.nextTick(() => {
      if (req.destroyed) return;
      req.emit("data", Buffer.from(body));
      req.emit("end");
    });
  }
  return req;
}

type CapturedRes = ServerResponse & {
  _status: number;
  _body: string;
  _headers: Record<string, string>;
};

function makeRes(): CapturedRes {
  const headers: Record<string, string> = {};
  const res = {
    _status: 0,
    _body: "",
    _headers: headers,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    getHeader(name: string): string | undefined {
      return headers[name.toLowerCase()];
    },
    writeHead(status: number, h?: Record<string, string>) {
      res._status = status;
      if (h) Object.assign(headers, h);
    },
    end(body?: string) {
      res._body = body ?? "";
    },
  } as unknown as CapturedRes;
  Object.defineProperty(res, "statusCode", {
    configurable: true,
    enumerable: true,
    get() {
      return res._status;
    },
    set(value: number) {
      res._status = value;
    },
  });
  return res;
}

async function settleNextTick() {
  // wait two microtask turns so that the req's nextTick data emit + handler's body read both run
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("createMondayWebhookHandler", () => {
  it("rejects non-POST methods", async () => {
    const handler = createMondayWebhookHandler();
    const req = makeReq("GET", undefined);
    const res = makeRes();
    await handler(req, res);
    expect(res._status).toBeGreaterThanOrEqual(400);
    expect(res._status).toBeLessThan(500);
  });

  it("echoes the challenge token on the verification handshake", async () => {
    const handler = createMondayWebhookHandler();
    const body = JSON.stringify({ challenge: "tok-abc-123" });
    const req = makeReq("POST", body);
    const res = makeRes();
    await handler(req, res);
    await settleNextTick();
    expect(res._status).toBe(200);
    expect(res._headers["content-type"]).toBe("application/json");
    expect(JSON.parse(res._body)).toEqual({ challenge: "tok-abc-123" });
  });

  it("delivers a valid event to the deliver callback", async () => {
    const deliver = vi.fn().mockResolvedValue(undefined);
    const handler = createMondayWebhookHandler({ deliver });
    const event = {
      type: "create_update",
      boardId: 12345,
      itemId: 67890,
      userId: 11111,
      textBody: "@bot please look at this",
    };
    const req = makeReq("POST", JSON.stringify({ event }));
    const res = makeRes();
    await handler(req, res);
    await settleNextTick();
    expect(res._status).toBe(200);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0]![0].event).toEqual(event);
  });

  it("returns 400 when payload is not an object", async () => {
    const handler = createMondayWebhookHandler();
    const req = makeReq("POST", JSON.stringify("hello"));
    const res = makeRes();
    await handler(req, res);
    await settleNextTick();
    expect(res._status).toBe(400);
  });

  it("returns 400 when event is missing", async () => {
    const handler = createMondayWebhookHandler();
    const req = makeReq("POST", JSON.stringify({ foo: "bar" }));
    const res = makeRes();
    await handler(req, res);
    await settleNextTick();
    expect(res._status).toBe(400);
  });

  describe("pathSecret gate", () => {
    const SECRET = "0123456789abcdef0123456789abcdef";

    it("401s when secret is configured but request has no ?s", async () => {
      const handler = createMondayWebhookHandler({ pathSecret: SECRET });
      const req = makeReq("POST", JSON.stringify({ challenge: "x" }), {
        url: "/plugin/monday/default/webhook",
      });
      const res = makeRes();
      await handler(req, res);
      await settleNextTick();
      expect(res._status).toBe(401);
    });

    it("401s when ?s mismatches", async () => {
      const handler = createMondayWebhookHandler({ pathSecret: SECRET });
      const req = makeReq("POST", JSON.stringify({ challenge: "x" }), {
        url: "/plugin/monday/default/webhook?s=wrong",
      });
      const res = makeRes();
      await handler(req, res);
      await settleNextTick();
      expect(res._status).toBe(401);
    });

    it("admits requests when ?s matches and runs the challenge handshake", async () => {
      const handler = createMondayWebhookHandler({ pathSecret: SECRET });
      const req = makeReq("POST", JSON.stringify({ challenge: "tok-9" }), {
        url: `/plugin/monday/default/webhook?s=${SECRET}`,
      });
      const res = makeRes();
      await handler(req, res);
      await settleNextTick();
      expect(res._status).toBe(200);
      expect(JSON.parse(res._body)).toEqual({ challenge: "tok-9" });
    });

    it("delivers events when ?s matches", async () => {
      const deliver = vi.fn().mockResolvedValue(undefined);
      const handler = createMondayWebhookHandler({ pathSecret: SECRET, deliver });
      const event = { type: "create_update", boardId: 1, itemId: 2 };
      const req = makeReq("POST", JSON.stringify({ event }), {
        url: `/plugin/monday/default/webhook?s=${SECRET}`,
      });
      const res = makeRes();
      await handler(req, res);
      await settleNextTick();
      expect(res._status).toBe(200);
      expect(deliver).toHaveBeenCalledTimes(1);
    });

    it("admits all requests when no secret is configured (back-compat)", async () => {
      const handler = createMondayWebhookHandler();
      const req = makeReq("POST", JSON.stringify({ challenge: "tok" }), {
        url: "/plugin/monday/default/webhook",
      });
      const res = makeRes();
      await handler(req, res);
      await settleNextTick();
      expect(res._status).toBe(200);
    });
  });

  it("logs but does not 5xx when deliver throws", async () => {
    const errors: string[] = [];
    const deliver = vi.fn().mockRejectedValue(new Error("downstream-blew-up"));
    const handler = createMondayWebhookHandler({
      deliver,
      log: { error: (msg) => errors.push(msg) },
    });
    const req = makeReq("POST", JSON.stringify({ event: { type: "create_update" } }));
    const res = makeRes();
    await handler(req, res);
    await settleNextTick();
    expect(res._status).toBe(200);
    expect(errors.some((m) => m.includes("downstream-blew-up"))).toBe(true);
  });
});
