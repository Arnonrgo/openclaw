/**
 * Outbound: post an update (text comment) to a monday item via mcli.
 *
 * Shells out to `mcli item post-update <itemId> --body -` and pipes the body
 * through stdin so multi-line agent replies don't need shell quoting.
 */

import { McliError, runMcli, type McliSpawn } from "./mcli-runner.js";

export type PostMondayItemUpdateParams = {
  itemId: string;
  body: string;
  apiToken: string;
  /** Defaults to "mcli" (PATH lookup). */
  mcliPath?: string;
  /** Optional parent update id, when replying to an existing post. */
  parentUpdateId?: string;
  signal?: AbortSignal;
  /** Test seam — wired through to runMcli. */
  spawnFn?: McliSpawn;
};

export type PostMondayItemUpdateResult = {
  /** monday's id for the created update post. */
  updateId: string;
  /** mcli's full JSON response object. */
  raw: unknown;
};

export async function postMondayItemUpdate(
  params: PostMondayItemUpdateParams,
): Promise<PostMondayItemUpdateResult> {
  if (!params.itemId) throw new TypeError("itemId is required");
  if (!params.body) throw new TypeError("body must not be empty");
  if (!params.apiToken) throw new TypeError("apiToken is required");

  const args: string[] = [
    "--json",
    "item",
    "post-update",
    params.itemId,
    "--body",
    "-",
  ];
  if (params.parentUpdateId) {
    args.push("--parent", params.parentUpdateId);
  }

  const result = await runMcli({
    binaryPath: params.mcliPath ?? "mcli",
    args,
    env: { MONDAY_API_TOKEN: params.apiToken },
    stdin: params.body,
    signal: params.signal,
    spawnFn: params.spawnFn,
  });

  if (result.exitCode !== 0) {
    throw new McliError(
      `mcli item post-update exited with code ${result.exitCode}: ${result.stderr.trim() || "(no stderr)"}`,
      result,
    );
  }

  let parsed: { id?: string; [k: string]: unknown };
  try {
    parsed = JSON.parse(result.stdout) as typeof parsed;
  } catch (err) {
    throw new McliError(
      `mcli item post-update returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      result,
    );
  }
  if (!parsed.id) {
    throw new McliError("mcli item post-update response missing id field", result);
  }
  return { updateId: parsed.id, raw: parsed };
}
