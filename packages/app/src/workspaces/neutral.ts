import type { ServerCtx } from "@/runtime/server/runtime"
import { pathKey } from "@/workspaces/path-key"

/**
 * Neutral directory backing project-free ("free chat") sessions on a server:
 * it resolves to `Project.ID.global` (or has no persisted user project) and matches
 * the server's default neutral process directory.
 */
export function isNeutralDirectory(ctx: ServerCtx | undefined, directory: string | undefined): boolean {
  if (!ctx || !directory) return false

  const def = ctx.data.location.default().directory

  if (!def || pathKey(directory) !== pathKey(def)) return false

  const project = ctx.projects.forDirectory(directory)

  return !project || project.id === "global"
}
