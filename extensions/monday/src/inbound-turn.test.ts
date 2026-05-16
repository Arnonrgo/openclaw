import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ResolvedMondayAccount } from "./accounts.js";
import { dispatchMondayInboundTurn } from "./inbound-turn.js";
import { setMondayRuntime } from "./runtime.js";

function makeAccount(): ResolvedMondayAccount {
  return {
    accountId: "default",
    config: {
      identityMode: "user",
      apiToken: "tok",
      userId: "12345",
    },
  };
}

type FakeRuntime = ReturnType<typeof makeFakeRuntime>;

function makeFakeRuntime() {
  const run = vi.fn().mockResolvedValue(undefined);
  const buildContext = vi.fn().mockImplementation((args) => ({ __ctx: args }));
  const resolveStorePath = vi.fn().mockReturnValue("/tmp/monday-sessions");
  const recordInboundSession = vi.fn();
  const dispatchReply = vi.fn();
  const resolveAgentRoute = vi.fn().mockReturnValue({
    agentId: "agent-1",
    sessionKey: "route-session-key",
  });
  const currentCfg = vi.fn().mockReturnValue({});

  // Minimum surface dispatchMondayInboundTurn touches.
  return {
    run,
    buildContext,
    resolveStorePath,
    recordInboundSession,
    dispatchReply,
    resolveAgentRoute,
    currentCfg,
    asPluginRuntime: {
      config: {
        current: currentCfg,
      },
      channel: {
        routing: { resolveAgentRoute },
        turn: { run, buildContext },
        session: { resolveStorePath, recordInboundSession },
        reply: { dispatchReplyWithBufferedBlockDispatcher: dispatchReply },
      },
    } as unknown as Parameters<typeof setMondayRuntime>[0],
  };
}

let rt: FakeRuntime;

beforeEach(() => {
  rt = makeFakeRuntime();
  setMondayRuntime(rt.asPluginRuntime);
});

describe("dispatchMondayInboundTurn", () => {
  it("returns missing-item-id when neither itemId nor pulseId is present", async () => {
    const result = await dispatchMondayInboundTurn({
      account: makeAccount(),
      event: { type: "create_update", textBody: "hi" },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("missing-item-id");
    expect(rt.run).not.toHaveBeenCalled();
  });

  it("returns missing-text-body when textBody is empty", async () => {
    const result = await dispatchMondayInboundTurn({
      account: makeAccount(),
      event: { type: "create_update", itemId: 42 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("missing-text-body");
  });

  it("invokes channel.turn.run for a well-formed event", async () => {
    const result = await dispatchMondayInboundTurn({
      account: makeAccount(),
      event: {
        type: "create_update",
        boardId: 1,
        itemId: 42,
        userId: 12345,
        textBody: "@[me](user:12345) please look",
      },
    });
    expect(result).toEqual({ ok: true });
    expect(rt.run).toHaveBeenCalledTimes(1);

    // Inspect the adapter the runner received to confirm the ingest+resolveTurn
    // wiring produced sensible context.
    const callArgs = rt.run.mock.calls[0]![0] as {
      channel: string;
      accountId: string;
      adapter: {
        ingest: (e: unknown) => { id: string; rawText: string };
        resolveTurn: (input: { rawText: string; timestamp: number; textForCommands: string; textForAgent: string }) => unknown;
      };
    };
    expect(callArgs.channel).toBe("monday");
    expect(callArgs.accountId).toBe("default");

    const ingested = callArgs.adapter.ingest({
      type: "create_update",
      itemId: 42,
      userId: 12345,
      textBody: "@[me](user:12345) please look",
    });
    expect(ingested.id).toMatch(/^default:42:12345:\d+$/);
    expect(ingested.rawText).toBe("@[me](user:12345) please look");

    callArgs.adapter.resolveTurn({
      rawText: ingested.rawText,
      timestamp: 1,
      textForAgent: ingested.rawText,
      textForCommands: ingested.rawText,
    });
    expect(rt.buildContext).toHaveBeenCalledTimes(1);
    const ctx = rt.buildContext.mock.calls[0]![0];
    expect(ctx.channel).toBe("monday");
    expect(ctx.from).toBe("monday:user:12345");
    expect(ctx.conversation.id).toBe("42");
    expect(ctx.reply.to).toBe("monday:item:42");
    expect(ctx.extra.BoardId).toBe(1);
  });

  it("uses pulseId as a fallback when itemId is absent", async () => {
    const result = await dispatchMondayInboundTurn({
      account: makeAccount(),
      event: {
        type: "create_update",
        pulseId: 999,
        userId: 12345,
        textBody: "hi",
      },
    });
    expect(result.ok).toBe(true);
    expect(rt.run).toHaveBeenCalledTimes(1);
  });
});
