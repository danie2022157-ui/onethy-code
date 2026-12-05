import { $ } from "bun"
import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect, Layer } from "effect"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { AppProcess } from "@opencode/util/process"
import { Bus } from "@opencode/core/bus"
import { GitManager } from "@opencode/core/git-manager"
import { Location } from "@opencode/core/location"
import { AbsolutePath } from "@opencode/core/schema"
import { location } from "./fixture/location"
import { tmpdir } from "./fixture/tmpdir"
import { it } from "./lib/effect"

const provide = (directory: string) =>
  Effect.provide(
    LayerNode.compile(LayerNode.group([GitManager.node, Bus.node, Location.node, AppProcess.node, FSUtil.node]), {
      replacements: [
        Location.node.replace(
          Layer.succeed(
            Location.Service,
            Location.Service.of(location({ directory: AbsolutePath.make(directory) })),
          ),
        ),
      ],
    }),
  )

const withTmp = <A, E, R>(f: (directory: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireRelease(
    Effect.promise(() => tmpdir()),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  ).pipe(Effect.flatMap((tmp) => f(tmp.path)))

async function initConfiguredRepo(dir: string) {
  await $`git init -b main`.cwd(dir).quiet()
  await $`git config user.email "test@onethy.dev"`.cwd(dir).quiet()
  await $`git config user.name "Onethy Test"`.cwd(dir).quiet()
}

describe("GitManager", () => {
  it.effect("returns isRepo: false outside a Git repository", () =>
    Effect.scoped(
      withTmp((dir) =>
        Effect.gen(function* () {
          const git = yield* GitManager.Service
          const summary = yield* git.summary()
          expect(summary.isRepo).toBe(false)
          expect(summary.staged).toEqual([])
          expect(summary.unstaged).toEqual([])
        }).pipe(provide(dir)),
      ),
    ),
  )

  it.effect("supports stage, unstage on unborn HEAD, commit, amend, undo, diff, and log", () =>
    Effect.scoped(
      withTmp((dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => initConfiguredRepo(dir))
          const git = yield* GitManager.Service

          const initial = yield* git.summary()
          expect(initial.isRepo).toBe(true)
          expect(initial.unborn).toBe(true)
          expect(initial.branch).toBe("main")

          yield* Effect.promise(() => fs.writeFile(path.join(dir, "hello.txt"), "line 1\nline 2\n", "utf8"))

          const untrackedDiff = yield* git.fileDiff({ path: "hello.txt", staged: false })
          expect(untrackedDiff.additions).toBe(2)
          expect(untrackedDiff.patch).toContain("+line 1")

          yield* git.stage({ paths: ["hello.txt"] })
          expect((yield* git.summary()).staged.map((f) => f.path)).toEqual(["hello.txt"])

          // Unstage on unborn HEAD falls back to git rm --cached
          yield* git.unstage({ paths: ["hello.txt"] })
          const afterUnstage = yield* git.summary()
          expect(afterUnstage.staged).toEqual([])
          expect(afterUnstage.unstaged.map((f) => f.path)).toEqual(["hello.txt"])

          yield* git.stage({ all: true })
          const c1 = yield* git.commit({ message: "feat: initial commit" })
          expect(c1.commitHash).toBeTruthy()

          yield* Effect.promise(() => fs.writeFile(path.join(dir, "hello.txt"), "line 1\nline 2\nline 3\n", "utf8"))
          const trackedDiff = yield* git.fileDiff({ path: "hello.txt", staged: false })
          expect(trackedDiff.additions).toBe(1)
          expect(trackedDiff.patch).toContain("+line 3")

          yield* git.stage({ paths: ["hello.txt"] })
          yield* git.commit({ message: "feat(core): second commit\n\nDetailed body line" })

          const history = yield* git.log({ limit: 10 })
          expect(history.length).toBe(2)
          expect(history[0]?.subject).toBe("feat(core): second commit")

          const detail = yield* git.commitDetail({ hash: history[0]!.hash })
          expect(detail.commit.body).toBe("Detailed body line")
          expect(detail.files[0]?.path).toBe("hello.txt")

          // Amend commit
          yield* git.commit({ message: "feat(core): amended commit", amend: true })
          const afterAmend = yield* git.log({ limit: 10 })
          expect(afterAmend[0]?.subject).toBe("feat(core): amended commit")

          // Undo last commit keeps changes staged
          yield* git.undoLastCommit()
          expect((yield* git.log({ limit: 10 })).length).toBe(1)
          expect((yield* git.summary()).staged.map((f) => f.path)).toEqual(["hello.txt"])
        }).pipe(provide(dir)),
      ),
    ),
    30_000,
  )

  it.effect("manages branches, merge, stashes, and remotes/push/pull against bare remote", () =>
    Effect.scoped(
      withTmp((dir) =>
        Effect.gen(function* () {
          const workDir = path.join(dir, "work")
          const bareDir = path.join(dir, "remote.git")
          yield* Effect.promise(async () => {
            await fs.mkdir(workDir, { recursive: true })
            await fs.mkdir(bareDir, { recursive: true })
            await $`git init --bare -b main`.cwd(bareDir).quiet()
            await initConfiguredRepo(workDir)
            await fs.writeFile(path.join(workDir, "README.md"), "# Test\n", "utf8")
            await $`git add -A && git commit -m "chore: init"`.cwd(workDir).quiet()
          })

          const git = yield* GitManager.Service

          // Remotes + push + fetch + pull
          yield* git.remoteAdd({ name: "origin", url: bareDir })
          const remotes = yield* git.remotes()
          expect(remotes[0]?.name).toBe("origin")

          yield* git.push({ remote: "origin", branch: "main", setUpstream: true })
          yield* git.fetch({ remote: "origin" })
          yield* git.pull({ remote: "origin", branch: "main" })

          // Branch create, rename, merge, delete
          yield* git.checkoutBranch({ name: "feat-temp", create: true })
          yield* git.renameBranch({ oldName: "feat-temp", newName: "feat-alpha" })
          yield* Effect.promise(() => fs.writeFile(path.join(workDir, "feature.ts"), "export const x = 1\n", "utf8"))
          yield* git.stage({ all: true })
          yield* git.commit({ message: "feat: alpha" })

          yield* git.checkoutBranch({ name: "main" })
          yield* git.mergeBranch({ source: "feat-alpha", noFf: true })
          yield* git.deleteBranch({ name: "feat-alpha" })
          const branchNames = (yield* git.branches()).filter((b) => !b.remote).map((b) => b.name)
          expect(branchNames).toEqual(["main"])

          // Stash save, list, apply, pop, drop
          yield* Effect.promise(() => fs.writeFile(path.join(workDir, "temp.txt"), "wip\n", "utf8"))
          yield* git.stashSave({ message: "save wip", includeUntracked: true })
          const stashes = yield* git.stashes()
          expect(stashes.length).toBe(1)
          expect(stashes[0]?.message).toContain("save wip")
          yield* git.stashPop({ index: 0 })
          expect((yield* git.summary()).unstaged.map((f) => f.path)).toContain("temp.txt")

          // Discard untracked file
          yield* git.discard({ paths: ["temp.txt"], untracked: true })
          expect((yield* git.summary()).unstaged).toEqual([])
        }).pipe(provide(workDirFor(dir))),
      ),
    ),
    30_000,
  )
})

function workDirFor(dir: string) {
  return path.join(dir, "work")
}
