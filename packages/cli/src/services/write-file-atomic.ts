import path from "node:path"
import { Effect, FileSystem, Schedule } from "effect"

const WINDOWS_RENAME_ERRORS = new Set(["EPERM", "EBUSY", "EACCES"])

function errorCode(cause: unknown): string | undefined {
  if (typeof cause !== "object" || cause === null) return undefined

  if ("code" in cause && typeof cause.code === "string") return cause.code

  if ("cause" in cause) return errorCode(cause.cause)

  return undefined
}

function isWindowsLockError(cause: unknown) {
  const code = errorCode(cause)
  return code !== undefined && WINDOWS_RENAME_ERRORS.has(code)
}

/**
 * Atomically writes `content` to `target` via a sibling temp file, retrying transient Windows
 * `EPERM`/`EBUSY`/`EACCES` rename locks and falling back to an in-place write when a concurrent
 * reader holds the destination without delete sharing.
 */
export const writeFileAtomic = Effect.fnUntraced(function* (
  target: string,
  temp: string,
  content: string,
  options?: { readonly mode?: number },
) {
  const fs = yield* FileSystem.FileSystem
  const mode = options?.mode ?? 0o600
  const retrySchedule = Schedule.spaced("25 millis")

  yield* fs.makeDirectory(path.dirname(target), { recursive: true })
  yield* fs.writeFileString(temp, content, { mode })

  const rename = fs.rename(temp, target).pipe(Effect.retry({ times: 40, schedule: retrySchedule }))

  yield* rename.pipe(
    Effect.catchIf(
      (cause) => process.platform === "win32" && isWindowsLockError(cause),
      () =>
        fs
          .writeFileString(target, content, { mode })
          .pipe(Effect.retry({ times: 10, schedule: retrySchedule }), Effect.andThen(fs.remove(temp).pipe(Effect.ignore))),
    ),
    Effect.onError(() => fs.remove(temp).pipe(Effect.ignore)),
  )
})
