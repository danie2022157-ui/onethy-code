import type { SessionInfo } from "@opencode/client/promise"
import type { ServerCtx } from "@/runtime/server/runtime"
import type { Project } from "@/runtime/server/types"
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

export function isNeutralProject(
  ctx: ServerCtx | undefined,
  project: Pick<Project, "id" | "worktree"> | undefined,
): boolean {
  if (!project || !project.worktree || project.id === "global") return true

  return isNeutralDirectory(ctx, project.worktree)
}

export function isNeutralSession(
  ctx: ServerCtx | undefined,
  session: Pick<SessionInfo, "projectID" | "location">,
): boolean {
  if (session.projectID === "global") return true

  const dir = session.location.directory
  if (!dir || isNeutralDirectory(ctx, dir)) return true

  return ctx?.projects.forDirectory(dir)?.id === "global"
}
