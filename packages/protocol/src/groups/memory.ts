import { Schema } from "effect"
import { HttpApiEndpoint, OpenApi } from "effect/http-api"
import { InvalidRequestError } from "../errors.js"

const EXPERIMENTAL = "Experimental: may change without compatibility guarantees."

export const GlobalMemoryFileSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  exists: Schema.Boolean,
  content: Schema.String,
}).annotate({ identifier: "Memory.GlobalFile" })

export const MemoryWritePayload = Schema.Struct({
  name: Schema.String,
  content: Schema.String,
}).annotate({ identifier: "Memory.WritePayload" })

export type MemoryWritePayload = typeof MemoryWritePayload.Type

const annotations = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.memory.${identifier}`,
    summary,
    description: `${description} ${EXPERIMENTAL}`,
    transform: (operation) => ({ ...operation, tags: ["experimental"] }),
  })

/** Lives in the `server.experimental` group (see `groups/experimental.ts`). */
export const MemoryEndpoints = [
  HttpApiEndpoint.get("memory.list", "/api/experimental/memory", {
    success: Schema.Struct({ files: Schema.Array(GlobalMemoryFileSchema) }),
  }).annotateMerge(
    annotations(
      "list",
      "List global memory bank files",
      "Read user-wide persistent memory bank documents from the global config directory.",
    ),
  ),
  HttpApiEndpoint.put("memory.write", "/api/experimental/memory", {
    payload: MemoryWritePayload,
    success: Schema.Struct({ name: Schema.String, exists: Schema.Boolean }),
    error: [InvalidRequestError],
  }).annotateMerge(
    annotations(
      "write",
      "Write global memory bank file",
      "Create or update a reviewed user-wide persistent memory bank document in the global config directory.",
    ),
  ),
] as const
