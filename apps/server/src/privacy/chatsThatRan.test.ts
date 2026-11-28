import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { CheckpointScopeId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { checkpointRefForScopeOrdinal } from "../orchestration-v2/CheckpointService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { checkpointsOfChatsThatRan } from "./chatsThatRan.ts";

const AT = "2026-11-01T09:00:00.000Z";

/** A chat as the projections hold it: its folder, and whether a turn of it reached the AI. */
const addChat = Effect.fn("test.addChat")(function* (
  id: string,
  options: { readonly project: string; readonly cwd: string; readonly sent: boolean },
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
    thread_id: id,
    project_id: options.project,
    title: id,
    default_provider: "codex",
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_at: AT,
    updated_at: AT,
    payload_json: "{}",
  })}`;
  // A turn gets its scope, and its first checkpoint in Git, before anything is sent.
  yield* sql`INSERT INTO orchestration_v2_projection_checkpoint_scopes ${sql.insert({
    scope_id: `scope:${id}`,
    thread_id: id,
    node_id: `node:${id}`,
    kind: "root_run",
    ordinal_within_parent: 0,
    advances_app_run_count: 1,
    created_at: AT,
    payload_json: JSON.stringify({ cwd: options.cwd }),
  })}`;
  if (!options.sent) return;
  yield* sql`INSERT INTO orchestration_v2_projection_provider_turns ${sql.insert({
    provider_turn_id: `turn:${id}`,
    thread_id: id,
    provider_thread_id: `provider:${id}`,
    node_id: `node:${id}`,
    ordinal: 0,
    status: "completed",
    payload_json: "{}",
  })}`;
});

const refsOf = Effect.fn("test.refsOf")(function* (id: string) {
  const first = yield* checkpointRefForScopeOrdinal({
    scopeId: CheckpointScopeId.make(`scope:${id}`),
    ordinalWithinScope: 0,
  });
  return [`refs/t3/checkpoints/${Base64Url.encode(id)}/turn/`, first.slice(0, -1)];
});

it.effect("counts the chats that sent something, here or in a folder the file lies in", () =>
  Effect.gen(function* () {
    const file = "/work/clients/contracts/lease.pdf";
    // Nothing was ever sent from this folder: a draft is not in the projections at all, and a
    // turn that was stopped before it started has a scope and no provider turn.
    yield* addChat("stopped", { project: "clients", cwd: "/work/clients", sent: false });
    expect(yield* checkpointsOfChatsThatRan("clients", [file])).toEqual([]);

    yield* addChat("ran", { project: "clients", cwd: "/work/clients", sent: true });
    // Another folder's chat that worked above the file could open it too; one beside it could not.
    yield* addChat("above", { project: "work", cwd: "/work", sent: true });
    yield* addChat("beside", { project: "suppliers", cwd: "/work/suppliers", sent: true });
    expect((yield* checkpointsOfChatsThatRan("clients", [file])).toSorted()).toEqual(
      [...(yield* refsOf("ran")), ...(yield* refsOf("above"))].toSorted(),
    );
  }).pipe(Effect.provide(Layer.mergeAll(Sqlite.layerMemory, NodeCrypto.layer))),
);
