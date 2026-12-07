import { OmniMemoryBank } from "@opencode/core/omni-memory-bank"
import { InvalidRequestError } from "@opencode/protocol/errors"
import type { MemoryWritePayload } from "@opencode/protocol/groups/memory"
import { Global } from "@opencode/util/global"
import { Effect } from "effect"

/** `memory.*` in the `server.experimental` group for user-wide persistent memory bank documents. */
export const makeMemory = Effect.gen(function* () {
  const global = yield* Global.Service

  return {
    list: () =>
      Effect.sync(() => {
        const directory = OmniMemoryBank.globalMemoryDirectory(global.config)
        const files = Object.keys(OmniMemoryBank.GLOBAL_TEMPLATES).map((name) => {
          const content = readGlobalDocument(directory, name)
          return {
            id: name,
            name,
            exists: content !== undefined,
            content: content ?? "",
          }
        })
        return { files }
      }),
    write: (payload: MemoryWritePayload) =>
      Effect.try({
        try: () => {
          const directory = OmniMemoryBank.globalMemoryDirectory(global.config)
          const filename = OmniMemoryBank.globalMemoryFilename(payload.name)
          OmniMemoryBank.writeMemoryFile(directory, filename, payload.content)
          return { name: filename, exists: true }
        },
        catch: (error) =>
          new InvalidRequestError({
            message: error instanceof Error ? error.message : String(error),
            kind: "memory",
            field: "name",
          }),
      }),
  }
})

function readGlobalDocument(directory: string, name: string) {
  try {
    return OmniMemoryBank.readMemoryFile(directory, name)
  } catch {
    return undefined
  }
}
