import { EventEmitter } from "node:events";
import { Writable } from "node:stream";

import { describe, expect, it } from "vitest";

import { McliError } from "./mcli-runner.js";
import { postMondayItemUpdate } from "./post-update.js";

type FakeChild = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: Writable;
  kill: () => boolean;
  killed: boolean;
};

function makeFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const sink: Buffer[] = [];
  child.stdin = new Writable({
    write(chunk, _enc, cb) {
      sink.push(Buffer.from(chunk));
      cb();
    },
  });
  (child.stdin as Writable & { __captured: Buffer[] }).__captured = sink;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  return child;
}

describe("postMondayItemUpdate", () => {
  it("invokes mcli with the right args and returns the parsed updateId", async () => {
    const child = makeFakeChild();
    let capturedBinary = "";
    let capturedArgs: readonly string[] = [];
    let capturedEnv: NodeJS.ProcessEnv | undefined;

    const promise = postMondayItemUpdate({
      itemId: "12345",
      body: "agent reply",
      apiToken: "tok-abc",
      spawnFn: ((bin, args, opts) => {
        capturedBinary = bin;
        capturedArgs = args;
        capturedEnv = (opts as { env?: NodeJS.ProcessEnv }).env;
        return child;
      }) as never,
    });

    setImmediate(() => {
      child.stdout.emit(
        "data",
        Buffer.from('{"id":"99","body":"<p>x</p>","text_body":"x","created_at":"t"}'),
      );
      child.emit("close", 0);
    });

    const result = await promise;
    expect(capturedBinary).toBe("mcli");
    expect(capturedArgs).toEqual([
      "--json",
      "item",
      "post-update",
      "12345",
      "--body",
      "-",
    ]);
    expect(capturedEnv?.MONDAY_API_TOKEN).toBe("tok-abc");
    expect(result.updateId).toBe("99");
    const piped = Buffer.concat(
      (child.stdin as Writable & { __captured: Buffer[] }).__captured,
    ).toString("utf8");
    expect(piped).toBe("agent reply");
  });

  it("appends --parent when parentUpdateId is supplied", async () => {
    const child = makeFakeChild();
    let capturedArgs: readonly string[] = [];
    const promise = postMondayItemUpdate({
      itemId: "12345",
      body: "thread reply",
      apiToken: "tok",
      parentUpdateId: "555",
      spawnFn: ((_b, args, _o) => {
        capturedArgs = args;
        return child;
      }) as never,
    });
    setImmediate(() => {
      child.stdout.emit("data", Buffer.from('{"id":"100"}'));
      child.emit("close", 0);
    });
    await promise;
    expect(capturedArgs).toContain("--parent");
    expect(capturedArgs).toContain("555");
  });

  it("uses configured mcliPath instead of PATH lookup", async () => {
    const child = makeFakeChild();
    let capturedBinary = "";
    const promise = postMondayItemUpdate({
      itemId: "12345",
      body: "x",
      apiToken: "tok",
      mcliPath: "/opt/mcli/bin/mcli",
      spawnFn: ((bin, _args, _opts) => {
        capturedBinary = bin;
        return child;
      }) as never,
    });
    setImmediate(() => {
      child.stdout.emit("data", Buffer.from('{"id":"1"}'));
      child.emit("close", 0);
    });
    await promise;
    expect(capturedBinary).toBe("/opt/mcli/bin/mcli");
  });

  it("throws McliError on non-zero exit", async () => {
    const child = makeFakeChild();
    const promise = postMondayItemUpdate({
      itemId: "12345",
      body: "x",
      apiToken: "tok",
      spawnFn: (() => child) as never,
    });
    setImmediate(() => {
      child.stderr.emit("data", Buffer.from("AUTH: bad token"));
      child.emit("close", 1);
    });
    await expect(promise).rejects.toBeInstanceOf(McliError);
  });

  it("throws on invalid JSON output", async () => {
    const child = makeFakeChild();
    const promise = postMondayItemUpdate({
      itemId: "12345",
      body: "x",
      apiToken: "tok",
      spawnFn: (() => child) as never,
    });
    setImmediate(() => {
      child.stdout.emit("data", Buffer.from("not json"));
      child.emit("close", 0);
    });
    await expect(promise).rejects.toBeInstanceOf(McliError);
  });

  it("throws when response is missing id", async () => {
    const child = makeFakeChild();
    const promise = postMondayItemUpdate({
      itemId: "12345",
      body: "x",
      apiToken: "tok",
      spawnFn: (() => child) as never,
    });
    setImmediate(() => {
      child.stdout.emit("data", Buffer.from('{"body":"<p>x</p>"}'));
      child.emit("close", 0);
    });
    await expect(promise).rejects.toBeInstanceOf(McliError);
  });

  it("rejects empty body before spawning", async () => {
    let spawned = false;
    await expect(
      postMondayItemUpdate({
        itemId: "12345",
        body: "",
        apiToken: "tok",
        spawnFn: (() => {
          spawned = true;
          return makeFakeChild();
        }) as never,
      }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(spawned).toBe(false);
  });
});
