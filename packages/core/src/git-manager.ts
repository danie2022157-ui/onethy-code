export * as GitManager from "./git-manager.js"

import path from "path"
import { Context, Effect, Layer, Schema } from "effect"
import { ChildProcess } from "effect/process"
import { Git } from "@opencode/schema/git"
import { VcsEvent } from "@opencode/schema/vcs-event"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { FSUtil } from "@opencode/util/fs-util"
import { AppProcess } from "@opencode/util/process"
import { Bus } from "./bus.js"
import { KeyedMutex } from "./effect/keyed-mutex.js"
import { Location } from "./location.js"
import { gitExecutable } from "./util/git-executable.js"
import { addPatch, countPatch } from "./vcs/patch.js"

const MAX_DIFF_BYTES = 512 * 1024
const GIT_ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
}

export class OperationError extends Schema.TaggedError<OperationError>()("GitManager.OperationError", {
  kind: Schema.Literals(["not-repo", "invalid", "conflict", "auth", "failed"]),
  message: Schema.String,
  output: Schema.optional(Schema.String),
}) {}

export interface LogOptions {
  readonly limit?: number
  readonly skip?: number
  readonly branch?: string
  readonly search?: string
  readonly path?: string
}

export interface DiffOptions {
  readonly path: string
  readonly staged?: boolean
  readonly context?: number
}

export interface Interface {
  readonly summary: () => Effect.Effect<Git.Summary, OperationError>
  readonly fileDiff: (options: DiffOptions) => Effect.Effect<Git.FileDiff, OperationError>
  readonly log: (options?: LogOptions) => Effect.Effect<readonly Git.CommitEntry[], OperationError>
  readonly commitDetail: (options: { readonly hash: string }) => Effect.Effect<Git.CommitDetail, OperationError>
  readonly branches: () => Effect.Effect<readonly Git.BranchInfo[], OperationError>
  readonly stashes: () => Effect.Effect<readonly Git.StashEntry[], OperationError>
  readonly remotes: () => Effect.Effect<readonly Git.RemoteInfo[], OperationError>
  readonly stage: (options: {
    readonly paths?: readonly string[]
    readonly all?: boolean
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly unstage: (options: {
    readonly paths?: readonly string[]
    readonly all?: boolean
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly discard: (options: {
    readonly paths: readonly string[]
    readonly untracked?: boolean
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly commit: (options: {
    readonly message: string
    readonly amend?: boolean
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly undoLastCommit: () => Effect.Effect<Git.ActionResult, OperationError>
  readonly fetch: (options?: {
    readonly remote?: string
    readonly prune?: boolean
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly pull: (options?: {
    readonly remote?: string
    readonly branch?: string
    readonly rebase?: boolean
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly push: (options?: {
    readonly remote?: string
    readonly branch?: string
    readonly setUpstream?: boolean
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly checkoutBranch: (options: {
    readonly name: string
    readonly create?: boolean
    readonly startPoint?: string
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly deleteBranch: (options: {
    readonly name: string
    readonly force?: boolean
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly renameBranch: (options: {
    readonly oldName: string
    readonly newName: string
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly mergeBranch: (options: {
    readonly source: string
    readonly noFf?: boolean
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly stashSave: (options?: {
    readonly message?: string
    readonly includeUntracked?: boolean
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly stashApply: (options: { readonly index: number }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly stashPop: (options: { readonly index: number }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly stashDrop: (options: { readonly index: number }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly remoteAdd: (options: {
    readonly name: string
    readonly url: string
  }) => Effect.Effect<Git.ActionResult, OperationError>
  readonly remoteRemove: (options: { readonly name: string }) => Effect.Effect<Git.ActionResult, OperationError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/GitManager") {}

interface RepoContext {
  readonly root: string
  readonly gitDir: string
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const location = yield* Location.Service
    const proc = yield* AppProcess.Service
    const bus = yield* Bus.Service
    const fs = yield* FSUtil.Service
    const mutex = KeyedMutex.makeUnsafe<string>()

    const runGit = (
      cwd: string,
      args: readonly string[],
      options?: { readonly stdin?: string; readonly maxOutputBytes?: number },
    ) =>
      proc
        .run(
          ChildProcess.make(gitExecutable(), ["-c", "core.quotepath=false", ...args], {
            cwd,
            env: GIT_ENV,
            extendEnv: true,
            ...(options?.stdin === undefined ? { stdin: "ignore" as const } : {}),
          }),
          {
            stdin: options?.stdin,
            maxOutputBytes: options?.maxOutputBytes ?? MAX_DIFF_BYTES * 2,
            maxErrorBytes: 256 * 1024,
          },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new OperationError({
                kind: "failed",
                message: cause.message,
              }),
          ),
        )

    const resolveRepo = Effect.fn("GitManager.resolveRepo")(function* () {
      const result = yield* runGit(location.directory, ["rev-parse", "--show-toplevel", "--git-dir"])
      if (result.exitCode !== 0) return undefined
      const lines = result.stdout
        .toString("utf8")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      const root = lines[0]
      const rawGitDir = lines[1]
      if (!root || !rawGitDir) return undefined
      const gitDir = path.isAbsolute(rawGitDir) ? path.resolve(rawGitDir) : path.resolve(location.directory, rawGitDir)
      return { root: path.resolve(root), gitDir } satisfies RepoContext
    })

    const requireRepo = () =>
      resolveRepo().pipe(
        Effect.flatMap((repo) =>
          repo
            ? Effect.succeed(repo)
            : Effect.fail(
                new OperationError({
                  kind: "not-repo",
                  message: "O diretório atual não é um repositório Git.",
                }),
              ),
        ),
      )

    const withRepoLock = <A>(f: (repo: RepoContext) => Effect.Effect<A, OperationError>) =>
      requireRepo().pipe(Effect.flatMap((repo) => mutex.withLock(repo.gitDir)(f(repo))))

    const runChecked = (
      repo: RepoContext,
      args: readonly string[],
      options?: { readonly stdin?: string; readonly fallbackMessage?: string },
    ) =>
      runGit(repo.root, args, { stdin: options?.stdin }).pipe(
        Effect.flatMap((res) => {
          const stdout = res.stdout.toString("utf8").trim()
          const stderr = res.stderr.toString("utf8").trim()
          if (res.exitCode === 0) return Effect.succeed({ stdout, stderr })
          const combined = stderr || stdout || options?.fallbackMessage || "Git command failed"
          return Effect.fail(
            new OperationError({
              kind: classifyGitFailure(combined),
              message: firstLine(combined),
              output: combined,
            }),
          )
        }),
      )

    const publishBranchIfChanged = (before: string | undefined, repo: RepoContext) =>
      runGit(repo.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]).pipe(
        Effect.map((res) => (res.exitCode === 0 ? res.stdout.toString("utf8").trim() || undefined : undefined)),
        Effect.orElseSucceed(() => undefined),
        Effect.flatMap((after) =>
          after !== before ? bus.publish(VcsEvent.BranchUpdated, { branch: after }) : Effect.void,
        ),
      )

    const currentHeadBranch = (repo: RepoContext) =>
      runGit(repo.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]).pipe(
        Effect.map((res) => (res.exitCode === 0 ? res.stdout.toString("utf8").trim() || undefined : undefined)),
      )

    const hasCommitHead = (repo: RepoContext) =>
      runGit(repo.root, ["rev-parse", "-q", "--verify", "HEAD"]).pipe(Effect.map((res) => res.exitCode === 0))

    const summary = Effect.fn("GitManager.summary")(function* () {
      const repo = yield* resolveRepo()
      if (!repo) return emptySummary()

      const [statusRes, unstagedStatRes, stagedStatRes, stashRes, merging, rebaseMerge, rebaseApply] =
        yield* Effect.all(
          [
            runChecked(repo, ["status", "--porcelain=v2", "--branch", "-uall", "-z"], {
              fallbackMessage: "Falha ao ler status do repositório",
            }),
            runGit(repo.root, ["diff", "--numstat", "-z"]),
            runGit(repo.root, ["diff", "--cached", "--numstat", "-z"]),
            runGit(repo.root, ["stash", "list"]),
            fs.existsSafe(path.join(repo.gitDir, "MERGE_HEAD")).pipe(Effect.orElseSucceed(() => false)),
            fs.existsSafe(path.join(repo.gitDir, "rebase-merge")).pipe(Effect.orElseSucceed(() => false)),
            fs.existsSafe(path.join(repo.gitDir, "rebase-apply")).pipe(Effect.orElseSucceed(() => false)),
          ],
          { concurrency: 4 },
        )

      const unstagedStats = unstagedStatRes.exitCode === 0 ? parseNumstatZ(unstagedStatRes.stdout.toString("utf8")) : new Map()
      const stagedStats = stagedStatRes.exitCode === 0 ? parseNumstatZ(stagedStatRes.stdout.toString("utf8")) : new Map()
      const stashCount =
        stashRes.exitCode === 0
          ? stashRes.stdout
              .toString("utf8")
              .split(/\r?\n/)
              .filter((line) => line.trim().length > 0).length
          : 0

      const parsed = parsePorcelainV2Z(statusRes.stdout, stagedStats, unstagedStats)

      return {
        isRepo: true,
        root: repo.root,
        branch: parsed.branch,
        detached: parsed.detached,
        unborn: parsed.unborn,
        upstream: parsed.upstream,
        ahead: parsed.ahead,
        behind: parsed.behind,
        merging,
        rebasing: rebaseMerge || rebaseApply,
        staged: parsed.staged,
        unstaged: parsed.unstaged,
        conflicted: parsed.conflicted,
        stashCount,
      } satisfies Git.Summary
    })

    const fileDiff = Effect.fn("GitManager.fileDiff")(function* (options: DiffOptions) {
      const repo = yield* requireRepo()
      const file = normalizeRepoPath(repo.root, options.path)
      if (!file) {
        return yield* new OperationError({ kind: "invalid", message: "Caminho de arquivo inválido." })
      }

      const context = Math.max(0, Math.min(options.context ?? 3, 25))
      const staged = options.staged === true
      const args = ["diff", ...(staged ? ["--cached"] : []), `-U${context}`, "--", file]
      const result = yield* runGit(repo.root, args, { maxOutputBytes: MAX_DIFF_BYTES + 1 })
      if (result.exitCode !== 0) {
        const stderr = result.stderr.toString("utf8").trim()
        return yield* new OperationError({
          kind: "failed",
          message: firstLine(stderr) || "Falha ao obter diff do arquivo.",
          output: stderr,
        })
      }

      let rawPatch = result.stdout.toString("utf8")
      let truncated = result.stdoutTruncated || Buffer.byteLength(rawPatch) > MAX_DIFF_BYTES

      if (!staged && !rawPatch.trim()) {
        const untrackedCheck = yield* runGit(repo.root, ["ls-files", "--others", "--exclude-standard", "--", file])
        if (untrackedCheck.exitCode === 0 && untrackedCheck.stdout.toString("utf8").trim().length > 0) {
          const abs = path.join(repo.root, file)
          const bytes = yield* fs.readFile(abs).pipe(Effect.orElseSucceed(() => undefined))
          if (bytes) {
            if (isBinaryBuffer(bytes)) {
              return {
                file,
                staged: false,
                patch: "",
                additions: 0,
                deletions: 0,
                binary: true,
                truncated: false,
              } satisfies Git.FileDiff
            }
            const limited = bytes.length > MAX_DIFF_BYTES ? bytes.subarray(0, MAX_DIFF_BYTES) : bytes
            truncated = truncated || bytes.length > MAX_DIFF_BYTES
            rawPatch = addPatch(file, Buffer.from(limited).toString("utf8"))
          }
        }
      }

      const clipped = truncated ? rawPatch.slice(0, MAX_DIFF_BYTES) : rawPatch
      const binary = /^Binary files .+ differ$/m.test(clipped) || result.stdout.includes(0)
      const counts = binary ? { additions: 0, deletions: 0 } : countPatch(clipped)

      return {
        file,
        staged,
        patch: binary ? "" : clipped,
        additions: counts.additions,
        deletions: counts.deletions,
        binary,
        truncated,
      } satisfies Git.FileDiff
    })

    const log = Effect.fn("GitManager.log")(function* (options?: LogOptions) {
      const repo = yield* requireRepo()
      if (!(yield* hasCommitHead(repo))) return []

      const limit = Math.max(1, Math.min(options?.limit ?? 40, 100))
      const skip = Math.max(0, options?.skip ?? 0)
      const args = [
        "log",
        `--max-count=${limit}`,
        ...(skip > 0 ? [`--skip=${skip}`] : []),
        "--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%ct%x1f%s%x1f%D%x1e",
      ]
      if (options?.search?.trim()) {
        args.push(`--grep=${options.search.trim()}`, "--regexp-ignore-case")
      }
      if (options?.branch?.trim()) {
        const ref = options.branch.trim()
        if (!isValidRefSpec(ref)) {
          return yield* new OperationError({ kind: "invalid", message: "Referência ou branch inválida." })
        }
        args.push(ref)
      }
      if (options?.path?.trim()) {
        const rel = normalizeRepoPath(repo.root, options.path)
        if (!rel) return yield* new OperationError({ kind: "invalid", message: "Caminho inválido para filtro de log." })
        args.push("--", rel)
      }

      const res = yield* runChecked(repo, args, { fallbackMessage: "Falha ao listar histórico de commits." })
      return parseCommitLog(res.stdout)
    })

    const commitDetail = Effect.fn("GitManager.commitDetail")(function* (options: { readonly hash: string }) {
      const repo = yield* requireRepo()
      const hash = options.hash.trim()
      if (!/^[0-9a-fA-F]{4,64}$/.test(hash)) {
        return yield* new OperationError({ kind: "invalid", message: "Hash de commit inválido." })
      }

      const metaArgs = [
        "show",
        "--no-patch",
        "--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%ct%x1f%s%x1f%D%x1f%b",
        hash,
      ]
      const [metaRes, statRes, patchRes] = yield* Effect.all(
        [
          runChecked(repo, metaArgs, { fallbackMessage: "Commit não encontrado." }),
          runGit(repo.root, ["show", "--format=", "--numstat", "--find-renames", hash]),
          runGit(repo.root, ["show", "--format=", "--patch", "--find-renames", hash], {
            maxOutputBytes: MAX_DIFF_BYTES + 1,
          }),
        ],
        { concurrency: 3 },
      )

      const parts = metaRes.stdout.split("\x1f")
      const fullHash = (parts[0] ?? hash).trim()
      const shortHash = (parts[1] ?? hash.slice(0, 7)).trim()
      const parents = (parts[2] ?? "").split(" ").filter(Boolean)
      const authorName = parts[3] ?? ""
      const authorEmail = parts[4] ?? ""
      const dateSec = Number.parseInt(parts[5] ?? "0", 10)
      const subject = parts[6] ?? ""
      const refs = parseRefs(parts[7] ?? "")
      const body = (parts[8] ?? "").trim() || undefined

      const files =
        statRes.exitCode === 0 ? parseCommitFileStats(statRes.stdout.toString("utf8")) : ([] as Git.CommitFileStat[])
      const rawPatch = patchRes.exitCode === 0 ? patchRes.stdout.toString("utf8") : ""
      const truncated = patchRes.stdoutTruncated || Buffer.byteLength(rawPatch) > MAX_DIFF_BYTES
      const patch = truncated ? rawPatch.slice(0, MAX_DIFF_BYTES) : rawPatch

      return {
        commit: {
          hash: fullHash,
          shortHash,
          parents,
          authorName,
          authorEmail,
          date: Number.isFinite(dateSec) ? dateSec * 1000 : 0,
          subject,
          body,
          refs,
        },
        files,
        patch,
        truncated,
      } satisfies Git.CommitDetail
    })

    const branches = Effect.fn("GitManager.branches")(function* () {
      const repo = yield* requireRepo()
      const res = yield* runGit(repo.root, [
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname)%1f%(refname:short)%1f%(HEAD)%1f%(upstream:short)%1f%(upstream:track)%1f%(objectname:short)%1f%(contents:subject)%1f%(committerdate:unix)",
        "refs/heads",
        "refs/remotes",
      ])
      if (res.exitCode !== 0) return []
      return parseBranches(res.stdout.toString("utf8"))
    })

    const stashes = Effect.fn("GitManager.stashes")(function* () {
      const repo = yield* requireRepo()
      const res = yield* runGit(repo.root, ["stash", "list", "--format=%gd%x1f%ct%x1f%gs"])
      if (res.exitCode !== 0) return []
      return parseStashes(res.stdout.toString("utf8"))
    })

    const remotes = Effect.fn("GitManager.remotes")(function* () {
      const repo = yield* requireRepo()
      const res = yield* runGit(repo.root, ["remote", "-v"])
      if (res.exitCode !== 0) return []
      return parseRemotes(res.stdout.toString("utf8"))
    })

    const stage = Effect.fn("GitManager.stage")(function* (options: {
      readonly paths?: readonly string[]
      readonly all?: boolean
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          if (options.all) {
            yield* runChecked(repo, ["add", "-A"], { fallbackMessage: "Falha ao preparar alterações." })
            return { ok: true, summary: "Todas as alterações foram preparadas." } satisfies Git.ActionResult
          }
          const files = normalizeRepoPathList(repo.root, options.paths ?? [])
          if (files.length === 0) {
            return yield* new OperationError({ kind: "invalid", message: "Nenhum arquivo válido para preparar." })
          }
          yield* runChecked(repo, ["add", "--", ...files], { fallbackMessage: "Falha ao preparar arquivo(s)." })
          return { ok: true, summary: `${files.length} arquivo(s) preparado(s).` } satisfies Git.ActionResult
        }),
      )
    })

    const unstage = Effect.fn("GitManager.unstage")(function* (options: {
      readonly paths?: readonly string[]
      readonly all?: boolean
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const unborn = !(yield* hasCommitHead(repo))
          if (options.all) {
            const args = unborn ? ["rm", "-r", "--cached", "--quiet", "--", "."] : ["reset", "HEAD"]
            yield* runChecked(repo, args, { fallbackMessage: "Falha ao despreparar alterações." })
            return { ok: true, summary: "Todas as alterações foram despreparadas." } satisfies Git.ActionResult
          }
          const files = normalizeRepoPathList(repo.root, options.paths ?? [])
          if (files.length === 0) {
            return yield* new OperationError({ kind: "invalid", message: "Nenhum arquivo válido para despreparar." })
          }
          const args = unborn ? ["rm", "--cached", "--quiet", "--", ...files] : ["reset", "HEAD", "--", ...files]
          yield* runChecked(repo, args, { fallbackMessage: "Falha ao despreparar arquivo(s)." })
          return { ok: true, summary: `${files.length} arquivo(s) despreparado(s).` } satisfies Git.ActionResult
        }),
      )
    })

    const discard = Effect.fn("GitManager.discard")(function* (options: {
      readonly paths: readonly string[]
      readonly untracked?: boolean
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const files = normalizeRepoPathList(repo.root, options.paths)
          if (files.length === 0) {
            return yield* new OperationError({ kind: "invalid", message: "Nenhum arquivo válido para descartar." })
          }
          const args = options.untracked ? ["clean", "-fd", "--", ...files] : ["checkout", "--", ...files]
          yield* runChecked(repo, args, { fallbackMessage: "Falha ao descartar alteração." })
          return { ok: true, summary: "Alterações descartadas." } satisfies Git.ActionResult
        }),
      )
    })

    const commit = Effect.fn("GitManager.commit")(function* (options: {
      readonly message: string
      readonly amend?: boolean
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const message = options.message.trim()
          if (!message) {
            return yield* new OperationError({ kind: "invalid", message: "Informe a mensagem do commit." })
          }
          const args = ["commit", ...(options.amend ? ["--amend"] : []), "-F", "-"]
          const res = yield* runChecked(repo, args, {
            stdin: `${message}\n`,
            fallbackMessage: "Falha ao criar commit.",
          })
          const headRes = yield* runGit(repo.root, ["rev-parse", "--short", "HEAD"])
          const commitHash = headRes.exitCode === 0 ? headRes.stdout.toString("utf8").trim() || undefined : undefined
          return {
            ok: true,
            summary: firstLine(message),
            output: res.stdout || res.stderr || undefined,
            commitHash,
          } satisfies Git.ActionResult
        }),
      )
    })

    const undoLastCommit = Effect.fn("GitManager.undoLastCommit")(function* () {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          if (!(yield* hasCommitHead(repo))) {
            return yield* new OperationError({ kind: "invalid", message: "Ainda não há commits para desfazer." })
          }
          const parentCheck = yield* runGit(repo.root, ["rev-parse", "-q", "--verify", "HEAD~1"])
          if (parentCheck.exitCode !== 0) {
            return yield* new OperationError({
              kind: "invalid",
              message: "Não é possível desfazer o commit inicial do repositório por aqui.",
            })
          }
          yield* runChecked(repo, ["reset", "--soft", "HEAD~1"], { fallbackMessage: "Falha ao desfazer último commit." })
          return { ok: true, summary: "Último commit desfeito; alterações mantidas em staged." } satisfies Git.ActionResult
        }),
      )
    })

    const fetch = Effect.fn("GitManager.fetch")(function* (options?: {
      readonly remote?: string
      readonly prune?: boolean
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const remote = options?.remote?.trim()
          if (remote && !isValidRemoteName(remote)) {
            return yield* new OperationError({ kind: "invalid", message: "Nome de remote inválido." })
          }
          const args = ["fetch", remote ?? "--all", ...(options?.prune === false ? [] : ["--prune"])]
          const res = yield* runChecked(repo, args, { fallbackMessage: "Falha no Git Fetch." })
          return {
            ok: true,
            summary: remote ? `Fetch de ${remote} concluído.` : "Fetch de todos os remotes concluído.",
            output: res.stderr || res.stdout || undefined,
          } satisfies Git.ActionResult
        }),
      )
    })

    const pull = Effect.fn("GitManager.pull")(function* (options?: {
      readonly remote?: string
      readonly branch?: string
      readonly rebase?: boolean
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const before = yield* currentHeadBranch(repo)
          const remote = options?.remote?.trim()
          const branch = options?.branch?.trim()
          if (remote && !isValidRemoteName(remote)) {
            return yield* new OperationError({ kind: "invalid", message: "Nome de remote inválido." })
          }
          if (branch && !isValidBranchName(branch)) {
            return yield* new OperationError({ kind: "invalid", message: "Nome de branch inválido." })
          }
          const args = ["pull", ...(options?.rebase ? ["--rebase"] : [])]
          if (remote) args.push(remote)
          if (branch) args.push(branch)
          const res = yield* runChecked(repo, args, { fallbackMessage: "Falha no Git Pull." })
          yield* publishBranchIfChanged(before, repo)
          return {
            ok: true,
            summary: "Git Pull concluído.",
            output: res.stdout || res.stderr || undefined,
          } satisfies Git.ActionResult
        }),
      )
    })

    const push = Effect.fn("GitManager.push")(function* (options?: {
      readonly remote?: string
      readonly branch?: string
      readonly setUpstream?: boolean
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const remote = options?.remote?.trim()
          const branch = options?.branch?.trim()
          if (remote && !isValidRemoteName(remote)) {
            return yield* new OperationError({ kind: "invalid", message: "Nome de remote inválido." })
          }
          if (branch && !isValidBranchName(branch)) {
            return yield* new OperationError({ kind: "invalid", message: "Nome de branch inválido." })
          }
          const current = yield* currentHeadBranch(repo)
          const upstreamRes = yield* runGit(repo.root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
          const hasUpstream = upstreamRes.exitCode === 0 && upstreamRes.stdout.toString("utf8").trim().length > 0
          const shouldSetUpstream = Boolean(options?.setUpstream) || !hasUpstream

          const args = ["push"]
          if (shouldSetUpstream) {
            const targetBranch = branch ?? current
            if (!targetBranch) {
              return yield* new OperationError({
                kind: "invalid",
                message: "HEAD destacado: selecione ou crie uma branch antes de enviar ao remoto.",
              })
            }
            args.push("-u", remote ?? "origin", targetBranch)
          } else {
            if (remote) args.push(remote)
            if (branch) args.push(branch)
          }

          const res = yield* runChecked(repo, args, { fallbackMessage: "Falha no Git Push." })
          return {
            ok: true,
            summary: "Git Push concluído.",
            output: res.stderr || res.stdout || undefined,
          } satisfies Git.ActionResult
        }),
      )
    })

    const checkoutBranch = Effect.fn("GitManager.checkoutBranch")(function* (options: {
      readonly name: string
      readonly create?: boolean
      readonly startPoint?: string
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const name = options.name.trim()
          if (!isValidBranchName(name)) {
            return yield* new OperationError({ kind: "invalid", message: "Nome de branch inválido." })
          }
          const startPoint = options.startPoint?.trim()
          if (startPoint && !isValidRefSpec(startPoint)) {
            return yield* new OperationError({ kind: "invalid", message: "Ponto de partida inválido." })
          }

          const before = yield* currentHeadBranch(repo)
          const args = options.create
            ? ["checkout", "-b", name, ...(startPoint ? [startPoint] : [])]
            : ["checkout", name]
          yield* runChecked(repo, args, { fallbackMessage: `Falha ao acessar branch ${name}.` })
          yield* publishBranchIfChanged(before, repo)
          return {
            ok: true,
            summary: options.create ? `Branch ${name} criada.` : `Branch alterada para ${name}.`,
          } satisfies Git.ActionResult
        }),
      )
    })

    const deleteBranch = Effect.fn("GitManager.deleteBranch")(function* (options: {
      readonly name: string
      readonly force?: boolean
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const name = options.name.trim()
          if (!isValidBranchName(name)) {
            return yield* new OperationError({ kind: "invalid", message: "Nome de branch inválido." })
          }
          const current = yield* currentHeadBranch(repo)
          if (current === name) {
            return yield* new OperationError({
              kind: "invalid",
              message: "Não é possível deletar a branch atual. Troque para outra branch primeiro.",
            })
          }
          yield* runChecked(repo, ["branch", options.force ? "-D" : "-d", name], {
            fallbackMessage: `Falha ao deletar branch ${name}.`,
          })
          return { ok: true, summary: `Branch ${name} removida.` } satisfies Git.ActionResult
        }),
      )
    })

    const renameBranch = Effect.fn("GitManager.renameBranch")(function* (options: {
      readonly oldName: string
      readonly newName: string
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const oldName = options.oldName.trim()
          const newName = options.newName.trim()
          if (!isValidBranchName(oldName) || !isValidBranchName(newName)) {
            return yield* new OperationError({ kind: "invalid", message: "Nome de branch inválido." })
          }
          const before = yield* currentHeadBranch(repo)
          yield* runChecked(repo, ["branch", "-m", oldName, newName], {
            fallbackMessage: "Falha ao renomear branch.",
          })
          yield* publishBranchIfChanged(before, repo)
          return { ok: true, summary: `Branch ${oldName} renomeada para ${newName}.` } satisfies Git.ActionResult
        }),
      )
    })

    const mergeBranch = Effect.fn("GitManager.mergeBranch")(function* (options: {
      readonly source: string
      readonly noFf?: boolean
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const source = options.source.trim()
          if (!isValidRefSpec(source)) {
            return yield* new OperationError({ kind: "invalid", message: "Branch de origem inválida para merge." })
          }
          const args = ["merge", ...(options.noFf ? ["--no-ff"] : []), source]
          const res = yield* runChecked(repo, args, { fallbackMessage: `Falha no merge de ${source}.` })
          return {
            ok: true,
            summary: `Merge de ${source} concluído.`,
            output: res.stdout || res.stderr || undefined,
          } satisfies Git.ActionResult
        }),
      )
    })

    const stashSave = Effect.fn("GitManager.stashSave")(function* (options?: {
      readonly message?: string
      readonly includeUntracked?: boolean
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const args = ["stash", "push"]
          if (options?.includeUntracked) args.push("-u")
          const msg = options?.message?.trim()
          if (msg) args.push("-m", msg)
          const res = yield* runChecked(repo, args, { fallbackMessage: "Falha ao salvar stash." })
          return {
            ok: true,
            summary: "Stash salvo.",
            output: res.stdout || undefined,
          } satisfies Git.ActionResult
        }),
      )
    })

    const stashAction = (verb: "apply" | "pop" | "drop", index: number) =>
      withRepoLock((repo) =>
        Effect.gen(function* () {
          if (!Number.isInteger(index) || index < 0) {
            return yield* new OperationError({ kind: "invalid", message: "Índice de stash inválido." })
          }
          const ref = `stash@{${index}}`
          const res = yield* runChecked(repo, ["stash", verb, ref], {
            fallbackMessage: `Falha ao executar stash ${verb}.`,
          })
          return {
            ok: true,
            summary: `Stash ${ref} (${verb}) concluído.`,
            output: res.stdout || res.stderr || undefined,
          } satisfies Git.ActionResult
        }),
      )

    const remoteAdd = Effect.fn("GitManager.remoteAdd")(function* (options: {
      readonly name: string
      readonly url: string
    }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const name = options.name.trim()
          const url = options.url.trim()
          if (!isValidRemoteName(name)) {
            return yield* new OperationError({ kind: "invalid", message: "Nome de remote inválido." })
          }
          if (!url || /[\r\n\0]/.test(url)) {
            return yield* new OperationError({ kind: "invalid", message: "URL de remote inválida." })
          }
          yield* runChecked(repo, ["remote", "add", name, url], { fallbackMessage: "Falha ao adicionar remote." })
          return { ok: true, summary: `Remote ${name} adicionado.` } satisfies Git.ActionResult
        }),
      )
    })

    const remoteRemove = Effect.fn("GitManager.remoteRemove")(function* (options: { readonly name: string }) {
      return yield* withRepoLock((repo) =>
        Effect.gen(function* () {
          const name = options.name.trim()
          if (!isValidRemoteName(name)) {
            return yield* new OperationError({ kind: "invalid", message: "Nome de remote inválido." })
          }
          yield* runChecked(repo, ["remote", "remove", name], { fallbackMessage: "Falha ao remover remote." })
          return { ok: true, summary: `Remote ${name} removido.` } satisfies Git.ActionResult
        }),
      )
    })

    return Service.of({
      summary,
      fileDiff,
      log,
      commitDetail,
      branches,
      stashes,
      remotes,
      stage,
      unstage,
      discard,
      commit,
      undoLastCommit,
      fetch,
      pull,
      push,
      checkoutBranch,
      deleteBranch,
      renameBranch,
      mergeBranch,
      stashSave,
      stashApply: (opts) => stashAction("apply", opts.index),
      stashPop: (opts) => stashAction("pop", opts.index),
      stashDrop: (opts) => stashAction("drop", opts.index),
      remoteAdd,
      remoteRemove,
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Location.node, AppProcess.node, Bus.node, FSUtil.node],
})

function emptySummary(): Git.Summary {
  return {
    isRepo: false,
    detached: false,
    unborn: false,
    ahead: 0,
    behind: 0,
    merging: false,
    rebasing: false,
    staged: [],
    unstaged: [],
    conflicted: [],
    stashCount: 0,
  }
}

function normalizeRepoPath(root: string, raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes("\0") || path.isAbsolute(trimmed)) return undefined
  const rootResolved = path.resolve(root)
  const target = path.resolve(rootResolved, trimmed)
  if (target === rootResolved) return undefined
  if (!target.startsWith(rootResolved + path.sep)) return undefined
  return path.relative(rootResolved, target).replaceAll("\\", "/")
}

function normalizeRepoPathList(root: string, paths: readonly string[]): string[] {
  const unique = new Set<string>()
  for (const item of paths) {
    const normalized = normalizeRepoPath(root, item)
    if (normalized) unique.add(normalized)
  }
  return [...unique]
}

export function isValidBranchName(name: string): boolean {
  if (!name || /^\s*$|^[-.]|\.\.|[\x00-\x1f\x7f~^:?*[\]\\]|\s|\/\/|\.$|\.lock$|@\{|\/$/.test(name)) {
    return false
  }
  return true
}

function isValidRefSpec(ref: string): boolean {
  if (!ref || ref.startsWith("-") || /[\x00-\x1f\x7f\s~^:?*[\]\\]|\.\.|@\{/.test(ref)) return false
  return true
}

export function isValidRemoteName(name: string): boolean {
  if (!name || name === "." || name === "..") return false
  return /^[A-Za-z0-9._-]+$/.test(name)
}

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? text
  )
}

function classifyGitFailure(text: string): OperationError["kind"] {
  if (/CONFLICT|conflict|needs merge|unmerged files|would be overwritten by/i.test(text)) return "conflict"
  if (
    /Authentication failed|Permission denied|Could not read from remote repository|terminal prompts disabled|403|401/i.test(
      text,
    )
  ) {
    return "auth"
  }
  return "failed"
}

function isBinaryBuffer(buf: Uint8Array): boolean {
  const sampleLength = Math.min(buf.length, 8192)
  for (let i = 0; i < sampleLength; i++) {
    if (buf[i] === 0) return true
  }
  return false
}

function parseNumstatZ(output: string): Map<string, { readonly additions: number; readonly deletions: number }> {
  const map = new Map<string, { readonly additions: number; readonly deletions: number }>()
  if (!output) return map
  const records = output.split("\0")
  for (let i = 0; i < records.length; i++) {
    const entry = records[i]
    if (!entry) continue
    const parts = entry.split("\t")
    if (parts.length < 3) continue
    const additions = Number.parseInt(parts[0] ?? "0", 10)
    const deletions = Number.parseInt(parts[1] ?? "0", 10)
    const rawFile = parts.slice(2).join("\t")
    // With -z renames look like: `<add>\t<del>\t\0<old>\0<new>` (rawFile === "")
    const file = rawFile === "" ? records[i + 2] ?? "" : rawFile
    if (rawFile === "") i += 2
    if (!file) continue
    map.set(file, {
      additions: Number.isFinite(additions) ? additions : 0,
      deletions: Number.isFinite(deletions) ? deletions : 0,
    })
  }
  return map
}

function toFileCode(statusChar: string): Git.FileCode {
  if (statusChar === "M" || statusChar === "A" || statusChar === "D" || statusChar === "R" || statusChar === "C") {
    return statusChar
  }
  if (statusChar === "?") return "U"
  return "M"
}

function parsePorcelainV2Z(
  output: string,
  stagedStats: Map<string, { readonly additions: number; readonly deletions: number }>,
  unstagedStats: Map<string, { readonly additions: number; readonly deletions: number }>,
) {
  let branch: string | undefined
  let detached = false
  let unborn = false
  let upstream: string | undefined
  let ahead = 0
  let behind = 0
  const staged: Git.FileEntry[] = []
  const unstaged: Git.FileEntry[] = []
  const conflicted: Git.FileEntry[] = []

  const tokens = output.split("\0")
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) continue

    if (token.startsWith("# branch.oid ")) {
      if (token.slice("# branch.oid ".length).trim() === "(initial)") {
        unborn = true
      }
      continue
    }

    if (token.startsWith("# branch.head ")) {
      const value = token.slice("# branch.head ".length).trim()
      if (value === "(detached)") {
        detached = true
        branch = undefined
      } else {
        branch = value || undefined
      }
      continue
    }

    if (token.startsWith("# branch.upstream ")) {
      upstream = token.slice("# branch.upstream ".length).trim() || undefined
      continue
    }

    if (token.startsWith("# branch.ab ")) {
      const match = /\+(\d+)\s+-(\d+)/.exec(token.slice("# branch.ab ".length))
      if (match) {
        ahead = Number.parseInt(match[1] ?? "0", 10) || 0
        behind = Number.parseInt(match[2] ?? "0", 10) || 0
      }
      continue
    }

    if (token.startsWith("#")) continue

    if (token.startsWith("? ")) {
      const filePath = token.slice(2)
      if (!filePath) continue
      unstaged.push({
        path: filePath,
        indexStatus: "?",
        worktreeStatus: "?",
        code: "U",
        staged: false,
        untracked: true,
        conflicted: false,
        additions: 0,
        deletions: 0,
      })
      continue
    }

    if (token.startsWith("u ")) {
      const fields = splitNFields(token, 10)
      const xy = fields[1] ?? "UU"
      const filePath = fields[10] ?? ""
      if (!filePath) continue
      conflicted.push({
        path: filePath,
        indexStatus: xy[0] ?? "U",
        worktreeStatus: xy[1] ?? "U",
        code: "!",
        staged: false,
        untracked: false,
        conflicted: true,
        additions: 0,
        deletions: 0,
      })
      continue
    }

    if (token.startsWith("1 ")) {
      const fields = splitNFields(token, 8)
      const xy = fields[1] ?? ".."
      const filePath = fields[8] ?? ""
      if (!filePath) continue
      pushStatusEntries(filePath, undefined, xy, stagedStats, unstagedStats, staged, unstaged)
      continue
    }

    if (token.startsWith("2 ")) {
      const fields = splitNFields(token, 9)
      const xy = fields[1] ?? ".."
      const filePath = fields[9] ?? ""
      const originalPath = tokens[i + 1] || undefined
      i += 1
      if (!filePath) continue
      pushStatusEntries(filePath, originalPath, xy, stagedStats, unstagedStats, staged, unstaged)
    }
  }

  return { branch, detached, unborn, upstream, ahead, behind, staged, unstaged, conflicted }
}

function splitNFields(line: string, count: number): string[] {
  const result: string[] = []
  let start = 0
  for (let i = 0; i < count; i++) {
    const space = line.indexOf(" ", start)
    if (space === -1) break
    result.push(line.slice(start, space))
    start = space + 1
  }
  result.push(line.slice(start))
  return result
}

function pushStatusEntries(
  filePath: string,
  originalPath: string | undefined,
  xy: string,
  stagedStats: Map<string, { readonly additions: number; readonly deletions: number }>,
  unstagedStats: Map<string, { readonly additions: number; readonly deletions: number }>,
  staged: Git.FileEntry[],
  unstaged: Git.FileEntry[],
) {
  const indexStatus = xy[0] ?? "."
  const worktreeStatus = xy[1] ?? "."
  if (indexStatus !== ".") {
    const stat = stagedStats.get(filePath)
    staged.push({
      path: filePath,
      originalPath,
      indexStatus,
      worktreeStatus,
      code: toFileCode(indexStatus),
      staged: true,
      untracked: false,
      conflicted: false,
      additions: stat?.additions ?? 0,
      deletions: stat?.deletions ?? 0,
    })
  }
  if (worktreeStatus !== ".") {
    const stat = unstagedStats.get(filePath)
    unstaged.push({
      path: filePath,
      originalPath,
      indexStatus,
      worktreeStatus,
      code: toFileCode(worktreeStatus),
      staged: false,
      untracked: false,
      conflicted: false,
      additions: stat?.additions ?? 0,
      deletions: stat?.deletions ?? 0,
    })
  }
}

function parseRefs(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
}

function parseCommitLog(output: string): Git.CommitEntry[] {
  if (!output) return []
  const records = output.split("\x1e")
  const commits: Git.CommitEntry[] = []
  for (const record of records) {
    const trimmed = record.trim()
    if (!trimmed) continue
    const parts = trimmed.split("\x1f")
    const hash = (parts[0] ?? "").trim()
    if (!hash) continue
    const shortHash = (parts[1] ?? hash.slice(0, 7)).trim()
    const parents = (parts[2] ?? "").split(" ").filter(Boolean)
    const authorName = parts[3] ?? ""
    const authorEmail = parts[4] ?? ""
    const dateSec = Number.parseInt(parts[5] ?? "0", 10)
    const subject = parts[6] ?? ""
    const refs = parseRefs(parts[7] ?? "")
    commits.push({
      hash,
      shortHash,
      parents,
      authorName,
      authorEmail,
      date: Number.isFinite(dateSec) ? dateSec * 1000 : 0,
      subject,
      refs,
    })
  }
  return commits
}

function parseCommitFileStats(output: string): Git.CommitFileStat[] {
  const rows: Git.CommitFileStat[] = []
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split("\t")
    if (parts.length < 3) continue
    const addRaw = parts[0] ?? "0"
    const delRaw = parts[1] ?? "0"
    const filePath = parts.slice(2).join("\t").trim()
    if (!filePath) continue
    const additions = addRaw === "-" ? 0 : Number.parseInt(addRaw, 10) || 0
    const deletions = delRaw === "-" ? 0 : Number.parseInt(delRaw, 10) || 0
    rows.push({
      path: filePath,
      status: additions > 0 && deletions === 0 ? "A" : deletions > 0 && additions === 0 ? "D" : "M",
      additions,
      deletions,
    })
  }
  return rows
}

function parseBranches(output: string): Git.BranchInfo[] {
  const rows: Git.BranchInfo[] = []
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split("\x1f")
    const fullRef = parts[0] ?? ""
    const shortName = parts[1] ?? ""
    if (!shortName || fullRef.endsWith("/HEAD")) continue
    const remote = fullRef.startsWith("refs/remotes/")
    const current = (parts[2] ?? "").trim() === "*"
    const upstream = (parts[3] ?? "").trim() || undefined
    const track = parts[4] ?? ""
    const aheadMatch = /ahead (\d+)/.exec(track)
    const behindMatch = /behind (\d+)/.exec(track)
    const dateSec = Number.parseInt(parts[7] ?? "", 10)
    rows.push({
      name: shortName,
      current,
      remote,
      upstream,
      ahead: aheadMatch ? Number.parseInt(aheadMatch[1] ?? "0", 10) || 0 : 0,
      behind: behindMatch ? Number.parseInt(behindMatch[1] ?? "0", 10) || 0 : 0,
      lastCommitHash: (parts[5] ?? "").trim() || undefined,
      lastCommitSubject: (parts[6] ?? "").trim() || undefined,
      lastCommitDate: Number.isFinite(dateSec) ? dateSec * 1000 : undefined,
    })
  }
  return rows
}

function parseStashes(output: string): Git.StashEntry[] {
  const rows: Git.StashEntry[] = []
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split("\x1f")
    const ref = (parts[0] ?? "").trim()
    const indexMatch = /^stash@\{(\d+)\}$/.exec(ref)
    if (!indexMatch) continue
    const index = Number.parseInt(indexMatch[1] ?? "0", 10)
    const dateSec = Number.parseInt(parts[1] ?? "0", 10)
    const subject = (parts[2] ?? "").trim()
    const subjectMatch = /^(?:WIP on|On)\s+([^:]+):\s*(.*)$/.exec(subject)
    rows.push({
      index,
      ref,
      branch: subjectMatch?.[1]?.trim() || "HEAD",
      message: subjectMatch?.[2]?.trim() || subject,
      date: Number.isFinite(dateSec) ? dateSec * 1000 : 0,
    })
  }
  return rows
}

function parseRemotes(output: string): Git.RemoteInfo[] {
  const map = new Map<string, { fetchUrl: string; pushUrl: string }>()
  for (const line of output.split(/\r?\n/)) {
    const match = /^(\S+)\s+(.+?)\s+\((fetch|push)\)$/.exec(line.trim())
    if (!match) continue
    const name = match[1] ?? ""
    const url = (match[2] ?? "").trim()
    const kind = match[3]
    if (!name || !url) continue
    const entry = map.get(name) ?? { fetchUrl: "", pushUrl: "" }
    if (kind === "fetch") entry.fetchUrl = url
    if (kind === "push") entry.pushUrl = url
    map.set(name, entry)
  }
  return [...map.entries()].map(([name, urls]) => ({
    name,
    fetchUrl: urls.fetchUrl || urls.pushUrl,
    pushUrl: urls.pushUrl || urls.fetchUrl,
  }))
}
