import { CheckpointScopeId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as SqlClient from "effect/sql/SqlClient";

import { checkpointRefForScopeOrdinal } from "../orchestration-v2/CheckpointService.ts";

/** The newest chats are asked about. A file every one of them missed was not in the folder then. */
const MOST_CHATS = 150;

const below = (filePath: string, folder: string): boolean => {
  const base = folder.replace(/[\\/]+$/u, "");
  return filePath === base || filePath.startsWith(`${base}/`) || filePath.startsWith(`${base}\\`);
};

/**
 * The starts of the refs that hold the checkpoints of chats that reached an AI from this
 * DoeDesk: those of `project`, and those that worked in a folder one of `paths` lies in. A
 * checkpoint alone is no chat: a turn leaves one before it sends, and so does another home.
 */
export const checkpointsOfChatsThatRan = Effect.fn("privacy.checkpointsOfChatsThatRan")(function* (
  project: string,
  paths: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  // A turn that reached the AI has a provider turn; one from before those were kept has a
  // checkpoint that was recorded when it ended.
  const rows = yield* sql<{
    readonly threadId: string;
    readonly projectId: string;
    readonly scopeId: string | null;
    readonly cwd: string | null;
  }>`
    SELECT t.thread_id AS "threadId", t.project_id AS "projectId", s.scope_id AS "scopeId",
      json_extract(s.payload_json, '$.cwd') AS cwd
    FROM orchestration_v2_projection_threads t
    LEFT JOIN orchestration_v2_projection_checkpoint_scopes s ON s.thread_id = t.thread_id
    WHERE EXISTS (
        SELECT 1 FROM orchestration_v2_projection_provider_turns p WHERE p.thread_id = t.thread_id
      )
      OR EXISTS (
        SELECT 1 FROM orchestration_v2_projection_checkpoints c WHERE c.thread_id = t.thread_id
      )
    ORDER BY t.updated_at DESC
  `;
  const threads = new Set<string>();
  const prefixes = new Set<string>();
  for (const row of rows) {
    const here =
      row.projectId === project ||
      (row.cwd !== null && paths.some((filePath) => below(filePath, row.cwd as string)));
    if (!here || (!threads.has(row.threadId) && threads.size >= MOST_CHATS)) continue;
    threads.add(row.threadId);
    prefixes.add(`refs/t3/checkpoints/${Base64Url.encode(row.threadId)}/turn/`);
    if (row.scopeId === null) continue;
    const first = yield* checkpointRefForScopeOrdinal({
      scopeId: CheckpointScopeId.make(row.scopeId),
      ordinalWithinScope: 0,
    });
    prefixes.add(first.slice(0, -1));
  }
  return [...prefixes];
});
