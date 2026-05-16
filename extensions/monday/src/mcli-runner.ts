/**
 * Thin shell-out wrapper around the mcli binary.
 *
 * The channel uses mcli as the monday SDK for outbound operations (posting
 * replies in v0; webhook auto-registration to follow). This helper centralises
 * spawning, env-var injection, stdin piping, and timeout/abort handling so
 * call sites stay declarative and test-friendly.
 */

import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";

export type McliSpawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export type RunMcliParams = {
  /** Path to the mcli binary; "mcli" relies on PATH lookup. */
  binaryPath: string;
  args: readonly string[];
  /** Extra env vars layered over the inherited process env. Use this for MONDAY_API_TOKEN. */
  env?: Record<string, string>;
  /** Optional stdin payload. Useful for `--body -` to avoid shell quoting. */
  stdin?: string;
  /** Default 30s. Set to 0 to disable. */
  timeoutMs?: number;
  /** Optional abort signal for cooperative shutdown. */
  signal?: AbortSignal;
  /** Test seam. Defaults to node:child_process.spawn. */
  spawnFn?: McliSpawn;
};

export type McliResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 1 << 20; // 1MB cap on captured stdout/stderr

export class McliError extends Error {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  constructor(message: string, params: { exitCode: number; stdout: string; stderr: string }) {
    super(message);
    this.name = "McliError";
    this.exitCode = params.exitCode;
    this.stdout = params.stdout;
    this.stderr = params.stderr;
  }
}

export async function runMcli(params: RunMcliParams): Promise<McliResult> {
  const spawnFn = params.spawnFn ?? spawn;
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const child = spawnFn(params.binaryPath, params.args, {
    env: { ...process.env, ...(params.env ?? {}) },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let truncated = false;

  child.stdout?.on("data", (chunk: Buffer) => {
    if (stdoutBytes + chunk.length > MAX_OUTPUT_BYTES) {
      truncated = true;
      return;
    }
    stdoutBytes += chunk.length;
    stdoutChunks.push(chunk);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    if (stderrBytes + chunk.length > MAX_OUTPUT_BYTES) {
      truncated = true;
      return;
    }
    stderrBytes += chunk.length;
    stderrChunks.push(chunk);
  });

  if (params.stdin !== undefined && child.stdin) {
    child.stdin.end(params.stdin);
  } else {
    child.stdin?.end();
  }

  let timeoutHandle: NodeJS.Timeout | undefined;
  let abortHandler: (() => void) | undefined;
  let timedOut = false;
  let aborted = false;

  if (timeoutMs > 0) {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
  }
  if (params.signal) {
    if (params.signal.aborted) {
      aborted = true;
      child.kill("SIGTERM");
    } else {
      abortHandler = () => {
        aborted = true;
        child.kill("SIGTERM");
      };
      params.signal.addEventListener("abort", abortHandler, { once: true });
    }
  }

  const exitCode: number = await new Promise((resolve, reject) => {
    child.on("error", (err) => reject(err));
    child.on("close", (code) => resolve(code ?? -1));
  }).finally(() => {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    if (params.signal && abortHandler) params.signal.removeEventListener("abort", abortHandler);
  });

  const stdout = Buffer.concat(stdoutChunks).toString("utf8");
  const stderr = Buffer.concat(stderrChunks).toString("utf8");

  if (timedOut) {
    throw new McliError(
      `mcli timed out after ${timeoutMs}ms (args=${params.args.join(" ")})`,
      { exitCode, stdout, stderr },
    );
  }
  if (aborted) {
    throw new McliError(`mcli aborted (args=${params.args.join(" ")})`, {
      exitCode,
      stdout,
      stderr,
    });
  }
  if (truncated) {
    throw new McliError(`mcli output exceeded ${MAX_OUTPUT_BYTES} bytes`, {
      exitCode,
      stdout,
      stderr,
    });
  }
  return { exitCode, stdout, stderr };
}
