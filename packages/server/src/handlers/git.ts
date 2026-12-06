import { GitManager } from "@opencode/core/git-manager"
import { ConflictError, InvalidRequestError, ServiceUnavailableError } from "@opencode/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { mkdir, readdir, stat } from "node:fs/promises"
import os from "os"
import path from "path"
import { Api } from "../api"
import { response } from "../location"

function mapGitError(error: GitManager.OperationError) {
  if (error.kind === "conflict") {
    return new ConflictError({ message: error.message })
  }
  if (error.kind === "invalid" || error.kind === "not-repo") {
    return new InvalidRequestError({ message: error.message, kind: error.kind })
  }
  return new ServiceUnavailableError({ service: "git", message: error.message })
}

function handleGit<A>(run: (git: GitManager.Interface) => Effect.Effect<A, GitManager.OperationError>) {
  return response(
    Effect.gen(function* () {
      const git = yield* GitManager.Service
      return yield* run(git).pipe(Effect.mapError(mapGitError))
    }),
  )
}

export const GitHandler = HttpApiBuilder.group(Api, "server.git", (handlers) =>
  Effect.succeed(
    handlers
      .handle("git.summary", () => handleGit((git) => git.summary()))
      .handle("git.diff", (ctx) =>
        handleGit((git) =>
          git.fileDiff({
            path: ctx.query.path,
            staged: ctx.query.staged === "true",
            context: ctx.query.context,
          }),
        ),
      )
      .handle("git.log", (ctx) =>
        handleGit((git) =>
          git.log({
            limit: ctx.query.limit,
            skip: ctx.query.skip,
            branch: ctx.query.branch,
            search: ctx.query.search,
            path: ctx.query.path,
          }),
        ),
      )
      .handle("git.commit.get", (ctx) => handleGit((git) => git.commitDetail({ hash: ctx.query.hash })))
      .handle("git.branches", () => handleGit((git) => git.branches()))
      .handle("git.stashes", () => handleGit((git) => git.stashes()))
      .handle("git.remotes", () => handleGit((git) => git.remotes()))
      .handle("git.stage", (ctx) => handleGit((git) => git.stage(ctx.payload)))
      .handle("git.unstage", (ctx) => handleGit((git) => git.unstage(ctx.payload)))
      .handle("git.discard", (ctx) => handleGit((git) => git.discard(ctx.payload)))
      .handle("git.commit.create", (ctx) => handleGit((git) => git.commit(ctx.payload)))
      .handle("git.commit.undo", () => handleGit((git) => git.undoLastCommit()))
      .handle("git.fetch", (ctx) => handleGit((git) => git.fetch(ctx.payload)))
      .handle("git.pull", (ctx) => handleGit((git) => git.pull(ctx.payload)))
      .handle("git.push", (ctx) => handleGit((git) => git.push(ctx.payload)))
      .handle("git.branch.checkout", (ctx) => handleGit((git) => git.checkoutBranch(ctx.payload)))
      .handle("git.branch.delete", (ctx) => handleGit((git) => git.deleteBranch(ctx.payload)))
      .handle("git.branch.rename", (ctx) => handleGit((git) => git.renameBranch(ctx.payload)))
      .handle("git.branch.merge", (ctx) => handleGit((git) => git.mergeBranch(ctx.payload)))
      .handle("git.stash.save", (ctx) => handleGit((git) => git.stashSave(ctx.payload)))
      .handle("git.stash.apply", (ctx) => handleGit((git) => git.stashApply(ctx.payload)))
      .handle("git.stash.pop", (ctx) => handleGit((git) => git.stashPop(ctx.payload)))
      .handle("git.stash.drop", (ctx) => handleGit((git) => git.stashDrop(ctx.payload)))
      .handle("git.remote.add", (ctx) => handleGit((git) => git.remoteAdd(ctx.payload)))
      .handle("git.remote.remove", (ctx) => handleGit((git) => git.remoteRemove(ctx.payload)))
      .handle("git.clone", (ctx) =>
        response(
          Effect.tryPromise({
            try: () => cloneRepository(ctx.payload),
            catch: (error) => {
              if (error instanceof ConflictError || error instanceof InvalidRequestError) return error
              return new InvalidRequestError({
                kind: "invalid",
                message: error instanceof Error ? error.message : String(error),
              })
            },
          }),
        ),
      ),
  ),
)

function expandHomeDir(input: string) {
  if (input === "~") return os.homedir()
  if (input.startsWith("~/") || input.startsWith("~\\")) return path.join(os.homedir(), input.slice(2))
  return input
}

function inferRepoFolderName(url: string, explicit?: string) {
  const custom = explicit?.trim()
  if (custom) {
    if (custom === "." || custom === ".." || /[/\\]/.test(custom)) {
      throw new InvalidRequestError({ kind: "invalid", message: "Invalid destination folder name" })
    }
    return custom
  }
  const cleaned = url.replace(/\/+$/, "").split(/[/:]/).pop()?.replace(/\.git$/i, "") ?? ""
  if (!cleaned || cleaned === "." || cleaned === ".." || /[/\\]/.test(cleaned)) {
    throw new InvalidRequestError({ kind: "invalid", message: "Could not infer folder name from repository URL" })
  }
  return cleaned
}

async function cloneRepository(input: { url: string; parentDir: string; name?: string }) {
  const url = input.url.trim()
  if (!url || url.startsWith("-")) {
    throw new InvalidRequestError({ kind: "invalid", message: "Valid repository URL is required" })
  }
  const parentRaw = input.parentDir.trim()
  if (!parentRaw) {
    throw new InvalidRequestError({ kind: "invalid", message: "Parent directory is required" })
  }
  const parentDir = path.resolve(expandHomeDir(parentRaw))
  const folderName = inferRepoFolderName(url, input.name)
  const targetDir = path.join(parentDir, folderName)

  await mkdir(parentDir, { recursive: true })
  const existing = await stat(targetDir).catch(() => undefined)
  if (existing) {
    if (!existing.isDirectory()) {
      throw new ConflictError({ message: `Destination exists and is not a directory: ${targetDir}` })
    }
    const entries = await readdir(targetDir)
    if (entries.length > 0) {
      throw new ConflictError({ message: `Destination directory is not empty: ${targetDir}` })
    }
  }

  const proc = Bun.spawn(["git", "clone", "--", url, targetDir], {
    cwd: parentDir,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdout: "ignore",
    stderr: "pipe",
  })
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) {
    throw new InvalidRequestError({ kind: "invalid", message: stderr.trim() || `git clone exited with code ${code}` })
  }
  return { directory: targetDir }
}
