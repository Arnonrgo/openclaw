import { describe, expect, it } from "vitest";

import type { ResolvedMondayAccount } from "./accounts.js";
import {
  deregisterMondayWebhooks,
  registerMondayWebhooks,
} from "./webhook-registration.js";

function makeAccount(
  overrides: Partial<ResolvedMondayAccount["config"]> = {},
): ResolvedMondayAccount {
  return {
    accountId: "default",
    config: {
      identityMode: "user",
      apiToken: "tok",
      userId: "12345",
      autoRegisterWebhooks: true,
      webhookUrl: "https://oc.example.com/plugin/monday/default/webhook",
      boards: [777],
      ...overrides,
    } as ResolvedMondayAccount["config"],
  };
}

type Call = { query: string; variables: Record<string, unknown> };

function makeFetchStub(
  handler: (call: Call) => unknown,
): { fetchFn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as Call;
    calls.push(body);
    const data = handler(body);
    return new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetchFn, calls };
}

describe("registerMondayWebhooks", () => {
  it("returns [] and skips API calls when autoRegisterWebhooks is false", async () => {
    const { fetchFn, calls } = makeFetchStub(() => ({}));
    const account = makeAccount({ autoRegisterWebhooks: false });
    const regs = await registerMondayWebhooks({ account, fetchFn });
    expect(regs).toEqual([]);
    expect(calls.length).toBe(0);
  });

  it("creates a webhook for each (board, event) when none exist", async () => {
    let nextId = 100;
    const { fetchFn, calls } = makeFetchStub((call) => {
      if (call.query.includes("query MondayChannelListWebhooks")) {
        return { webhooks: [] };
      }
      if (call.query.includes("mutation MondayChannelCreateWebhook")) {
        const id = String(nextId++);
        return {
          create_webhook: {
            id,
            board_id: call.variables.boardId,
            event: call.variables.event,
          },
        };
      }
      throw new Error("unexpected call: " + call.query);
    });
    const account = makeAccount();
    const regs = await registerMondayWebhooks({ account, fetchFn });
    expect(regs.length).toBe(3);
    expect(regs.every((r) => r.ownedByUs)).toBe(true);
    expect(regs.map((r) => r.event).sort()).toEqual([
      "change_subscriber",
      "create_update",
      "edit_update",
    ]);
    // 1 list call + 3 create calls.
    expect(calls.length).toBe(4);
  });

  it("adopts existing webhooks rather than creating duplicates", async () => {
    const { fetchFn, calls } = makeFetchStub((call) => {
      if (call.query.includes("query MondayChannelListWebhooks")) {
        return {
          webhooks: [
            { id: "555", event: "create_update", board_id: 777 },
          ],
        };
      }
      if (call.query.includes("mutation MondayChannelCreateWebhook")) {
        return {
          create_webhook: {
            id: "888",
            board_id: call.variables.boardId,
            event: call.variables.event,
          },
        };
      }
      throw new Error("unexpected call: " + call.query);
    });
    const account = makeAccount();
    const regs = await registerMondayWebhooks({ account, fetchFn });
    expect(regs.length).toBe(3);
    const adopted = regs.find((r) => r.event === "create_update");
    expect(adopted?.webhookId).toBe("555");
    expect(adopted?.ownedByUs).toBe(false);
    // 1 list + 2 creates (the 3rd event was adopted).
    const creates = calls.filter((c) =>
      c.query.includes("mutation MondayChannelCreateWebhook"),
    );
    expect(creates.length).toBe(2);
  });

  it("logs and continues when listing webhooks for a board fails", async () => {
    const messages: string[] = [];
    const fetchFn: typeof fetch = async () =>
      new Response(JSON.stringify({ errors: [{ message: "denied" }] }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    const account = makeAccount({ boards: [1, 2] });
    const regs = await registerMondayWebhooks({
      account,
      fetchFn,
      log: { error: (m) => messages.push(m) },
    });
    expect(regs).toEqual([]);
    expect(messages.filter((m) => m.includes("list webhooks failed")).length).toBe(2);
  });

  it("rejects when autoRegisterWebhooks=true but webhookUrl is missing", async () => {
    const { fetchFn } = makeFetchStub(() => ({}));
    const account = makeAccount({ webhookUrl: undefined });
    await expect(
      registerMondayWebhooks({ account, fetchFn }),
    ).rejects.toThrow(/webhookUrl/);
  });

  it("rejects when autoRegisterWebhooks=true but boards is empty", async () => {
    const { fetchFn } = makeFetchStub(() => ({}));
    const account = makeAccount({ boards: [] });
    await expect(
      registerMondayWebhooks({ account, fetchFn }),
    ).rejects.toThrow(/boards/);
  });
});

describe("deregisterMondayWebhooks", () => {
  it("deletes only ownedByUs registrations", async () => {
    const { fetchFn, calls } = makeFetchStub((call) => {
      if (call.query.includes("mutation MondayChannelDeleteWebhook")) {
        return { delete_webhook: { id: String(call.variables.id) } };
      }
      throw new Error("unexpected call: " + call.query);
    });
    const account = makeAccount();
    await deregisterMondayWebhooks({
      account,
      fetchFn,
      registrations: [
        { webhookId: "100", boardId: 777, event: "create_update", ownedByUs: true },
        { webhookId: "200", boardId: 777, event: "edit_update", ownedByUs: false },
        { webhookId: "300", boardId: 777, event: "change_subscriber", ownedByUs: true },
      ],
    });
    const deleted = calls.map((c) => c.variables.id);
    expect(deleted).toEqual(["100", "300"]);
  });

  it("swallows delete errors with a warning so shutdown completes", async () => {
    const messages: string[] = [];
    const fetchFn: typeof fetch = async () =>
      new Response(JSON.stringify({ errors: [{ message: "gone" }] }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    const account = makeAccount();
    await deregisterMondayWebhooks({
      account,
      fetchFn,
      log: { warn: (m) => messages.push(m) },
      registrations: [
        { webhookId: "1", boardId: 1, event: "create_update", ownedByUs: true },
      ],
    });
    expect(messages.some((m) => m.includes("delete webhook id=1 failed"))).toBe(true);
  });
});
