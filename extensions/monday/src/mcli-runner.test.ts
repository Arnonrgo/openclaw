import { EventEmitter } from "node:events";
import { Writable } from "node:stream";

import { describe, expect, it } from "vitest";

import { McliError, runMcli, type McliSpawn } from "./mcli-runner.js";

type FakeChild = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: Writable;
  kill: (signal?: string) => boolean;
  killed: boolean;
};

function makeFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  // A null-sink stdin so we can capture writes if a test wants to.
  const sink: Buffer[] = [];
  child.stdin = new Writable({
    write(chunk, _enc, cb) {
      sink.push(Buffer.from(chunk));
      cb();
    },
  });
  (child.stdin as Writable & { __captured: Buffer[] }).__captured = sink;
  child.killed = false;
  child.kill = (_signal?: string) => {
    child.killed = true;
    return true;
  };
  return child;
}

function makeSpawnFn(child: FakeChild): McliSpawn {
  return ((_cmd, _args, _opts) => child) as unknown as McliSpawn;
}

describe("runMcli", () => {
  it("captures stdout and stderr and resolves with exit code 0", async () => {
    const child = makeFakeChild();
    const promise = runMcli({
      binaryPath: "mcli",
      args: ["--json", "version"],
      spawnFn: makeSpawnFn(child),
      timeoutMs: 0,
    });

    setImmediate(() => {
      child.stdout.emit("data", Buffer.from("hello"));
      child.stderr.emit("data", Buffer.from("warn"));
      child.emit("close", 0);
    });

    const result = await promise;
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("hello");
    expect(result.stderr).toBe("warn");
  });

  it("pipes stdin through to the child", async () => {
    const child = makeFakeChild();
    const promise = runMcli({
      binaryPath: "mcli",
      args: ["item", "post-update", "1", "--body", "-"],
      stdin: "agent reply text",
      spawnFn: makeSpawnFn(child),
      timeoutMs: 0,
    });

    setImmediate(() => {
      child.emit("close", 0);
    });

    await promise;
    const captured = (child.stdin as Writable & { __captured: Buffer[] }).__captured;
    expect(Buffer.concat(captured).toString("utf8")).toBe("agent reply text");
  });

  it("throws McliError with timed-out message when the timeout fires", async () => {
    const child = makeFakeChild();
    const promise = runMcli({
      binaryPath: "mcli",
      args: ["sleep", "forever"],
      spawnFn: makeSpawnFn(child),
      timeoutMs: 5,
    });

    // Simulate the kernel signalling close after our SIGKILL.
    setTimeout(() => {
      child.emit("close", 137);
    }, 20);

    await expect(promise).rejects.toBeInstanceOf(McliError);
    expect(child.killed).toBe(true);
  });

  it("throws when AbortSignal aborts before close", async () => {
    const child = makeFakeChild();
    const ac = new AbortController();
    const promise = runMcli({
      binaryPath: "mcli",
      args: ["watch"],
      signal: ac.signal,
      spawnFn: makeSpawnFn(child),
      timeoutMs: 0,
    });

    setImmediate(() => {
      ac.abort();
      child.emit("close", 143);
    });

    await expect(promise).rejects.toBeInstanceOf(McliError);
    expect(child.killed).toBe(true);
  });
});
