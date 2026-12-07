import { batch, createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch, untrack } from "solid-js"
import type {
  GitBranchInfo,
  GitCommitDetail,
  GitCommitEntry,
  GitFileDiff,
  GitFileEntry,
  GitRemoteInfo,
  GitStashEntry,
  GitSummary,
  LocationGetOutput,
  WorktreeDirectory,
} from "@opencode/client/promise"
import { FileIcon } from "@opencode/ui/file-icon"
import { Icon } from "@opencode/ui/icon"
import { Loader } from "@opencode/ui/loader"
import { Tooltip } from "@opencode/ui/tooltip"
import { getDirectory, getFilename } from "@opencode/util/path"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { ServerConnection } from "@/runtime/server/registry"
import { showToast } from "@/shell/notifications/toast"
import { useTabs } from "@/shell/tabs/tabs"
import { GitBranchIcon, SkillsSparkIcon } from "@/workbench/icons"
import { useWorkbench } from "@/workbench/state"
import { GitDiffViewer } from "./diff-viewer"
import { formatGitDate, isValidGitBranchName, isValidGitRemoteName } from "./git-utils"

type GitTab = "changes" | "history" | "branches" | "stash" | "worktrees" | "remotes"

export function GitView() {
  const workbench = useWorkbench()
  const tabs = useTabs()
  const { tr, relativeTime, intl } = useOnethyI18n()

  const [activeTab, setActiveTab] = createSignal<GitTab>("changes")
  const [loading, setLoading] = createSignal(false)
  const [busyKey, setBusyKey] = createSignal<string | undefined>(undefined)
  const [errorMsg, setErrorMsg] = createSignal<string | undefined>(undefined)

  const [summary, setSummary] = createSignal<GitSummary | undefined>(undefined)
  const [projectInfo, setProjectInfo] = createSignal<LocationGetOutput["project"] | undefined>(undefined)
  const [commits, setCommits] = createSignal<readonly GitCommitEntry[]>([])
  const [branches, setBranches] = createSignal<readonly GitBranchInfo[]>([])
  const [stashes, setStashes] = createSignal<readonly GitStashEntry[]>([])
  const [remotes, setRemotes] = createSignal<readonly GitRemoteInfo[]>([])
  const [worktrees, setWorktrees] = createSignal<readonly WorktreeDirectory[]>([])

  // Sync / Header state
  const [pullRebase, setPullRebase] = createSignal(false)
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false)
  const [quickBranchInput, setQuickBranchInput] = createSignal("")

  // Changes tab state
  const [changeFilter, setChangeFilter] = createSignal("")
  const [selectedFile, setSelectedFile] = createSignal<{ path: string; staged: boolean } | undefined>(undefined)
  const [fileDiff, setFileDiff] = createSignal<GitFileDiff | undefined>(undefined)
  const [diffLoading, setDiffLoading] = createSignal(false)
  const [commitMessage, setCommitMessage] = createSignal("")
  const [amendCommit, setAmendCommit] = createSignal(false)
  const [confirmUndoCommit, setConfirmUndoCommit] = createSignal(false)
  const [confirmDiscardKey, setConfirmDiscardKey] = createSignal<string | undefined>(undefined)

  // History tab state
  const [historySearch, setHistorySearch] = createSignal("")
  const [historyLimit, setHistoryLimit] = createSignal(40)
  const [selectedHash, setSelectedHash] = createSignal<string | undefined>(undefined)
  const [commitDetail, setCommitDetail] = createSignal<GitCommitDetail | undefined>(undefined)
  const [commitLoading, setCommitLoading] = createSignal(false)

  // Branches tab state
  const [branchSearch, setBranchSearch] = createSignal("")
  const [newBranchName, setNewBranchName] = createSignal("")
  const [newBranchBase, setNewBranchBase] = createSignal("")
  const [renamingBranch, setRenamingBranch] = createSignal<string | undefined>(undefined)
  const [renameTarget, setRenameTarget] = createSignal("")
  const [confirmDeleteBranch, setConfirmDeleteBranch] = createSignal<{ name: string; force: boolean } | undefined>(
    undefined,
  )

  // Stash tab state
  const [stashMessage, setStashMessage] = createSignal("")
  const [stashIncludeUntracked, setStashIncludeUntracked] = createSignal(true)
  const [confirmDropStash, setConfirmDropStash] = createSignal<number | undefined>(undefined)

  // Worktrees tab state
  const [wtBranch, setWtBranch] = createSignal("")
  const [wtName, setWtName] = createSignal("")
  const [confirmRemoveWt, setConfirmRemoveWt] = createSignal<string | undefined>(undefined)

  // Remotes tab state
  const [remoteName, setRemoteName] = createSignal("")
  const [remoteUrl, setRemoteUrl] = createSignal("")
  const [confirmRemoveRemote, setConfirmRemoveRemote] = createSignal<string | undefined>(undefined)

  let loadGen = 0
  let diffGen = 0
  let commitGen = 0

  const isBusy = createMemo(() => busyKey() !== undefined)
  const totalChanges = createMemo(() => {
    const cur = summary()
    if (!cur) return 0
    return cur.conflicted.length + cur.staged.length + cur.unstaged.length
  })

  const filteredConflicted = createMemo(() => filterEntries(summary()?.conflicted ?? [], changeFilter()))
  const filteredStaged = createMemo(() => filterEntries(summary()?.staged ?? [], changeFilter()))
  const filteredUnstaged = createMemo(() => filterEntries(summary()?.unstaged ?? [], changeFilter()))

  const localBranches = createMemo(() => {
    const query = branchSearch().trim().toLowerCase()
    return branches().filter((b) => !b.remote && (!query || b.name.toLowerCase().includes(query)))
  })
  const remoteBranches = createMemo(() => {
    const query = branchSearch().trim().toLowerCase()
    return branches().filter((b) => b.remote && (!query || b.name.toLowerCase().includes(query)))
  })
  const quickBranches = createMemo(() => {
    const query = quickBranchInput().trim().toLowerCase()
    return branches().filter((b) => !b.remote && (!query || b.name.toLowerCase().includes(query)))
  })

  const fileExistsInOpposite = createMemo(() => {
    const sel = selectedFile()
    const cur = summary()
    if (!sel || !cur) return false
    const pool = sel.staged ? cur.unstaged : cur.staged
    return pool.some((item) => item.path === sel.path)
  })

  // Auto-disarm 2-step confirmations after 4 seconds.
  createEffect(() => {
    const armed =
      confirmUndoCommit() ||
      confirmDiscardKey() !== undefined ||
      confirmDeleteBranch() !== undefined ||
      confirmDropStash() !== undefined ||
      confirmRemoveWt() !== undefined ||
      confirmRemoveRemote() !== undefined
    if (!armed) return
    const timer = setTimeout(() => {
      batch(() => {
        setConfirmUndoCommit(false)
        setConfirmDiscardKey(undefined)
        setConfirmDeleteBranch(undefined)
        setConfirmDropStash(undefined)
        setConfirmRemoveWt(undefined)
        setConfirmRemoveRemote(undefined)
      })
    }, 4500)
    onCleanup(() => clearTimeout(timer))
  })

  const loadDiffForSelection = async (sel: { path: string; staged: boolean } | undefined) => {
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location || !sel) {
      setFileDiff(undefined)
      return
    }
    const gen = ++diffGen
    setDiffLoading(true)
    const res = await ctx.sdk.api.experimental.git
      .diff({ location, path: sel.path, staged: sel.staged ? "true" : "false" })
      .then((out) => ({ ok: true as const, data: out.data }))
      .catch(() => ({ ok: false as const }))
    if (gen !== diffGen) return
    setDiffLoading(false)
    setFileDiff(res.ok ? res.data : undefined)
  }

  const loadCommitDetail = async (hash: string | undefined) => {
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location || !hash) {
      setCommitDetail(undefined)
      return
    }
    const gen = ++commitGen
    setCommitLoading(true)
    const res = await ctx.sdk.api.experimental.git.commit
      .get({ location, hash })
      .then((out) => ({ ok: true as const, data: out.data }))
      .catch(() => ({ ok: false as const }))
    if (gen !== commitGen) return
    setCommitLoading(false)
    setCommitDetail(res.ok ? res.data : undefined)
  }

  const loadAll = async (opts?: { showSpinner?: boolean }) => {
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location) return

    const gen = ++loadGen
    if (opts?.showSpinner) setLoading(true)
    setErrorMsg(undefined)

    const [sumRes, locRes] = await Promise.all([
      ctx.sdk.api.experimental.git
        .summary({ location })
        .then((res) => ({ ok: true as const, data: res.data }))
        .catch((err) => ({ ok: false as const, message: errorText(err) })),
      ctx.sdk.api.location.get({ location }).catch(() => undefined),
    ])

    if (gen !== loadGen) return

    if (!sumRes.ok) {
      batch(() => {
        setLoading(false)
        setErrorMsg(sumRes.message)
      })
      return
    }

    const nextSummary = sumRes.data
    const nextProject = locRes?.project
    if (!nextSummary.isRepo) {
      batch(() => {
        setLoading(false)
        setSummary(nextSummary)
        setProjectInfo(nextProject)
        setCommits([])
        setBranches([])
        setStashes([])
        setRemotes([])
        setWorktrees([])
        setSelectedFile(undefined)
        setFileDiff(undefined)
      })
      return
    }

    const [logRes, branchRes, stashRes, remoteRes, wtRes] = await Promise.all([
      ctx.sdk.api.experimental.git
        .log({ location, limit: historyLimit(), search: historySearch().trim() || undefined })
        .then((res) => res.data)
        .catch(() => [] as GitCommitEntry[]),
      ctx.sdk.api.experimental.git
        .branches({ location })
        .then((res) => res.data)
        .catch(() => [] as GitBranchInfo[]),
      ctx.sdk.api.experimental.git
        .stashes({ location })
        .then((res) => res.data)
        .catch(() => [] as GitStashEntry[]),
      ctx.sdk.api.experimental.git
        .remotes({ location })
        .then((res) => res.data)
        .catch(() => [] as GitRemoteInfo[]),
      nextProject?.id && nextProject.id !== "global"
        ? ctx.sdk.api.worktree.list({ projectID: nextProject.id }).catch(() => [])
        : Promise.resolve([]),
    ])

    if (gen !== loadGen) return

    const curSel = untrack(selectedFile)
    const resolvedSel = pickFileSelection(nextSummary, curSel)
    const curHash = untrack(selectedHash)
    const resolvedHash = logRes.some((c) => c.hash === curHash) ? curHash : logRes[0]?.hash

    batch(() => {
      setLoading(false)
      setSummary(nextSummary)
      setProjectInfo(nextProject)
      setCommits(logRes)
      setBranches(branchRes)
      setStashes(stashRes)
      setRemotes(remoteRes)
      setWorktrees(wtRes)
      setSelectedFile(resolvedSel)
      setSelectedHash(resolvedHash)
    })

    if (resolvedSel) void loadDiffForSelection(resolvedSel)
    if (!resolvedSel) setFileDiff(undefined)
    if (resolvedHash) void loadCommitDetail(resolvedHash)
    if (!resolvedHash) setCommitDetail(undefined)
  }

  createEffect(() => {
    workbench.activeServerCtx()
    workbench.activeDirectory()
    batch(() => {
      setSummary(undefined)
      setSelectedFile(undefined)
      setFileDiff(undefined)
      setSelectedHash(undefined)
      setCommitDetail(undefined)
      setBranchMenuOpen(false)
      setErrorMsg(undefined)
    })
  })

  createEffect(() => {
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    workbench.gitRevision()
    if (!ctx || !location) return
    void untrack(() => loadAll({ showSpinner: !summary() }))
  })

  const runAction = async (
    key: string,
    exec: () => Promise<{ data?: { summary?: string } } | unknown>,
    successTitle: string,
    errorTitle: string,
  ) => {
    if (isBusy()) return false
    setBusyKey(key)
    const outcome = await exec()
      .then((res) => ({ ok: true as const, res }))
      .catch((err) => ({ ok: false as const, message: errorText(err) }))
    setBusyKey(undefined)

    if (!outcome.ok) {
      showToast({ variant: "error", title: errorTitle, description: outcome.message })
      return false
    }

    const resSummary =
      typeof outcome.res === "object" && outcome.res !== null && "data" in outcome.res
        ? (outcome.res as { data?: { summary?: string } }).data?.summary
        : undefined
    showToast({ variant: "success", title: successTitle, description: resSummary })
    workbench.bumpGitRevision()
    return true
  }

  const handleInitRepo = async () => {
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location) return
    await runAction(
      "init",
      () => ctx.sdk.api.vcs.init({ location, provider: "git" }),
      tr("Git repository initialized", "Repositório Git inicializado"),
      tr("Failed to initialize repository", "Falha ao inicializar repositório"),
    )
  }

  const handleFetch = async () => {
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location) return
    await runAction(
      "fetch",
      () => ctx.sdk.api.experimental.git.fetch({ location, prune: true }),
      tr("Fetch completed", "Fetch concluído"),
      tr("Fetch failed", "Falha no Fetch"),
    )
  }

  const handlePull = async () => {
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location) return
    await runAction(
      "pull",
      () => ctx.sdk.api.experimental.git.pull({ location, rebase: pullRebase() }),
      tr("Pull completed", "Pull concluído"),
      tr("Pull failed", "Falha no Pull"),
    )
  }

  const handlePush = async () => {
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    const cur = summary()
    if (!ctx || !location) return
    await runAction(
      "push",
      () => ctx.sdk.api.experimental.git.push({ location, setUpstream: !cur?.upstream }),
      tr("Push completed", "Push concluído"),
      tr("Push failed", "Falha no Push"),
    )
  }

  const handleCommit = async () => {
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    const msg = commitMessage().trim()
    if (!ctx || !location) return
    if (!amendCommit() && (summary()?.staged.length ?? 0) === 0) {
      showToast({
        variant: "default",
        title: tr("No staged changes", "Nenhuma alteração em staged"),
        description: tr("Stage at least one file before committing.", "Prepare ao menos um arquivo antes do commit."),
      })
      return
    }
    if (!msg) {
      showToast({ variant: "default", title: tr("Enter a commit message", "Informe a mensagem do commit") })
      return
    }
    const ok = await runAction(
      "commit",
      () => ctx.sdk.api.experimental.git.commit.create({ location, message: msg, amend: amendCommit() }),
      amendCommit() ? tr("Commit amended", "Commit corrigido (amend)") : tr("Commit created", "Commit criado"),
      tr("Failed to commit", "Falha ao confirmar commit"),
    )
    if (ok) {
      setCommitMessage("")
      setAmendCommit(false)
    }
  }

  const handleUndoLastCommit = async () => {
    if (!confirmUndoCommit()) {
      setConfirmUndoCommit(true)
      return
    }
    setConfirmUndoCommit(false)
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location) return
    await runAction(
      "undo-commit",
      () => ctx.sdk.api.experimental.git.commit.undo({ location }),
      tr("Last commit undone", "Último commit desfeito"),
      tr("Failed to undo commit", "Falha ao desfazer commit"),
    )
  }

  const handleGenerateWithAI = () => {
    const cur = summary()
    const stagedFiles = cur?.staged.map((item) => item.path) ?? []
    const unstagedFiles = cur?.unstaged.map((item) => item.path) ?? []
    const files = stagedFiles.length > 0 ? stagedFiles : unstagedFiles
    const target =
      stagedFiles.length > 0
        ? tr("the staged changes (git diff --cached)", "as alterações preparadas (git diff --cached)")
        : tr("the current changes (git diff)", "as alterações atuais (git diff)")
    const hint = files.length > 0 ? ` (${files.slice(0, 10).join(", ")})` : ""
    const prompt = tr(
      "Analyze {{target}}{{hint}} and generate a concise Conventional Commit message (type(scope): summary).",
      "Analise {{target}}{{hint}} e gere uma mensagem de commit clara no padrão Conventional Commits (type(scope): summary).",
      { target, hint },
    )
    workbench.insertComposerText(prompt)
    showToast({
      variant: "default",
      title: tr("Prompt inserted into composer", "Prompt inserido no composer"),
    })
  }

  const handleDiscard = async (entry: GitFileEntry) => {
    const key = `${entry.staged ? "S" : "W"}:${entry.path}`
    if (confirmDiscardKey() !== key) {
      setConfirmDiscardKey(key)
      return
    }
    setConfirmDiscardKey(undefined)
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location) return
    await runAction(
      "discard",
      () => ctx.sdk.api.experimental.git.discard({ location, paths: [entry.path], untracked: entry.untracked }),
      tr("Change discarded", "Alteração descartada"),
      tr("Failed to discard", "Falha ao descartar alteração"),
    )
  }

  const handleCheckout = async (name: string, create = false, startPoint?: string) => {
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location) return
    const targetName = create ? name.trim() : name
    if (create && !isValidGitBranchName(targetName)) {
      showToast({ variant: "error", title: tr("Invalid branch name", "Nome de branch inválido") })
      return
    }
    const ok = await runAction(
      "branch",
      () =>
        ctx.sdk.api.experimental.git.branch.checkout({
          location,
          name: targetName,
          create,
          startPoint: startPoint?.trim() || undefined,
        }),
      create ? tr("Branch created", "Branch criada") : tr("Branch switched", "Branch alterada"),
      tr("Branch operation failed", "Falha ao alterar branch"),
    )
    if (ok) {
      setBranchMenuOpen(false)
      setQuickBranchInput("")
      if (create) {
        setNewBranchName("")
        setNewBranchBase("")
      }
    }
  }

  const handleDeleteBranch = async (name: string) => {
    const armed = confirmDeleteBranch()
    const force = armed?.name === name ? armed.force : false
    if (!armed || armed.name !== name) {
      setConfirmDeleteBranch({ name, force: false })
      return
    }
    setConfirmDeleteBranch(undefined)
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location) return
    setBusyKey(`del:${name}`)
    const outcome = await ctx.sdk.api.experimental.git.branch
      .delete({ location, name, force })
      .then(() => ({ ok: true as const }))
      .catch((err) => ({ ok: false as const, message: errorText(err) }))
    setBusyKey(undefined)

    if (!outcome.ok) {
      if (!force && /not fully merged/i.test(outcome.message)) {
        setConfirmDeleteBranch({ name, force: true })
        showToast({
          variant: "default",
          title: tr("Branch not merged", "Branch não mesclada"),
          description: tr(
            "Click delete again to force-delete (-D).",
            "Clique novamente no botão de excluir para forçar (-D).",
          ),
        })
        return
      }
      showToast({ variant: "error", title: tr("Failed to delete branch", "Falha ao deletar branch"), description: outcome.message })
      return
    }
    showToast({ variant: "success", title: tr("Branch deleted", "Branch removida"), description: name })
    workbench.bumpGitRevision()
  }

  const handleRenameBranch = async (oldName: string) => {
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    const next = renameTarget().trim()
    if (!ctx || !location || !next || next === oldName) {
      setRenamingBranch(undefined)
      return
    }
    if (!isValidGitBranchName(next)) {
      showToast({ variant: "error", title: tr("Invalid branch name", "Nome de branch inválido") })
      return
    }
    const ok = await runAction(
      `ren:${oldName}`,
      () => ctx.sdk.api.experimental.git.branch.rename({ location, oldName, newName: next }),
      tr("Branch renamed", "Branch renomeada"),
      tr("Failed to rename branch", "Falha ao renomear branch"),
    )
    if (ok) setRenamingBranch(undefined)
  }

  const handleSaveStash = async (e: SubmitEvent) => {
    e.preventDefault()
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location) return
    const ok = await runAction(
      "stash-save",
      () =>
        ctx.sdk.api.experimental.git.stash.save({
          location,
          message: stashMessage().trim() || undefined,
          includeUntracked: stashIncludeUntracked(),
        }),
      tr("Stash saved", "Stash salvo"),
      tr("Failed to save stash", "Falha ao salvar stash"),
    )
    if (ok) setStashMessage("")
  }

  const handleDropStash = async (index: number) => {
    if (confirmDropStash() !== index) {
      setConfirmDropStash(index)
      return
    }
    setConfirmDropStash(undefined)
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location) return
    await runAction(
      `stash-drop:${index}`,
      () => ctx.sdk.api.experimental.git.stash.drop({ location, index }),
      tr("Stash dropped", "Stash removido"),
      tr("Failed to drop stash", "Falha ao remover stash"),
    )
  }

  const handleCreateWorktree = async (e: SubmitEvent) => {
    e.preventDefault()
    const ctx = workbench.activeServerCtx()
    const project = projectInfo()
    if (!ctx || !project) return
    const branch = wtBranch().trim() || undefined
    if (branch && !isValidGitBranchName(branch)) {
      showToast({ variant: "error", title: tr("Invalid branch name", "Nome de branch inválido") })
      return
    }
    const ok = await runAction(
      "wt-create",
      () =>
        ctx.sdk.api.worktree.create({
          projectID: project.id,
          from: project.canonical,
          branch,
          name: wtName().trim() || undefined,
        }),
      tr("Worktree created", "Worktree criado"),
      tr("Failed to create worktree", "Falha ao criar worktree"),
    )
    if (ok) {
      setWtBranch("")
      setWtName("")
    }
  }

  const handleRemoveWorktree = async (directory: string) => {
    if (confirmRemoveWt() !== directory) {
      setConfirmRemoveWt(directory)
      return
    }
    setConfirmRemoveWt(undefined)
    const ctx = workbench.activeServerCtx()
    const project = projectInfo()
    if (!ctx || !project) return
    await runAction(
      "wt-rm",
      () => ctx.sdk.api.worktree.remove({ projectID: project.id, directory, force: false }),
      tr("Worktree removed", "Worktree removido"),
      tr("Failed to remove worktree", "Falha ao remover worktree"),
    )
  }

  const handleAddRemote = async (e: SubmitEvent) => {
    e.preventDefault()
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    const name = remoteName().trim()
    const url = remoteUrl().trim()
    if (!ctx || !location) return
    if (!isValidGitRemoteName(name) || !url) {
      showToast({ variant: "error", title: tr("Enter valid remote name and URL", "Informe nome e URL válidos") })
      return
    }
    const ok = await runAction(
      "remote-add",
      () => ctx.sdk.api.experimental.git.remote.add({ location, name, url }),
      tr("Remote added", "Remote adicionado"),
      tr("Failed to add remote", "Falha ao adicionar remote"),
    )
    if (ok) {
      setRemoteName("")
      setRemoteUrl("")
    }
  }

  const handleRemoveRemote = async (name: string) => {
    if (confirmRemoveRemote() !== name) {
      setConfirmRemoveRemote(name)
      return
    }
    setConfirmRemoveRemote(undefined)
    const ctx = workbench.activeServerCtx()
    const location = workbench.activeLocation()
    if (!ctx || !location) return
    await runAction(
      `remote-rm:${name}`,
      () => ctx.sdk.api.experimental.git.remote.remove({ location, name }),
      tr("Remote removed", "Remote removido"),
      tr("Failed to remove remote", "Falha ao remover remote"),
    )
  }

  const renderFileRow = (entry: GitFileEntry) => {
    const selected = () => selectedFile()?.path === entry.path && selectedFile()?.staged === entry.staged
    const discardKey = `${entry.staged ? "S" : "W"}:${entry.path}`
    const isDiscardArmed = () => confirmDiscardKey() === discardKey
    const parent = getDirectory(entry.path).replace(/\/+$/, "")

    return (
      <div
        role="button"
        tabIndex={0}
        title={entry.originalPath ? `${entry.originalPath} -> ${entry.path}` : entry.path}
        class="group/row flex h-7.5 cursor-pointer items-center gap-1.5 rounded-[5px] px-2 text-[12px] transition-colors hover:bg-v2-overlay-simple-overlay-hover"
        classList={{ "bg-v2-overlay-simple-overlay-pressed": selected() }}
        onClick={() => {
          const next = { path: entry.path, staged: entry.staged }
          setSelectedFile(next)
          void loadDiffForSelection(next)
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return
          e.preventDefault()
          const next = { path: entry.path, staged: entry.staged }
          setSelectedFile(next)
          void loadDiffForSelection(next)
        }}
      >
        <FileIcon node={{ path: entry.path, type: "file" }} class="size-4 shrink-0" />
        <div class="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden">
          <span class={`truncate font-medium ${toneForCode(entry.code)}`} classList={{ "line-through": entry.code === "D" }}>
            {getFilename(entry.path) || entry.path}
          </span>
          <Show when={parent}>
            <span class="truncate text-[10.5px] text-v2-text-text-faint">{parent}</span>
          </Show>
        </div>

        <Show when={entry.additions > 0 || entry.deletions > 0}>
          <span class="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums group-hover/row:hidden">
            <Show when={entry.additions > 0}>
              <span class="text-v2-state-fg-success">+{entry.additions}</span>
            </Show>
            <Show when={entry.deletions > 0}>
              <span class="text-v2-state-fg-danger">-{entry.deletions}</span>
            </Show>
          </span>
        </Show>

        <div
          class="flex shrink-0 items-center gap-0.5 transition-opacity"
          classList={{
            "opacity-100": isDiscardArmed(),
            "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100": !isDiscardArmed(),
          }}
        >
          <Show
            when={entry.staged}
            fallback={
              <>
                <Tooltip
                  placement="top"
                  value={isDiscardArmed() ? tr("Click again to discard", "Clique novamente para descartar") : tr("Discard", "Descartar")}
                >
                  <button
                    type="button"
                    disabled={isBusy()}
                    class="flex size-5 items-center justify-center rounded-[4px]"
                    classList={{
                      "bg-v2-state-bg-danger text-v2-state-fg-danger": isDiscardArmed(),
                      "text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-state-fg-danger":
                        !isDiscardArmed(),
                    }}
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleDiscard(entry)
                    }}
                  >
                    <Icon name={isDiscardArmed() ? "outline-hexagonal-warning" : "outline-undo"} size="small" class="size-3.5" />
                  </button>
                </Tooltip>
                <Tooltip placement="top" value={tr("Stage", "Preparar")}>
                  <button
                    type="button"
                    disabled={isBusy()}
                    class="flex size-5 items-center justify-center rounded-[4px] text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                    onClick={(e) => {
                      e.stopPropagation()
                      const ctx = workbench.activeServerCtx()
                      const location = workbench.activeLocation()
                      if (!ctx || !location) return
                      void runAction(
                        `stage:${entry.path}`,
                        () => ctx.sdk.api.experimental.git.stage({ location, paths: [entry.path] }),
                        tr("File staged", "Arquivo preparado"),
                        tr("Failed to stage", "Falha ao preparar arquivo"),
                      )
                    }}
                  >
                    <Icon name="plus" size="small" class="size-3.5" />
                  </button>
                </Tooltip>
              </>
            }
          >
            <Tooltip placement="top" value={tr("Unstage", "Despreparar")}>
              <button
                type="button"
                disabled={isBusy()}
                class="flex size-5 items-center justify-center rounded-[4px] text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                onClick={(e) => {
                  e.stopPropagation()
                  const ctx = workbench.activeServerCtx()
                  const location = workbench.activeLocation()
                  if (!ctx || !location) return
                  void runAction(
                    `unstage:${entry.path}`,
                    () => ctx.sdk.api.experimental.git.unstage({ location, paths: [entry.path] }),
                    tr("File unstaged", "Arquivo despreparado"),
                    tr("Failed to unstage", "Falha ao despreparar arquivo"),
                  )
                }}
              >
                <Icon name="minus" size="small" class="size-3.5" />
              </button>
            </Tooltip>
          </Show>
        </div>

        <span class={`w-3.5 shrink-0 text-center font-mono text-[10.5px] font-semibold ${toneForCode(entry.code)}`}>
          {entry.code}
        </span>
      </div>
    )
  }

  return (
    <div data-slot="agents-mgmt-page" class="flex min-h-0 flex-1 flex-col self-stretch overflow-hidden bg-v2-background-bg-base">
      <Show
        when={workbench.activeServerCtx() && workbench.activeDirectory()}
        fallback={
          <div class="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <GitBranchIcon size={28} class="text-v2-icon-icon-muted" />
            <div class="text-[14px] font-semibold text-v2-text-text-base">
              {tr("No open project workspace", "Nenhum projeto aberto")}
            </div>
            <p class="max-w-sm text-[12.5px] text-v2-text-text-muted">
              {tr(
                "Select or open a project in the sidebar to manage commits, branches, stashes, worktrees, and remotes.",
                "Selecione ou abra um projeto na barra lateral para gerenciar commits, branches, stashes, worktrees e remotes.",
              )}
            </p>
          </div>
        }
      >
        <Show
          when={!loading() || summary()}
          fallback={
            <div class="flex flex-1 items-center justify-center gap-2 text-[13px] text-v2-text-text-muted">
              <Loader width={16} height={16} />
              <span>{tr("Loading Git repository...", "Carregando repositório Git...")}</span>
            </div>
          }
        >
          <Show
            when={summary()?.isRepo}
            fallback={
              <div class="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <div class="flex size-12 items-center justify-center rounded-xl border border-v2-border-border-muted bg-v2-background-bg-layer-01 text-v2-icon-icon-muted">
                  <GitBranchIcon size={22} />
                </div>
                <div class="text-[15px] font-semibold text-v2-text-text-base">
                  {tr("Git repository not initialized", "Repositório Git não inicializado")}
                </div>
                <p class="max-w-md text-[12.5px] text-v2-text-text-muted">{workbench.activeDirectory()}</p>
                <button
                  type="button"
                  disabled={isBusy()}
                  class="mt-1 inline-flex h-8.5 items-center gap-2 rounded-[6px] bg-v2-background-bg-accent px-4 text-[12.5px] font-medium text-v2-text-text-inverse hover:opacity-90 disabled:opacity-50"
                  onClick={() => void handleInitRepo()}
                >
                  <Show when={busyKey() === "init"} fallback={<GitBranchIcon size={14} />}>
                    <Loader width={13} height={13} />
                  </Show>
                  <span>{tr("Initialize Git Repository", "Inicializar Repositório Git")}</span>
                </button>
                <Show when={errorMsg()}>
                  {(msg) => <div class="text-[12px] text-v2-state-fg-danger">{msg()}</div>}
                </Show>
              </div>
            }
          >
            {/* Header */}
            <div class="shrink-0 border-b border-v2-border-border-muted bg-v2-background-bg-base px-5 pt-4 pb-3">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex min-w-0 items-center gap-3">
                  <div class="flex size-9 shrink-0 items-center justify-center rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-01 text-v2-text-text-accent">
                    <GitBranchIcon size={18} />
                  </div>
                  <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2">
                      <h1 class="text-[17px] font-semibold tracking-[-0.02em] text-v2-text-text-base">
                        {getFilename(summary()?.root || workbench.activeDirectory() || "") || "Git"}
                      </h1>
                      <div class="relative">
                        <button
                          type="button"
                          class="inline-flex h-6.5 items-center gap-1.5 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 text-[12px] font-medium text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                          onClick={() => setBranchMenuOpen((prev) => !prev)}
                        >
                          <GitBranchIcon size={12} class="text-v2-text-text-accent" />
                          <span>
                            {summary()?.detached
                              ? tr("Detached HEAD", "HEAD destacado")
                              : summary()?.branch || (summary()?.unborn ? "HEAD (initial)" : "HEAD")}
                          </span>
                          <Icon name="chevron-down" size="small" class="size-3 text-v2-icon-icon-muted" />
                        </button>

                        <Show when={branchMenuOpen()}>
                          <div class="absolute top-full left-0 z-30 mt-1 w-72 rounded-[8px] border border-v2-border-border-base bg-v2-background-bg-layer-01 p-2 shadow-lg">
                            <form
                              class="flex items-center gap-1"
                              onSubmit={(e) => {
                                e.preventDefault()
                                if (quickBranchInput().trim()) void handleCheckout(quickBranchInput(), true)
                              }}
                            >
                              <input
                                type="text"
                                value={quickBranchInput()}
                                placeholder={tr("Switch or create branch...", "Trocar ou criar branch...")}
                                class="h-7 min-w-0 flex-1 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2 text-[11.5px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                                onInput={(e) => setQuickBranchInput(e.currentTarget.value)}
                              />
                              <Show when={quickBranchInput().trim() && !quickBranches().some((b) => b.name === quickBranchInput().trim())}>
                                <button
                                  type="submit"
                                  class="h-7 rounded-[5px] bg-v2-background-bg-accent px-2 text-[11px] font-medium text-v2-text-text-inverse"
                                >
                                  {tr("Create", "Criar")}
                                </button>
                              </Show>
                            </form>
                            <div class="mt-1.5 max-h-52 overflow-y-auto">
                              <For each={quickBranches()}>
                                {(b) => (
                                  <button
                                    type="button"
                                    class="flex h-6.5 w-full items-center justify-between rounded-[4px] px-2 text-left text-[11.5px] hover:bg-v2-overlay-simple-overlay-hover"
                                    classList={{ "font-semibold text-v2-text-text-base": b.current, "text-v2-text-text-muted": !b.current }}
                                    onClick={() => void handleCheckout(b.name)}
                                  >
                                    <span class="truncate">{b.name}</span>
                                    <Show when={b.current}>
                                      <Icon name="check" size="small" class="size-3 text-v2-text-text-accent" />
                                    </Show>
                                  </button>
                                )}
                              </For>
                            </div>
                          </div>
                        </Show>
                      </div>

                      <Show when={summary()?.upstream}>
                        <span class="rounded bg-v2-background-bg-layer-02 px-1.5 py-0.5 font-mono text-[10.5px] text-v2-text-text-muted">
                          {summary()?.upstream}
                        </span>
                      </Show>
                      <Show when={(summary()?.ahead ?? 0) > 0}>
                        <span class="rounded bg-v2-state-bg-info px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-v2-state-fg-info">
                          ↑{summary()?.ahead}
                        </span>
                      </Show>
                      <Show when={(summary()?.behind ?? 0) > 0}>
                        <span class="rounded bg-v2-state-bg-warning px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-v2-state-fg-warning">
                          ↓{summary()?.behind}
                        </span>
                      </Show>
                      <Show when={summary()?.merging}>
                        <span class="rounded bg-v2-state-bg-danger px-1.5 py-0.5 text-[10px] font-semibold text-v2-state-fg-danger">
                          MERGING
                        </span>
                      </Show>
                      <Show when={summary()?.rebasing}>
                        <span class="rounded bg-v2-state-bg-warning px-1.5 py-0.5 text-[10px] font-semibold text-v2-state-fg-warning">
                          REBASING
                        </span>
                      </Show>
                    </div>
                    <div class="mt-0.5 truncate font-mono text-[11.5px] text-v2-text-text-faint">
                      {summary()?.root || workbench.activeDirectory()}
                    </div>
                  </div>
                </div>

                <div class="flex shrink-0 flex-wrap items-center gap-1.5">
                  <label class="me-1 inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-v2-text-text-muted">
                    <input
                      type="checkbox"
                      checked={pullRebase()}
                      onChange={(e) => setPullRebase(e.currentTarget.checked)}
                    />
                    <span>Rebase</span>
                  </label>
                  <button
                    type="button"
                    disabled={isBusy()}
                    class="inline-flex h-7.5 items-center gap-1.5 rounded-[6px] border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2.5 text-[12px] font-medium text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover disabled:opacity-45"
                    onClick={() => void handleFetch()}
                  >
                    <Show when={busyKey() === "fetch"}>
                      <Loader width={12} height={12} />
                    </Show>
                    <span>Fetch</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy()}
                    class="inline-flex h-7.5 items-center gap-1.5 rounded-[6px] border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2.5 text-[12px] font-medium text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover disabled:opacity-45"
                    onClick={() => void handlePull()}
                  >
                    <Show when={busyKey() === "pull"}>
                      <Loader width={12} height={12} />
                    </Show>
                    <span>Pull</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy()}
                    class="inline-flex h-7.5 items-center gap-1.5 rounded-[6px] bg-v2-background-bg-accent px-3 text-[12px] font-medium text-v2-text-text-inverse hover:opacity-90 disabled:opacity-45"
                    onClick={() => void handlePush()}
                  >
                    <Show when={busyKey() === "push"}>
                      <Loader width={12} height={12} />
                    </Show>
                    <span>{summary()?.upstream ? "Push" : tr("Publish Branch", "Publicar Branch")}</span>
                  </button>
                  <Tooltip placement="bottom" value={tr("Refresh", "Atualizar")}>
                    <button
                      type="button"
                      disabled={isBusy()}
                      class="flex size-7.5 items-center justify-center rounded-[6px] border border-v2-border-border-base bg-v2-background-bg-layer-01 text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base disabled:opacity-45"
                      onClick={() => void loadAll()}
                    >
                      <Icon name="refresh" size="small" class="size-3.5" />
                    </button>
                  </Tooltip>
                </div>
              </div>

              {/* Inner tabs */}
              <div class="mt-3 flex flex-wrap items-center gap-1">
                <For
                  each={[
                    { id: "changes" as const, label: tr("Changes", "Alterações"), count: totalChanges() },
                    { id: "history" as const, label: tr("History", "Histórico"), count: commits().length },
                    { id: "branches" as const, label: "Branches", count: localBranches().length },
                    { id: "stash" as const, label: "Stash", count: stashes().length },
                    { id: "worktrees" as const, label: "Worktrees", count: worktrees().length },
                    { id: "remotes" as const, label: "Remotes", count: remotes().length },
                  ]}
                >
                  {(tab) => (
                    <button
                      type="button"
                      class="inline-flex h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium transition-colors"
                      classList={{
                        "bg-v2-overlay-simple-overlay-pressed text-v2-text-text-base": activeTab() === tab.id,
                        "text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base":
                          activeTab() !== tab.id,
                      }}
                      onClick={() => setActiveTab(tab.id)}
                    >
                      <span>{tab.label}</span>
                      <span class="rounded-full bg-v2-background-bg-layer-02 px-1.5 py-0.5 font-mono text-[10px] leading-none text-v2-text-text-muted">
                        {tab.count}
                      </span>
                    </button>
                  )}
                </For>
              </div>
            </div>

            {/* Body */}
            <div class="min-h-0 flex-1 overflow-hidden p-4">
              <Switch>
                {/* TAB 1: CHANGES + DIFF */}
                <Match when={activeTab() === "changes"}>
                  <div class="grid h-full min-h-0 grid-cols-1 gap-4 lg:grid-cols-[340px_1fr]">
                    <div class="flex min-h-0 flex-col gap-3 overflow-hidden rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3">
                      <div class="flex flex-col gap-2">
                        <textarea
                          rows={3}
                          value={commitMessage()}
                          disabled={isBusy()}
                          placeholder={tr(
                            "Commit message (Ctrl+Enter to commit)...",
                            "Mensagem do commit (Ctrl+Enter para confirmar)...",
                          )}
                          class="w-full resize-none rounded-[6px] border border-v2-border-border-base bg-v2-background-bg-deep px-2.5 py-2 text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                          onInput={(e) => setCommitMessage(e.currentTarget.value)}
                          onKeyDown={(e) => {
                            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                              e.preventDefault()
                              void handleCommit()
                            }
                          }}
                        />

                        <div class="flex items-center justify-between gap-2">
                          <label class="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-v2-text-text-muted">
                            <input
                              type="checkbox"
                              checked={amendCommit()}
                              onChange={(e) => setAmendCommit(e.currentTarget.checked)}
                            />
                            <span>Amend</span>
                          </label>
                          <button
                            type="button"
                            disabled={isBusy() || commits().length < 2}
                            class="text-[11px] font-medium transition-colors disabled:opacity-40"
                            classList={{
                              "text-v2-state-fg-danger": confirmUndoCommit(),
                              "text-v2-text-text-muted hover:text-v2-text-text-base": !confirmUndoCommit(),
                            }}
                            onClick={() => void handleUndoLastCommit()}
                          >
                            {confirmUndoCommit()
                              ? tr("Confirm Undo HEAD~1?", "Confirmar desfazer HEAD~1?")
                              : tr("Undo last commit", "Desfazer último commit")}
                          </button>
                        </div>

                        <div class="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={
                              isBusy() ||
                              !commitMessage().trim() ||
                              (!amendCommit() && (summary()?.staged.length ?? 0) === 0)
                            }
                            class="flex h-7.5 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[5px] bg-v2-background-bg-accent px-3 text-[12px] font-medium text-v2-text-text-inverse hover:opacity-90 disabled:opacity-45"
                            onClick={() => void handleCommit()}
                          >
                            <span>
                              {amendCommit()
                                ? tr("Amend Commit", "Corrigir Commit")
                                : `Commit (${summary()?.staged.length ?? 0})`}
                            </span>
                          </button>
                          <button
                            type="button"
                            class="flex h-7.5 shrink-0 items-center gap-1 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[11.5px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                            onClick={handleGenerateWithAI}
                          >
                            <SkillsSparkIcon size={13} class="text-v2-text-text-accent" />
                            <span>{tr("AI", "IA")}</span>
                          </button>
                        </div>
                      </div>

                      <input
                        type="text"
                        value={changeFilter()}
                        placeholder={tr("Filter changed files...", "Filtrar arquivos alterados...")}
                        class="h-7 w-full shrink-0 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2.5 text-[11.5px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                        onInput={(e) => setChangeFilter(e.currentTarget.value)}
                      />

                      <div class="min-h-0 flex-1 space-y-3 overflow-y-auto pe-0.5">
                        <Show when={filteredConflicted().length > 0}>
                          <div>
                            <div class="mb-1 flex items-center justify-between px-1 text-[11px] font-semibold uppercase text-v2-state-fg-danger">
                              <span>{tr("Conflicts", "Conflitos")} ({filteredConflicted().length})</span>
                            </div>
                            <For each={filteredConflicted()}>{(entry) => renderFileRow(entry)}</For>
                          </div>
                        </Show>

                        <div>
                          <div class="mb-1 flex items-center justify-between px-1 text-[11px] font-semibold uppercase text-v2-text-text-muted">
                            <span>Staged ({filteredStaged().length})</span>
                            <Show when={(summary()?.staged.length ?? 0) > 0}>
                              <button
                                type="button"
                                class="text-[10.5px] font-medium text-v2-text-text-accent hover:underline"
                                onClick={() => {
                                  const ctx = workbench.activeServerCtx()
                                  const location = workbench.activeLocation()
                                  if (!ctx || !location) return
                                  void runAction(
                                    "unstage-all",
                                    () => ctx.sdk.api.experimental.git.unstage({ location, all: true }),
                                    tr("All files unstaged", "Todos os arquivos despreparados"),
                                    tr("Failed to unstage all", "Falha ao despreparar todos"),
                                  )
                                }}
                              >
                                {tr("Unstage All", "Despreparar Tudo")}
                              </button>
                            </Show>
                          </div>
                          <Show
                            when={filteredStaged().length > 0}
                            fallback={
                              <div class="px-2 py-1 text-[11px] text-v2-text-text-faint">
                                {tr("No staged changes.", "Nada em staged.")}
                              </div>
                            }
                          >
                            <For each={filteredStaged()}>{(entry) => renderFileRow(entry)}</For>
                          </Show>
                        </div>

                        <div>
                          <div class="mb-1 flex items-center justify-between px-1 text-[11px] font-semibold uppercase text-v2-text-text-muted">
                            <span>{tr("Changes", "Alterações")} ({filteredUnstaged().length})</span>
                            <Show when={(summary()?.unstaged.length ?? 0) > 0}>
                              <button
                                type="button"
                                class="text-[10.5px] font-medium text-v2-text-text-accent hover:underline"
                                onClick={() => {
                                  const ctx = workbench.activeServerCtx()
                                  const location = workbench.activeLocation()
                                  if (!ctx || !location) return
                                  void runAction(
                                    "stage-all",
                                    () => ctx.sdk.api.experimental.git.stage({ location, all: true }),
                                    tr("All files staged", "Todos os arquivos preparados"),
                                    tr("Failed to stage all", "Falha ao preparar todos"),
                                  )
                                }}
                              >
                                {tr("Stage All", "Preparar Tudo")}
                              </button>
                            </Show>
                          </div>
                          <Show
                            when={filteredUnstaged().length > 0}
                            fallback={
                              <div class="px-2 py-1 text-[11px] text-v2-text-text-faint">
                                {tr("Working tree clean.", "Nenhuma alteração pendente.")}
                              </div>
                            }
                          >
                            <For each={filteredUnstaged()}>{(entry) => renderFileRow(entry)}</For>
                          </Show>
                        </div>
                      </div>
                    </div>

                    <div class="flex min-h-0 flex-col">
                      <Show
                        when={selectedFile()}
                        fallback={
                          <div class="flex flex-1 flex-col items-center justify-center rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-6 text-center text-[12.5px] text-v2-text-text-faint">
                            {tr("Select a changed file on the left to inspect its diff.", "Selecione um arquivo alterado à esquerda para visualizar o diff.")}
                          </div>
                        }
                      >
                        {(sel) => (
                          <GitDiffViewer
                            file={sel().path}
                            staged={sel().staged}
                            patch={fileDiff()?.patch ?? ""}
                            additions={fileDiff()?.additions}
                            deletions={fileDiff()?.deletions}
                            binary={fileDiff()?.binary}
                            truncated={fileDiff()?.truncated}
                            loading={diffLoading()}
                            onOpenFile={() => void workbench.openFile(sel().path, { edit: true })}
                            onToggleStaged={
                              fileExistsInOpposite()
                                ? () => {
                                    const next = { path: sel().path, staged: !sel().staged }
                                    setSelectedFile(next)
                                    void loadDiffForSelection(next)
                                  }
                                : undefined
                            }
                            toggleLabel={
                              sel().staged
                                ? tr("View Working Diff", "Ver Diff Local")
                                : tr("View Staged Diff", "Ver Diff Staged")
                            }
                          />
                        )}
                      </Show>
                    </div>
                  </div>
                </Match>

                {/* TAB 2: HISTORY */}
                <Match when={activeTab() === "history"}>
                  <div class="grid h-full min-h-0 grid-cols-1 gap-4 lg:grid-cols-[360px_1fr]">
                    <div class="flex min-h-0 flex-col gap-2 overflow-hidden rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3">
                      <form
                        class="flex items-center gap-1.5"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void loadAll()
                        }}
                      >
                        <input
                          type="text"
                          value={historySearch()}
                          placeholder={tr("Search commit message...", "Buscar mensagem de commit...")}
                          class="h-7.5 min-w-0 flex-1 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2.5 text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                          onInput={(e) => setHistorySearch(e.currentTarget.value)}
                        />
                        <button
                          type="submit"
                          class="h-7.5 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[11.5px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                        >
                          {tr("Search", "Buscar")}
                        </button>
                      </form>

                      <div class="min-h-0 flex-1 space-y-1 overflow-y-auto">
                        <Show
                          when={commits().length > 0}
                          fallback={
                            <div class="p-4 text-center text-[12px] text-v2-text-text-faint">
                              {tr("No commits found.", "Nenhum commit encontrado.")}
                            </div>
                          }
                        >
                          <For each={commits()}>
                            {(c) => (
                              <button
                                type="button"
                                class="flex w-full flex-col gap-1 rounded-[6px] border border-transparent px-2.5 py-2 text-left transition-colors hover:bg-v2-overlay-simple-overlay-hover"
                                classList={{ "border-v2-border-border-base bg-v2-overlay-simple-overlay-pressed": selectedHash() === c.hash }}
                                onClick={() => {
                                  setSelectedHash(c.hash)
                                  void loadCommitDetail(c.hash)
                                }}
                              >
                                <div class="flex items-center justify-between gap-2">
                                  <span class="truncate text-[12px] font-medium text-v2-text-text-base">{c.subject}</span>
                                  <span class="shrink-0 font-mono text-[10.5px] text-v2-text-text-faint">{c.shortHash}</span>
                                </div>
                                <div class="flex flex-wrap items-center gap-1.5 text-[10.5px] text-v2-text-text-muted">
                                  <span>{c.authorName}</span>
                                  <span>·</span>
                                  <span>{relativeTime(Number(c.date))}</span>
                                  <For each={c.refs.slice(0, 3)}>
                                    {(r) => (
                                      <span class="rounded bg-v2-background-bg-layer-02 px-1.5 py-0.5 font-mono text-[9.5px] text-v2-text-text-accent">
                                        {r}
                                      </span>
                                    )}
                                  </For>
                                </div>
                              </button>
                            )}
                          </For>
                          <Show when={commits().length >= historyLimit() && historyLimit() < 100}>
                            <button
                              type="button"
                              class="mt-2 h-7 w-full rounded-[5px] border border-v2-border-border-base text-[11.5px] text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover"
                              onClick={() => {
                                setHistoryLimit((n) => Math.min(100, n + 30))
                                void loadAll()
                              }}
                            >
                              {tr("Load more commits", "Carregar mais commits")}
                            </button>
                          </Show>
                        </Show>
                      </div>
                    </div>

                    <div class="flex min-h-0 flex-col gap-3 overflow-hidden">
                      <Show
                        when={commitDetail()}
                        fallback={
                          <div class="flex flex-1 items-center justify-center rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-6 text-[12.5px] text-v2-text-text-faint">
                            {commitLoading()
                              ? tr("Loading commit details...", "Carregando detalhes do commit...")
                              : tr("Select a commit on the left to inspect its diff.", "Selecione um commit à esquerda.")}
                          </div>
                        }
                      >
                        {(detail) => (
                          <>
                            <div class="shrink-0 rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3">
                              <div class="flex items-start justify-between gap-2">
                                <div class="min-w-0">
                                  <div class="text-[14px] font-semibold text-v2-text-text-base">{detail().commit.subject}</div>
                                  <Show when={detail().commit.body}>
                                    <pre class="mt-1.5 font-sans text-[12px] whitespace-pre-wrap text-v2-text-text-muted">
                                      {detail().commit.body}
                                    </pre>
                                  </Show>
                                  <div class="mt-2 flex flex-wrap items-center gap-2 text-[11.5px] text-v2-text-text-muted">
                                    <span>{detail().commit.authorName} &lt;{detail().commit.authorEmail}&gt;</span>
                                    <span>·</span>
                                    <span>{formatGitDate(detail().commit.date, intl())}</span>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  class="shrink-0 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 font-mono text-[11px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(detail().commit.hash).catch(() => undefined)
                                    showToast({ variant: "success", title: tr("Hash copied", "Hash copiado") })
                                  }}
                                >
                                  {detail().commit.shortHash}
                                </button>
                              </div>
                              <Show when={detail().files.length > 0}>
                                <div class="mt-2.5 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto border-t border-v2-border-border-muted pt-2">
                                  <For each={detail().files}>
                                    {(f) => (
                                      <span class="inline-flex items-center gap-1 rounded bg-v2-background-bg-deep px-2 py-0.5 font-mono text-[10.5px] text-v2-text-text-muted">
                                        <span>{f.path}</span>
                                        <Show when={f.additions > 0}>
                                          <span class="text-v2-state-fg-success">+{f.additions}</span>
                                        </Show>
                                        <Show when={f.deletions > 0}>
                                          <span class="text-v2-state-fg-danger">-{f.deletions}</span>
                                        </Show>
                                      </span>
                                    )}
                                  </For>
                                </div>
                              </Show>
                            </div>

                            <GitDiffViewer
                              file={`${detail().commit.shortHash} (${detail().files.length} files)`}
                              patch={detail().patch}
                              truncated={detail().truncated}
                              loading={commitLoading()}
                            />
                          </>
                        )}
                      </Show>
                    </div>
                  </div>
                </Match>

                {/* TAB 3: BRANCHES */}
                <Match when={activeTab() === "branches"}>
                  <div class="flex h-full min-h-0 flex-col gap-3 overflow-y-auto">
                    <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
                      <form
                        class="flex flex-wrap items-center gap-2 rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void handleCheckout(newBranchName(), true, newBranchBase())
                        }}
                      >
                        <input
                          type="text"
                          value={newBranchName()}
                          placeholder={tr("New branch name...", "Nome da nova branch...")}
                          class="h-7.5 min-w-[160px] flex-1 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2.5 text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                          onInput={(e) => setNewBranchName(e.currentTarget.value)}
                        />
                        <input
                          type="text"
                          value={newBranchBase()}
                          placeholder={tr("From ref (optional)", "Base ref (opcional)")}
                          class="h-7.5 w-40 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2.5 text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                          onInput={(e) => setNewBranchBase(e.currentTarget.value)}
                        />
                        <button
                          type="submit"
                          disabled={isBusy() || !newBranchName().trim()}
                          class="h-7.5 rounded-[5px] bg-v2-background-bg-accent px-3 text-[12px] font-medium text-v2-text-text-inverse disabled:opacity-45"
                        >
                          {tr("Create Branch", "Criar Branch")}
                        </button>
                      </form>

                      <div class="flex items-center rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3">
                        <input
                          type="text"
                          value={branchSearch()}
                          placeholder={tr("Filter local and remote branches...", "Filtrar branches locais e remotas...")}
                          class="h-7.5 w-full rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2.5 text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                          onInput={(e) => setBranchSearch(e.currentTarget.value)}
                        />
                      </div>
                    </div>

                    <div class="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-2">
                      <div class="flex min-h-0 flex-col rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3">
                        <div class="mb-2 text-[12px] font-semibold text-v2-text-text-base">
                          {tr("Local Branches", "Branches Locais")} ({localBranches().length})
                        </div>
                        <div class="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
                          <For each={localBranches()}>
                            {(b) => (
                              <div class="flex items-center justify-between gap-2 rounded-[6px] border border-v2-border-border-muted/60 bg-v2-background-bg-base px-3 py-2">
                                <div class="min-w-0 flex-1">
                                  <Show
                                    when={renamingBranch() === b.name}
                                    fallback={
                                      <div class="flex flex-wrap items-center gap-1.5">
                                        <span class="font-mono text-[12px] font-semibold text-v2-text-text-base">{b.name}</span>
                                        <Show when={b.current}>
                                          <span class="rounded bg-v2-background-bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-v2-text-text-accent">
                                            {tr("Current", "Atual")}
                                          </span>
                                        </Show>
                                        <Show when={b.ahead > 0}>
                                          <span class="font-mono text-[10.5px] text-v2-state-fg-info">↑{b.ahead}</span>
                                        </Show>
                                        <Show when={b.behind > 0}>
                                          <span class="font-mono text-[10.5px] text-v2-state-fg-warning">↓{b.behind}</span>
                                        </Show>
                                      </div>
                                    }
                                  >
                                    <form
                                      class="flex items-center gap-1.5"
                                      onSubmit={(e) => {
                                        e.preventDefault()
                                        void handleRenameBranch(b.name)
                                      }}
                                    >
                                      <input
                                        type="text"
                                        value={renameTarget()}
                                        class="h-6.5 min-w-0 flex-1 rounded border border-v2-border-border-base bg-v2-background-bg-deep px-2 text-[11.5px] text-v2-text-text-base"
                                        onInput={(e) => setRenameTarget(e.currentTarget.value)}
                                      />
                                      <button type="submit" class="h-6.5 rounded bg-v2-background-bg-accent px-2 text-[11px] text-v2-text-text-inverse">
                                        {tr("Save", "Salvar")}
                                      </button>
                                      <button
                                        type="button"
                                        class="h-6.5 rounded border border-v2-border-border-base px-2 text-[11px]"
                                        onClick={() => setRenamingBranch(undefined)}
                                      >
                                        {tr("Cancel", "Cancelar")}
                                      </button>
                                    </form>
                                  </Show>
                                  <Show when={b.lastCommitSubject}>
                                    <div class="mt-0.5 truncate text-[11px] text-v2-text-text-faint">
                                      {b.lastCommitHash} · {b.lastCommitSubject}
                                    </div>
                                  </Show>
                                </div>

                                <div class="flex shrink-0 items-center gap-1">
                                  <Show when={!b.current}>
                                    <button
                                      type="button"
                                      disabled={isBusy()}
                                      class="h-6.5 rounded-[5px] border border-v2-border-border-base px-2 text-[11px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                                      onClick={() => void handleCheckout(b.name)}
                                    >
                                      Checkout
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy()}
                                      class="h-6.5 rounded-[5px] border border-v2-border-border-base px-2 text-[11px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                                      onClick={() => {
                                        const ctx = workbench.activeServerCtx()
                                        const location = workbench.activeLocation()
                                        if (!ctx || !location) return
                                        void runAction(
                                          `merge:${b.name}`,
                                          () => ctx.sdk.api.experimental.git.branch.merge({ location, source: b.name }),
                                          tr("Branch merged", "Merge concluído"),
                                          tr("Merge failed", "Falha no merge"),
                                        )
                                      }}
                                    >
                                      Merge
                                    </button>
                                  </Show>
                                  <button
                                    type="button"
                                    disabled={isBusy()}
                                    class="h-6.5 rounded-[5px] border border-v2-border-border-base px-2 text-[11px] text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover"
                                    onClick={() => {
                                      setRenamingBranch(b.name)
                                      setRenameTarget(b.name)
                                    }}
                                  >
                                    {tr("Rename", "Renomear")}
                                  </button>
                                  <Show when={!b.current}>
                                    <button
                                      type="button"
                                      disabled={isBusy()}
                                      class="h-6.5 rounded-[5px] border border-v2-border-border-base px-2 text-[11px]"
                                      classList={{
                                        "border-v2-state-border-danger bg-v2-state-bg-danger text-v2-state-fg-danger":
                                          confirmDeleteBranch()?.name === b.name,
                                        "text-v2-text-text-muted hover:text-v2-state-fg-danger":
                                          confirmDeleteBranch()?.name !== b.name,
                                      }}
                                      onClick={() => void handleDeleteBranch(b.name)}
                                    >
                                      {confirmDeleteBranch()?.name === b.name
                                        ? confirmDeleteBranch()?.force
                                          ? tr("Force (-D)?", "Forçar (-D)?")
                                          : tr("Confirm?", "Confirmar?")
                                        : tr("Delete", "Excluir")}
                                    </button>
                                  </Show>
                                </div>
                              </div>
                            )}
                          </For>
                        </div>
                      </div>

                      <div class="flex min-h-0 flex-col rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3">
                        <div class="mb-2 text-[12px] font-semibold text-v2-text-text-base">
                          {tr("Remote Branches", "Branches Remotas")} ({remoteBranches().length})
                        </div>
                        <div class="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
                          <Show
                            when={remoteBranches().length > 0}
                            fallback={
                              <div class="p-4 text-center text-[12px] text-v2-text-text-faint">
                                {tr("No remote branches cached. Run Fetch first.", "Nenhuma branch remota em cache. Execute Fetch.")}
                              </div>
                            }
                          >
                            <For each={remoteBranches()}>
                              {(b) => (
                                <div class="flex items-center justify-between gap-2 rounded-[6px] border border-v2-border-border-muted/60 bg-v2-background-bg-base px-3 py-2">
                                  <div class="min-w-0 flex-1">
                                    <div class="truncate font-mono text-[12px] text-v2-text-text-base">{b.name}</div>
                                    <Show when={b.lastCommitSubject}>
                                      <div class="mt-0.5 truncate text-[11px] text-v2-text-text-faint">
                                        {b.lastCommitHash} · {b.lastCommitSubject}
                                      </div>
                                    </Show>
                                  </div>
                                  <button
                                    type="button"
                                    disabled={isBusy()}
                                    class="h-6.5 shrink-0 rounded-[5px] border border-v2-border-border-base px-2 text-[11px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                                    onClick={() => {
                                      const ctx = workbench.activeServerCtx()
                                      const location = workbench.activeLocation()
                                      if (!ctx || !location) return
                                      void runAction(
                                        `merge:${b.name}`,
                                        () => ctx.sdk.api.experimental.git.branch.merge({ location, source: b.name }),
                                        tr("Merged remote branch", "Merge concluído"),
                                        tr("Merge failed", "Falha no merge"),
                                      )
                                    }}
                                  >
                                    Merge
                                  </button>
                                </div>
                              )}
                            </For>
                          </Show>
                        </div>
                      </div>
                    </div>
                  </div>
                </Match>

                {/* TAB 4: STASH */}
                <Match when={activeTab() === "stash"}>
                  <div class="flex h-full min-h-0 flex-col gap-3 overflow-y-auto">
                    <form
                      class="flex flex-wrap items-center gap-2 rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3"
                      onSubmit={(e) => void handleSaveStash(e)}
                    >
                      <input
                        type="text"
                        value={stashMessage()}
                        placeholder={tr("Stash description (optional)...", "Descrição do stash (opcional)...")}
                        class="h-7.5 min-w-[200px] flex-1 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2.5 text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                        onInput={(e) => setStashMessage(e.currentTarget.value)}
                      />
                      <label class="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-v2-text-text-muted">
                        <input
                          type="checkbox"
                          checked={stashIncludeUntracked()}
                          onChange={(e) => setStashIncludeUntracked(e.currentTarget.checked)}
                        />
                        <span>{tr("Include untracked (-u)", "Incluir não rastreados (-u)")}</span>
                      </label>
                      <button
                        type="submit"
                        disabled={isBusy() || totalChanges() === 0}
                        class="h-7.5 rounded-[5px] bg-v2-background-bg-accent px-3 text-[12px] font-medium text-v2-text-text-inverse disabled:opacity-45"
                      >
                        {tr("Save Stash", "Salvar Stash")}
                      </button>
                    </form>

                    <div class="min-h-0 flex-1 space-y-2 overflow-y-auto rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3">
                      <Show
                        when={stashes().length > 0}
                        fallback={
                          <div class="p-6 text-center text-[12.5px] text-v2-text-text-faint">
                            {tr("No stashes saved in this repository.", "Nenhum stash salvo neste repositório.")}
                          </div>
                        }
                      >
                        <For each={stashes()}>
                          {(s) => (
                            <div class="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-v2-border-border-muted/60 bg-v2-background-bg-base px-3 py-2.5">
                              <div class="min-w-0 flex-1">
                                <div class="flex items-center gap-2">
                                  <span class="rounded bg-v2-background-bg-layer-02 px-1.5 py-0.5 font-mono text-[10.5px] text-v2-text-text-accent">
                                    {s.ref}
                                  </span>
                                  <span class="truncate text-[12.5px] font-medium text-v2-text-text-base">{s.message}</span>
                                </div>
                                <div class="mt-0.5 text-[11px] text-v2-text-text-faint">
                                  {s.branch} · {relativeTime(Number(s.date))}
                                </div>
                              </div>
                              <div class="flex shrink-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy()}
                                  class="h-7 rounded-[5px] border border-v2-border-border-base px-2.5 text-[11.5px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                                  onClick={() => {
                                    const ctx = workbench.activeServerCtx()
                                    const location = workbench.activeLocation()
                                    if (!ctx || !location) return
                                    void runAction(
                                      `stash-apply:${s.index}`,
                                      () => ctx.sdk.api.experimental.git.stash.apply({ location, index: s.index }),
                                      tr("Stash applied", "Stash aplicado"),
                                      tr("Failed to apply stash", "Falha ao aplicar stash"),
                                    )
                                  }}
                                >
                                  Apply
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy()}
                                  class="h-7 rounded-[5px] border border-v2-border-border-base px-2.5 text-[11.5px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                                  onClick={() => {
                                    const ctx = workbench.activeServerCtx()
                                    const location = workbench.activeLocation()
                                    if (!ctx || !location) return
                                    void runAction(
                                      `stash-pop:${s.index}`,
                                      () => ctx.sdk.api.experimental.git.stash.pop({ location, index: s.index }),
                                      tr("Stash popped", "Stash restaurado (pop)"),
                                      tr("Failed to pop stash", "Falha no pop do stash"),
                                    )
                                  }}
                                >
                                  Pop
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy()}
                                  class="h-7 rounded-[5px] border border-v2-border-border-base px-2.5 text-[11.5px]"
                                  classList={{
                                    "border-v2-state-border-danger bg-v2-state-bg-danger text-v2-state-fg-danger":
                                      confirmDropStash() === s.index,
                                    "text-v2-text-text-muted hover:text-v2-state-fg-danger":
                                      confirmDropStash() !== s.index,
                                  }}
                                  onClick={() => void handleDropStash(s.index)}
                                >
                                  {confirmDropStash() === s.index ? tr("Confirm Drop?", "Confirmar remoção?") : "Drop"}
                                </button>
                              </div>
                            </div>
                          )}
                        </For>
                      </Show>
                    </div>
                  </div>
                </Match>

                {/* TAB 5: WORKTREES */}
                <Match when={activeTab() === "worktrees"}>
                  <div class="flex h-full min-h-0 flex-col gap-3 overflow-y-auto">
                    <form
                      class="flex flex-wrap items-center gap-2 rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3"
                      onSubmit={(e) => void handleCreateWorktree(e)}
                    >
                      <input
                        type="text"
                        value={wtBranch()}
                        placeholder={tr("Branch name (optional)...", "Nome da branch (opcional)...")}
                        class="h-7.5 min-w-[160px] flex-1 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2.5 text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                        onInput={(e) => setWtBranch(e.currentTarget.value)}
                      />
                      <input
                        type="text"
                        value={wtName()}
                        placeholder={tr("Worktree name (optional)...", "Nome do worktree (opcional)...")}
                        class="h-7.5 w-48 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2.5 text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                        onInput={(e) => setWtName(e.currentTarget.value)}
                      />
                      <button
                        type="submit"
                        disabled={isBusy() || !projectInfo()}
                        class="h-7.5 rounded-[5px] bg-v2-background-bg-accent px-3 text-[12px] font-medium text-v2-text-text-inverse disabled:opacity-45"
                      >
                        {tr("Create Worktree", "Criar Worktree")}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy() || !projectInfo()}
                        class="h-7.5 rounded-[5px] border border-v2-border-border-base px-2.5 text-[12px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                        onClick={() => {
                          const ctx = workbench.activeServerCtx()
                          const project = projectInfo()
                          if (!ctx || !project) return
                          void runAction(
                            "wt-refresh",
                            () => ctx.sdk.api.worktree.refresh({ projectID: project.id }),
                            tr("Worktrees refreshed", "Worktrees atualizados"),
                            tr("Failed to refresh worktrees", "Falha ao atualizar worktrees"),
                          )
                        }}
                      >
                        {tr("Refresh", "Atualizar")}
                      </button>
                    </form>

                    <div class="min-h-0 flex-1 space-y-2 overflow-y-auto rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3">
                      <Show
                        when={worktrees().length > 0}
                        fallback={
                          <div class="p-6 text-center text-[12.5px] text-v2-text-text-faint">
                            {tr("No managed worktrees found.", "Nenhum worktree gerenciado encontrado.")}
                          </div>
                        }
                      >
                        <For each={worktrees()}>
                          {(wt) => {
                            const isCanonical = () =>
                              wt.directory.replaceAll("\\", "/").toLowerCase() ===
                              (projectInfo()?.canonical ?? "").replaceAll("\\", "/").toLowerCase()
                            return (
                              <div class="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-v2-border-border-muted/60 bg-v2-background-bg-base px-3 py-2.5">
                                <div class="min-w-0 flex-1">
                                  <div class="flex items-center gap-2">
                                    <span class="text-[12.5px] font-medium text-v2-text-text-base">
                                      {getFilename(wt.directory) || wt.directory}
                                    </span>
                                    <Show when={isCanonical()}>
                                      <span class="rounded bg-v2-background-bg-layer-02 px-1.5 py-0.5 text-[10px] text-v2-text-text-muted">
                                        {tr("Main", "Principal")}
                                      </span>
                                    </Show>
                                  </div>
                                  <div class="mt-0.5 truncate font-mono text-[11px] text-v2-text-text-faint">{wt.directory}</div>
                                </div>
                                <div class="flex shrink-0 items-center gap-1.5">
                                  <button
                                    type="button"
                                    class="h-7 rounded-[5px] border border-v2-border-border-base px-2.5 text-[11.5px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                                    onClick={() => {
                                      const conn = workbench.activeServer()
                                      const ctx = workbench.activeServerCtx()
                                      if (!conn || !ctx) return
                                      void (async () => {
                                        await ctx.data.location.syncInfo({ directory: wt.directory }).catch(() => undefined)
                                        await tabs.newDraft({ server: ServerConnection.key(conn), directory: wt.directory }, "")
                                      })()
                                    }}
                                  >
                                    {tr("Open Session", "Abrir Sessão")}
                                  </button>
                                  <Show when={!isCanonical()}>
                                    <button
                                      type="button"
                                      disabled={isBusy()}
                                      class="h-7 rounded-[5px] border border-v2-border-border-base px-2.5 text-[11.5px]"
                                      classList={{
                                        "border-v2-state-border-danger bg-v2-state-bg-danger text-v2-state-fg-danger":
                                          confirmRemoveWt() === wt.directory,
                                        "text-v2-text-text-muted hover:text-v2-state-fg-danger":
                                          confirmRemoveWt() !== wt.directory,
                                      }}
                                      onClick={() => void handleRemoveWorktree(wt.directory)}
                                    >
                                      {confirmRemoveWt() === wt.directory
                                        ? tr("Confirm Remove?", "Confirmar Remoção?")
                                        : tr("Remove", "Remover")}
                                    </button>
                                  </Show>
                                </div>
                              </div>
                            )
                          }}
                        </For>
                      </Show>
                    </div>
                  </div>
                </Match>

                {/* TAB 6: REMOTES */}
                <Match when={activeTab() === "remotes"}>
                  <div class="flex h-full min-h-0 flex-col gap-3 overflow-y-auto">
                    <form
                      class="flex flex-wrap items-center gap-2 rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3"
                      onSubmit={(e) => void handleAddRemote(e)}
                    >
                      <input
                        type="text"
                        value={remoteName()}
                        placeholder={tr("Name (e.g. origin)", "Nome (ex.: origin)")}
                        class="h-7.5 w-44 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2.5 text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                        onInput={(e) => setRemoteName(e.currentTarget.value)}
                      />
                      <input
                        type="text"
                        value={remoteUrl()}
                        placeholder="https://github.com/user/repo.git"
                        class="h-7.5 min-w-[220px] flex-1 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2.5 text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                        onInput={(e) => setRemoteUrl(e.currentTarget.value)}
                      />
                      <button
                        type="submit"
                        disabled={isBusy() || !remoteName().trim() || !remoteUrl().trim()}
                        class="h-7.5 rounded-[5px] bg-v2-background-bg-accent px-3 text-[12px] font-medium text-v2-text-text-inverse disabled:opacity-45"
                      >
                        {tr("Add Remote", "Adicionar Remote")}
                      </button>
                    </form>

                    <div class="min-h-0 flex-1 space-y-2 overflow-y-auto rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3">
                      <Show
                        when={remotes().length > 0}
                        fallback={
                          <div class="p-6 text-center text-[12.5px] text-v2-text-text-faint">
                            {tr("No remotes configured.", "Nenhum remote configurado.")}
                          </div>
                        }
                      >
                        <For each={remotes()}>
                          {(r) => (
                            <div class="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-v2-border-border-muted/60 bg-v2-background-bg-base px-3 py-2.5">
                              <div class="min-w-0 flex-1">
                                <div class="font-mono text-[12.5px] font-semibold text-v2-text-text-base">{r.name}</div>
                                <div class="mt-0.5 truncate font-mono text-[11px] text-v2-text-text-muted">fetch: {r.fetchUrl}</div>
                                <Show when={r.pushUrl !== r.fetchUrl}>
                                  <div class="truncate font-mono text-[11px] text-v2-text-text-faint">push: {r.pushUrl}</div>
                                </Show>
                              </div>
                              <button
                                type="button"
                                disabled={isBusy()}
                                class="h-7 shrink-0 rounded-[5px] border border-v2-border-border-base px-2.5 text-[11.5px]"
                                classList={{
                                  "border-v2-state-border-danger bg-v2-state-bg-danger text-v2-state-fg-danger":
                                    confirmRemoveRemote() === r.name,
                                  "text-v2-text-text-muted hover:text-v2-state-fg-danger":
                                    confirmRemoveRemote() !== r.name,
                                }}
                                onClick={() => void handleRemoveRemote(r.name)}
                              >
                                {confirmRemoveRemote() === r.name
                                  ? tr("Confirm Remove?", "Confirmar remoção?")
                                  : tr("Remove", "Remover")}
                              </button>
                            </div>
                          )}
                        </For>
                      </Show>
                    </div>
                  </div>
                </Match>
              </Switch>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  )
}

function filterEntries(list: readonly GitFileEntry[], rawQuery: string): readonly GitFileEntry[] {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return list
  return list.filter((item) => item.path.toLowerCase().includes(query))
}

function pickFileSelection(
  summary: GitSummary,
  current: { path: string; staged: boolean } | undefined,
): { path: string; staged: boolean } | undefined {
  if (current) {
    const pool = current.staged ? summary.staged : [...summary.conflicted, ...summary.unstaged]
    if (pool.some((item) => item.path === current.path)) return current
  }
  const firstUnstaged = summary.conflicted[0] ?? summary.unstaged[0]
  if (firstUnstaged) return { path: firstUnstaged.path, staged: false }
  const firstStaged = summary.staged[0]
  if (firstStaged) return { path: firstStaged.path, staged: true }
  return undefined
}

function toneForCode(code: string) {
  if (code === "M" || code === "R" || code === "C") return "text-v2-state-fg-warning"
  if (code === "A") return "text-v2-state-fg-success"
  if (code === "D" || code === "!") return "text-v2-state-fg-danger"
  return "text-v2-state-fg-info"
}

function errorText(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}
