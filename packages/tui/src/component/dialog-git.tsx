import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import type {
  GitBranchInfo,
  GitCommitDetail,
  GitCommitEntry,
  GitFileDiff,
  GitFileEntry,
  GitRemoteInfo,
  GitStashEntry,
  GitSummary,
} from "@opencode/client"
import { For, Match, Show, Switch, batch, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { useConfig } from "../config"
import { useClient } from "../context/client"
import { useData } from "../context/data"
import { Keymap } from "../context/keymap"
import { useLocation } from "../context/location"
import { useTheme } from "../context/theme"
import { DialogFooter, DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { DialogPrompt } from "../ui/dialog-prompt"
import { useToast } from "../ui/toast"
import { getScrollAcceleration } from "../util/scroll"
import { Spinner } from "./spinner"

export type GitDialogTab = "status" | "commits" | "branches" | "stash" | "remotes"

type StatusItem = {
  kind: "staged" | "unstaged" | "conflicted"
  entry: GitFileEntry
}

const TABS: readonly { id: GitDialogTab; key: string; label: string; short: string }[] = [
  { id: "status", key: "1", label: "Status", short: "St" },
  { id: "commits", key: "2", label: "Commits", short: "Log" },
  { id: "branches", key: "3", label: "Branches", short: "Br" },
  { id: "stash", key: "4", label: "Stash", short: "Sh" },
  { id: "remotes", key: "5", label: "Remotes", short: "Rm" },
]

export function DialogGit(props: { initialTab?: GitDialogTab }) {
  const client = useClient()
  const data = useData()
  const location = useLocation()
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface("dialog")
  const config = useConfig().data
  const dimensions = useTerminalDimensions()

  const [tab, setTab] = createSignal<GitDialogTab>(props.initialTab ?? "status")
  const [loading, setLoading] = createSignal(true)
  const [busy, setBusy] = createSignal<string | undefined>(undefined)
  const [error, setError] = createSignal<string | undefined>(undefined)

  const [summary, setSummary] = createSignal<GitSummary | undefined>(undefined)
  const [commits, setCommits] = createSignal<readonly GitCommitEntry[]>([])
  const [branches, setBranches] = createSignal<readonly GitBranchInfo[]>([])
  const [stashes, setStashes] = createSignal<readonly GitStashEntry[]>([])
  const [remotes, setRemotes] = createSignal<readonly GitRemoteInfo[]>([])

  const [selectedIndex, setSelectedIndex] = createSignal(0)
  const [showDiff, setShowDiff] = createSignal(false)
  const [fileDiff, setFileDiff] = createSignal<GitFileDiff | undefined>(undefined)
  const [commitDetail, setCommitDetail] = createSignal<GitCommitDetail | undefined>(undefined)
  const [confirmAction, setConfirmAction] = createSignal<{ key: string; label: string } | undefined>(undefined)

  let listScroll: ScrollBoxRenderable | undefined
  let detailScroll: ScrollBoxRenderable | undefined
  let generation = 0

  dialog.setSize("xlarge")
  dialog.setCentered(true)

  const activeLocation = () => location.ref ?? data.location.default()

  const statusItems = createMemo<readonly StatusItem[]>(() => {
    const current = summary()
    if (!current) return []
    return [
      ...current.staged.map((entry) => ({ kind: "staged" as const, entry })),
      ...current.conflicted.map((entry) => ({ kind: "conflicted" as const, entry })),
      ...current.unstaged.map((entry) => ({ kind: "unstaged" as const, entry })),
    ]
  })

  const currentListCount = createMemo(() => {
    const currentTab = tab()
    if (currentTab === "status") return statusItems().length
    if (currentTab === "commits") return commits().length
    if (currentTab === "branches") return branches().length
    if (currentTab === "stash") return stashes().length
    return remotes().length
  })

  const bodyHeight = createMemo(() => Math.max(8, Math.min(20, Math.floor(dimensions().height * 0.55))))
  const narrow = createMemo(() => dimensions().width < 70)

  createEffect(() => {
    const pending = confirmAction()
    if (!pending) return
    const timer = setTimeout(() => setConfirmAction(undefined), 3500)
    onCleanup(() => clearTimeout(timer))
  })

  function clampIndex(nextCount: number) {
    if (nextCount <= 0) {
      setSelectedIndex(0)
      return
    }
    setSelectedIndex((idx) => Math.max(0, Math.min(idx, nextCount - 1)))
  }

  async function loadDiffForSelected() {
    if (tab() !== "status" || !showDiff()) return
    const item = statusItems()[selectedIndex()]
    if (!item) {
      setFileDiff(undefined)
      return
    }
    const loc = activeLocation()
    const res = await client.api.experimental.git
      .diff({
        location: loc,
        path: item.entry.path,
        staged: item.entry.staged ? "true" : "false",
      })
      .then((out) => out.data)
      .catch(() => undefined)
    setFileDiff(res)
  }

  async function loadAll(showSpinner = false) {
    const loc = activeLocation()
    const attempt = ++generation
    if (showSpinner) setLoading(true)
    setError(undefined)

    const summaryOutcome = await client.api.experimental.git
      .summary({ location: loc })
      .then((out) => ({ ok: true as const, data: out.data }))
      .catch((cause) => ({ ok: false as const, message: errorMessage(cause) }))

    if (attempt !== generation) return

    if (!summaryOutcome.ok) {
      batch(() => {
        setLoading(false)
        setError(summaryOutcome.message)
      })
      return
    }

    const nextSummary = summaryOutcome.data
    if (!nextSummary.isRepo) {
      batch(() => {
        setLoading(false)
        setSummary(nextSummary)
        setCommits([])
        setBranches([])
        setStashes([])
        setRemotes([])
        setFileDiff(undefined)
        setCommitDetail(undefined)
        setSelectedIndex(0)
      })
      return
    }

    const [logRes, branchesRes, stashesRes, remotesRes] = await Promise.all([
      client.api.experimental.git.log({ location: loc, limit: 35 }).catch(() => undefined),
      client.api.experimental.git.branches({ location: loc }).catch(() => undefined),
      client.api.experimental.git.stashes({ location: loc }).catch(() => undefined),
      client.api.experimental.git.remotes({ location: loc }).catch(() => undefined),
    ])

    if (attempt !== generation) return

    batch(() => {
      setLoading(false)
      setSummary(nextSummary)
      setCommits(logRes?.data ?? [])
      setBranches(branchesRes?.data ?? [])
      setStashes(stashesRes?.data ?? [])
      setRemotes(remotesRes?.data ?? [])
    })

    clampIndex(currentListCount())
    if (showDiff()) {
      await loadDiffForSelected()
    }
  }

  onMount(() => {
    void loadAll(true)
  })

  async function runAction(label: string, fn: () => Promise<unknown>, successTitle?: string) {
    if (busy()) return false
    setBusy(label)
    setConfirmAction(undefined)
    const outcome = await fn()
      .then(() => ({ ok: true as const }))
      .catch((cause) => ({ ok: false as const, message: errorMessage(cause) }))
    setBusy(undefined)

    if (!outcome.ok) {
      toast.show({ variant: "error", title: `${label} failed`, message: outcome.message })
      return false
    }

    if (successTitle) {
      toast.show({ variant: "success", message: successTitle })
    }
    await loadAll(false)
    return true
  }

  function switchTab(next: GitDialogTab) {
    batch(() => {
      setTab(next)
      setSelectedIndex(0)
      setShowDiff(false)
      setFileDiff(undefined)
      setCommitDetail(undefined)
      setConfirmAction(undefined)
    })
  }

  function stepTab(delta: number) {
    const idx = TABS.findIndex((item) => item.id === tab())
    const nextIdx = (idx + delta + TABS.length) % TABS.length
    const next = TABS[nextIdx]
    if (next) switchTab(next.id)
  }

  function moveSelection(delta: number) {
    const count = currentListCount()
    if (count === 0) return
    const next = Math.max(0, Math.min(count - 1, selectedIndex() + delta))
    setSelectedIndex(next)
    setConfirmAction(undefined)
    if (tab() === "status" && showDiff()) {
      void loadDiffForSelected()
    }
    listScroll?.scrollTo(Math.max(0, next - 4))
  }

  function armOrRun(key: string, label: string, action: () => void) {
    if (confirmAction()?.key === key) {
      setConfirmAction(undefined)
      action()
      return
    }
    setConfirmAction({ key, label })
  }

  function openPrompt(opts: {
    title: string
    placeholder: string
    subtitle?: string
    onSubmit: (value: string) => Promise<void>
  }) {
    const currentTab = tab()
    dialog.replace(() => (
      <DialogPrompt
        title={opts.title}
        subtitle={opts.subtitle}
        placeholder={opts.placeholder}
        onCancel={() => dialog.replace(() => <DialogGit initialTab={currentTab} />)}
        onConfirm={(value) => {
          void (async () => {
            await opts.onSubmit(value)
            dialog.replace(() => <DialogGit initialTab={currentTab} />)
          })()
        }}
      />
    ))
  }

  async function initRepository() {
    await runAction(
      "git init",
      () => client.api.vcs.init({ location: activeLocation(), provider: "git" }),
      "Git repository initialized",
    )
  }

  async function toggleStageSelected() {
    const item = statusItems()[selectedIndex()]
    if (!item) return
    const loc = activeLocation()
    if (item.kind === "staged") {
      await runAction("unstage", () => client.api.experimental.git.unstage({ location: loc, paths: [item.entry.path] }))
      return
    }
    await runAction("stage", () => client.api.experimental.git.stage({ location: loc, paths: [item.entry.path] }))
  }

  async function loadSelectedCommitDetail() {
    const entry = commits()[selectedIndex()]
    if (!entry) return
    setBusy("commit detail")
    const detail = await client.api.experimental.git
      .commit.get({ location: activeLocation(), hash: entry.hash })
      .then((res) => res.data)
      .catch((cause) => {
        toast.show({ variant: "error", title: "Failed to load commit", message: errorMessage(cause) })
        return undefined
      })
    setBusy(undefined)
    if (detail) {
      setCommitDetail(detail)
      detailScroll?.scrollTo(0)
    }
  }

  function promptCommit() {
    const stagedCount = summary()?.staged.length ?? 0
    if (stagedCount === 0) {
      toast.show({ variant: "warning", message: "Stage at least one file before committing." })
      return
    }
    openPrompt({
      title: `Commit staged changes (${stagedCount})`,
      placeholder: "feat(scope): describe your commit",
      onSubmit: async (raw) => {
        const message = raw.trim()
        if (!message) return
        await client.api.experimental.git.commit
          .create({ location: activeLocation(), message })
          .then(() => toast.show({ variant: "success", message: "Commit created" }))
          .catch((cause) => toast.show({ variant: "error", title: "Commit failed", message: errorMessage(cause) }))
      },
    })
  }

  function promptCreateBranch() {
    openPrompt({
      title: "Create and checkout branch",
      placeholder: "feature-name",
      onSubmit: async (raw) => {
        const name = raw.trim()
        if (!name) return
        await client.api.experimental.git.branch
          .checkout({ location: activeLocation(), name, create: true })
          .then(() => toast.show({ variant: "success", message: `Switched to ${name}` }))
          .catch((cause) => toast.show({ variant: "error", title: "Create branch failed", message: errorMessage(cause) }))
      },
    })
  }

  function promptSaveStash() {
    openPrompt({
      title: "Save stash",
      placeholder: "Optional stash message",
      onSubmit: async (raw) => {
        const message = raw.trim() || undefined
        await client.api.experimental.git.stash
          .save({ location: activeLocation(), message, includeUntracked: true })
          .then(() => toast.show({ variant: "success", message: "Stash saved" }))
          .catch((cause) => toast.show({ variant: "error", title: "Stash save failed", message: errorMessage(cause) }))
      },
    })
  }

  function promptAddRemote() {
    openPrompt({
      title: "Add Git remote",
      subtitle: "Enter remote name and URL separated by a space (example: origin https://github.com/org/repo.git)",
      placeholder: "origin https://github.com/user/repo.git",
      onSubmit: async (raw) => {
        const parts = raw.trim().split(/\s+/)
        const name = parts[0]
        const url = parts.slice(1).join(" ").trim()
        if (!name || !url) {
          toast.show({ variant: "error", message: "Provide both remote name and URL separated by space." })
          return
        }
        await client.api.experimental.git.remote
          .add({ location: activeLocation(), name, url })
          .then(() => toast.show({ variant: "success", message: `Added remote ${name}` }))
          .catch((cause) => toast.show({ variant: "error", title: "Add remote failed", message: errorMessage(cause) }))
      },
    })
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      {
        bind: "escape",
        title: "Close",
        group: "Dialog",
        run: () => {
          if (commitDetail()) {
            setCommitDetail(undefined)
            return
          }
          if (showDiff()) {
            setShowDiff(false)
            setFileDiff(undefined)
            return
          }
          dialog.clear()
        },
      },
    ],
  }))

  useKeyboard((event) => {
    if (busy()) return
    const key = event.name
    const seq = event.sequence

    if (!summary()?.isRepo) {
      if (key === "i") void initRepository()
      if (key === "r") void loadAll(true)
      return
    }

    if (commitDetail()) {
      if (key === "up" || key === "k") return detailScroll?.scrollBy(-1)
      if (key === "down" || key === "j") return detailScroll?.scrollBy(1)
      if (key === "pageup") return detailScroll?.scrollBy(-12)
      if (key === "pagedown") return detailScroll?.scrollBy(12)
      if (key === "d" || key === "return" || key === "enter") {
        setCommitDetail(undefined)
        return
      }
      return
    }

    if (key === "1" || seq === "1") return switchTab("status")
    if (key === "2" || seq === "2") return switchTab("commits")
    if (key === "3" || seq === "3") return switchTab("branches")
    if (key === "4" || seq === "4") return switchTab("stash")
    if (key === "5" || seq === "5") return switchTab("remotes")
    if (key === "tab") return stepTab(event.shift ? -1 : 1)

    if (key === "r" && !event.ctrl) return void loadAll(false)
    if (key === "f") {
      return void runAction(
        "fetch",
        () => client.api.experimental.git.fetch({ location: activeLocation(), prune: true }),
        "Fetched remotes",
      )
    }

    if (key === "up" || key === "k") return moveSelection(-1)
    if (key === "down" || key === "j") return moveSelection(1)

    const currentTab = tab()

    if (currentTab === "status") {
      if (key === "space" || seq === " " || key === "s") return void toggleStageSelected()
      if (key === "a") {
        return void runAction("stage all", () => client.api.experimental.git.stage({ location: activeLocation(), all: true }), "Staged all changes")
      }
      if (key === "u") {
        return void runAction("unstage all", () => client.api.experimental.git.unstage({ location: activeLocation(), all: true }), "Unstaged all changes")
      }
      if (key === "c") return promptCommit()
      if (key === "d") {
        const next = !showDiff()
        setShowDiff(next)
        if (next) void loadDiffForSelected()
        return
      }
      if (key === "x") {
        const item = statusItems()[selectedIndex()]
        if (!item || item.kind === "staged") return
        return armOrRun(`discard:${item.entry.path}`, `Discard ${item.entry.path}? Press x again`, () => {
          void runAction(
            "discard",
            () =>
              client.api.experimental.git.discard({
                location: activeLocation(),
                paths: [item.entry.path],
                untracked: item.entry.untracked,
              }),
            `Discarded ${item.entry.path}`,
          )
        })
      }
      if (key === "p" && !event.shift && seq !== "P") {
        return void runAction("pull", () => client.api.experimental.git.pull({ location: activeLocation() }), "Pull completed")
      }
      if ((key === "p" && event.shift) || seq === "P") {
        const needsUpstream = !summary()?.upstream
        return void runAction(
          "push",
          () => client.api.experimental.git.push({ location: activeLocation(), setUpstream: needsUpstream }),
          "Push completed",
        )
      }
      return
    }

    if (currentTab === "commits") {
      if (key === "return" || key === "enter" || key === "d") return void loadSelectedCommitDetail()
      if (key === "z") {
        return armOrRun("undo-commit", "Undo last commit (soft reset)? Press z again", () => {
          void runAction("undo", () => client.api.experimental.git.commit.undo({ location: activeLocation() }), "Soft-undid last commit")
        })
      }
      return
    }

    if (currentTab === "branches") {
      const target = branches()[selectedIndex()]
      if ((key === "return" || key === "enter") && target) {
        return void runAction(
          "checkout",
          () => client.api.experimental.git.branch.checkout({ location: activeLocation(), name: target.name }),
          `Checked out ${target.name}`,
        )
      }
      if (key === "n") return promptCreateBranch()
      if (key === "m" && target && !target.current) {
        return void runAction(
          "merge",
          () => client.api.experimental.git.branch.merge({ location: activeLocation(), source: target.name }),
          `Merged ${target.name}`,
        )
      }
      if (((key === "d" && event.shift) || seq === "D") && target && !target.current && !target.remote) {
        return armOrRun(`del-branch:${target.name}`, `Delete branch ${target.name}? Press D again`, () => {
          void runAction(
            "delete branch",
            () => client.api.experimental.git.branch.delete({ location: activeLocation(), name: target.name }),
            `Deleted branch ${target.name}`,
          )
        })
      }
      return
    }

    if (currentTab === "stash") {
      const target = stashes()[selectedIndex()]
      if (key === "n") return promptSaveStash()
      if ((key === "return" || key === "enter" || key === "a") && target) {
        return void runAction(
          "apply stash",
          () => client.api.experimental.git.stash.apply({ location: activeLocation(), index: Number(target.index) }),
          `Applied ${target.ref}`,
        )
      }
      if (key === "o" && target) {
        return void runAction(
          "pop stash",
          () => client.api.experimental.git.stash.pop({ location: activeLocation(), index: Number(target.index) }),
          `Popped ${target.ref}`,
        )
      }
      if (((key === "d" && event.shift) || seq === "D") && target) {
        return armOrRun(`drop-stash:${target.index}`, `Drop ${target.ref}? Press D again`, () => {
          void runAction(
            "drop stash",
            () => client.api.experimental.git.stash.drop({ location: activeLocation(), index: Number(target.index) }),
            `Dropped ${target.ref}`,
          )
        })
      }
      return
    }

    if (currentTab === "remotes") {
      const target = remotes()[selectedIndex()]
      if (key === "n") return promptAddRemote()
      if (((key === "d" && event.shift) || seq === "D") && target) {
        return armOrRun(`del-remote:${target.name}`, `Remove remote ${target.name}? Press D again`, () => {
          void runAction(
            "remove remote",
            () => client.api.experimental.git.remote.remove({ location: activeLocation(), name: target.name }),
            `Removed remote ${target.name}`,
          )
        })
      }
    }
  })

  const headerSubtitle = createMemo(() => {
    const info = summary()
    if (!info || !info.isRepo) return "No Git repository detected"
    const branchLabel = info.branch ?? (info.detached ? "Detached HEAD" : "Unborn")
    const ahead = Number(info.ahead)
    const behind = Number(info.behind)
    const syncParts: string[] = []
    if (ahead > 0) syncParts.push(`↑${ahead}`)
    if (behind > 0) syncParts.push(`↓${behind}`)
    const syncText = syncParts.length > 0 ? ` (${syncParts.join(" ")})` : ""
    return `${branchLabel}${syncText} · ${info.staged.length} staged · ${info.unstaged.length} changes`
  })

  const footerActions = createMemo(() => {
    if (!summary()?.isRepo) {
      return {
        primary: [{ title: "init repo", key: "i", onTrigger: () => void initRepository() }],
        secondary: [{ title: "refresh", key: "r", onTrigger: () => void loadAll(true) }],
      }
    }
    if (commitDetail()) {
      return {
        primary: [{ title: "close commit", key: "esc", onTrigger: () => setCommitDetail(undefined) }],
        secondary: [{ title: "scroll", key: "j/k" }],
      }
    }
    const currentTab = tab()
    if (currentTab === "status") {
      return {
        primary: [
          { title: "commit", key: "c", onTrigger: promptCommit },
          { title: "stage/unstage", key: "space", onTrigger: () => void toggleStageSelected() },
        ],
        secondary: [
          { title: "all", key: "a/u" },
          { title: "diff", key: "d" },
          { title: "discard", key: "x" },
          { title: "pull/push", key: "p/P" },
          { title: "tabs", key: "1-5" },
        ],
      }
    }
    if (currentTab === "commits") {
      return {
        primary: [{ title: "inspect", key: "enter", onTrigger: () => void loadSelectedCommitDetail() }],
        secondary: [
          { title: "soft undo", key: "z" },
          { title: "tabs", key: "1-5" },
        ],
      }
    }
    if (currentTab === "branches") {
      return {
        primary: [
          { title: "checkout", key: "enter" },
          { title: "new branch", key: "n", onTrigger: promptCreateBranch },
        ],
        secondary: [
          { title: "merge", key: "m" },
          { title: "delete", key: "D" },
          { title: "tabs", key: "1-5" },
        ],
      }
    }
    if (currentTab === "stash") {
      return {
        primary: [
          { title: "apply", key: "enter" },
          { title: "save stash", key: "n", onTrigger: promptSaveStash },
        ],
        secondary: [
          { title: "pop", key: "o" },
          { title: "drop", key: "D" },
          { title: "tabs", key: "1-5" },
        ],
      }
    }
    return {
      primary: [
        { title: "add remote", key: "n", onTrigger: promptAddRemote },
        { title: "fetch", key: "f" },
      ],
      secondary: [
        { title: "remove", key: "D" },
        { title: "tabs", key: "1-5" },
      ],
    }
  })

  function codeColor(code: string) {
    if (code === "A") return theme.text.feedback.success.base
    if (code === "D" || code === "!") return theme.text.feedback.error.base
    if (code === "M" || code === "R" || code === "C") return theme.text.feedback.warning.base
    return theme.text.feedback.info.base
  }

  return (
    <DialogLayout
      id="dialog-git"
      header={
        <box gap={0}>
          <DialogHeader
            gap={2}
            onClose={() => dialog.clear()}
            titleView={
              <box flexDirection="row" gap={2} flexGrow={1} minWidth={0}>
                <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
                  Git Manager
                </text>
                <Show when={!narrow()}>
                  <text fg={theme.text.muted} wrapMode="none" truncate>
                    {headerSubtitle()}
                  </text>
                </Show>
              </box>
            }
          />
          <Show when={narrow()}>
            <text fg={theme.text.muted} wrapMode="none" truncate>
              {headerSubtitle()}
            </text>
          </Show>
          <Show when={summary()?.isRepo}>
            <box flexDirection="row" gap={1} paddingTop={1}>
              <For each={TABS}>
                {(item) => {
                  const active = () => tab() === item.id
                  return (
                    <box
                      flexShrink={0}
                      paddingLeft={narrow() ? 0 : 1}
                      paddingRight={narrow() ? 0 : 1}
                      backgroundColor={active() ? theme.background.action.primary.focused : theme.background.raised.base}
                      onMouseUp={() => switchTab(item.id)}
                    >
                      <text fg={active() ? theme.text.action.primary.focused : theme.text.muted} wrapMode="none">
                        {`${item.key}:${narrow() ? item.short : item.label}`}
                      </text>
                    </box>
                  )
                }}
              </For>
            </box>
          </Show>
        </box>
      }
      footer={{ actions: footerActions() }}
      legacyFooter={<DialogFooter actions={footerActions()} />}
    >
      <Show when={busy()}>
        {(label) => <Spinner color={theme.text.muted}>{`Running ${label()}…`}</Spinner>}
      </Show>

      <Show when={confirmAction()}>
        {(pending) => (
          <text fg={theme.text.feedback.warning.base} wrapMode="word">
            {`Confirm: ${pending().label}`}
          </text>
        )}
      </Show>

      <Show when={error()}>
        {(msg) => (
          <text fg={theme.text.feedback.error.base} wrapMode="word">
            {msg()}
          </text>
        )}
      </Show>

      <Show
        when={!loading()}
        fallback={<Spinner color={theme.text.muted}>Loading Git repository…</Spinner>}
      >
        <Show
          when={summary()?.isRepo}
          fallback={
            <box gap={1} paddingTop={1} paddingBottom={1}>
              <text fg={theme.text.base}>This workspace directory is not a Git repository.</text>
              <text fg={theme.text.muted}>Press i to initialize a new Git repository here.</text>
            </box>
          }
        >
          <Show
            when={!commitDetail()}
            fallback={
              <Show when={commitDetail()}>
                {(detail) => (
                  <box gap={1}>
                    <text attributes={TextAttributes.BOLD} fg={theme.text.base} wrapMode="word">
                      {`${detail().commit.shortHash} ${detail().commit.subject}`}
                    </text>
                    <text fg={theme.text.muted}>
                      {`${detail().commit.authorName} · ${detail().files.length} files changed`}
                    </text>
                    <scrollbox
                      ref={(el: ScrollBoxRenderable) => (detailScroll = el)}
                      maxHeight={bodyHeight()}
                      scrollbarOptions={{ visible: false }}
                      scrollAcceleration={getScrollAcceleration(config)}
                    >
                      <For each={detail().patch.split("\n").slice(0, 180)}>
                        {(line) => (
                          <text
                            fg={
                              line.startsWith("+") && !line.startsWith("+++")
                                ? theme.text.feedback.success.base
                                : line.startsWith("-") && !line.startsWith("---")
                                  ? theme.text.feedback.error.base
                                  : line.startsWith("@@")
                                    ? theme.text.feedback.info.base
                                    : theme.text.muted
                            }
                            wrapMode="none"
                            truncate
                          >
                            {line}
                          </text>
                        )}
                      </For>
                    </scrollbox>
                  </box>
                )}
              </Show>
            }
          >
            <Switch>
              <Match when={tab() === "status"}>
                <box gap={1}>
                  <Show
                    when={statusItems().length > 0}
                    fallback={
                      <text fg={theme.text.feedback.success.base}>Working tree clean. No local changes.</text>
                    }
                  >
                    <scrollbox
                      ref={(el: ScrollBoxRenderable) => (listScroll = el)}
                      maxHeight={showDiff() ? Math.max(4, Math.floor(bodyHeight() / 2)) : bodyHeight()}
                      scrollbarOptions={{ visible: false }}
                      scrollAcceleration={getScrollAcceleration(config)}
                    >
                      <For each={statusItems()}>
                        {(item, idx) => {
                          const active = () => idx() === selectedIndex()
                          const groupLabel = () =>
                            item.kind === "staged" ? "STAGED" : item.kind === "conflicted" ? "CONFLICT" : "CHANGES"
                          return (
                            <box
                              flexDirection="row"
                              gap={1}
                              paddingLeft={1}
                              paddingRight={1}
                              backgroundColor={active() ? theme.background.action.primary.focused : undefined}
                              onMouseUp={() => setSelectedIndex(idx())}
                            >
                            <text
                              fg={active() ? theme.text.action.primary.focused : codeColor(item.entry.code)}
                              flexShrink={0}
                              wrapMode="none"
                            >
                              {item.entry.code}
                            </text>
                            <text
                              fg={active() ? theme.text.action.primary.focused : theme.text.muted}
                              flexShrink={0}
                              wrapMode="none"
                            >
                              {groupLabel()}
                            </text>
                              <text
                                fg={active() ? theme.text.action.primary.focused : theme.text.base}
                                flexGrow={1}
                                minWidth={0}
                                wrapMode="none"
                                truncate
                              >
                                {item.entry.path}
                              </text>
                            </box>
                          )
                        }}
                      </For>
                    </scrollbox>

                    <Show when={showDiff()}>
                      <box gap={0} paddingTop={1}>
                        <text attributes={TextAttributes.BOLD} fg={theme.text.muted}>
                          {`Diff · ${fileDiff()?.file ?? statusItems()[selectedIndex()]?.entry.path ?? ""}`}
                        </text>
                        <Show
                          when={fileDiff()?.patch}
                          fallback={<text fg={theme.text.muted}>No textual diff available.</text>}
                        >
                          {(patch) => (
                            <scrollbox
                              maxHeight={Math.max(4, Math.floor(bodyHeight() / 2))}
                              scrollbarOptions={{ visible: false }}
                              scrollAcceleration={getScrollAcceleration(config)}
                            >
                              <For each={patch().split("\n").slice(0, 120)}>
                                {(line) => (
                                  <text
                                    fg={
                                      line.startsWith("+") && !line.startsWith("+++")
                                        ? theme.text.feedback.success.base
                                        : line.startsWith("-") && !line.startsWith("---")
                                          ? theme.text.feedback.error.base
                                          : line.startsWith("@@")
                                            ? theme.text.feedback.info.base
                                            : theme.text.muted
                                    }
                                    wrapMode="none"
                                    truncate
                                  >
                                    {line}
                                  </text>
                                )}
                              </For>
                            </scrollbox>
                          )}
                        </Show>
                      </box>
                    </Show>
                  </Show>
                </box>
              </Match>

              <Match when={tab() === "commits"}>
                <Show when={commits().length > 0} fallback={<text fg={theme.text.muted}>No commits yet.</text>}>
                  <scrollbox
                    ref={(el: ScrollBoxRenderable) => (listScroll = el)}
                    maxHeight={bodyHeight()}
                    scrollbarOptions={{ visible: false }}
                    scrollAcceleration={getScrollAcceleration(config)}
                  >
                    <For each={commits()}>
                      {(commit, idx) => {
                        const active = () => idx() === selectedIndex()
                        return (
                          <box
                            flexDirection="row"
                            gap={1}
                            paddingLeft={1}
                            paddingRight={1}
                            backgroundColor={active() ? theme.background.action.primary.focused : undefined}
                            onMouseUp={() => setSelectedIndex(idx())}
                          >
                            <text
                              fg={active() ? theme.text.action.primary.focused : theme.text.feedback.info.base}
                              flexShrink={0}
                              wrapMode="none"
                            >
                              {commit.shortHash}
                            </text>
                            <text
                              fg={active() ? theme.text.action.primary.focused : theme.text.base}
                              flexGrow={1}
                              minWidth={0}
                              wrapMode="none"
                              truncate
                            >
                              {commit.subject}
                            </text>
                            <Show when={!narrow()}>
                              <text fg={active() ? theme.text.action.primary.focused : theme.text.muted}>
                                {commit.authorName}
                              </text>
                            </Show>
                          </box>
                        )
                      }}
                    </For>
                  </scrollbox>
                </Show>
              </Match>

              <Match when={tab() === "branches"}>
                <Show when={branches().length > 0} fallback={<text fg={theme.text.muted}>No branches found.</text>}>
                  <scrollbox
                    ref={(el: ScrollBoxRenderable) => (listScroll = el)}
                    maxHeight={bodyHeight()}
                    scrollbarOptions={{ visible: false }}
                    scrollAcceleration={getScrollAcceleration(config)}
                  >
                    <For each={branches()}>
                      {(branch, idx) => {
                        const active = () => idx() === selectedIndex()
                        return (
                          <box
                            flexDirection="row"
                            gap={1}
                            paddingLeft={1}
                            paddingRight={1}
                            backgroundColor={active() ? theme.background.action.primary.focused : undefined}
                            onMouseUp={() => setSelectedIndex(idx())}
                          >
                            <text
                              fg={
                                active()
                                  ? theme.text.action.primary.focused
                                  : branch.current
                                    ? theme.text.feedback.success.base
                                    : theme.text.muted
                              }
                              flexShrink={0}
                              wrapMode="none"
                            >
                              {branch.current ? "*" : branch.remote ? "R" : " "}
                            </text>
                            <text
                              fg={active() ? theme.text.action.primary.focused : theme.text.base}
                              flexGrow={1}
                              minWidth={0}
                              wrapMode="none"
                              truncate
                            >
                              {branch.name}
                            </text>
                            <Show when={!narrow() && branch.upstream}>
                              <text fg={active() ? theme.text.action.primary.focused : theme.text.muted}>
                                {`${branch.upstream} ↑${branch.ahead} ↓${branch.behind}`}
                              </text>
                            </Show>
                          </box>
                        )
                      }}
                    </For>
                  </scrollbox>
                </Show>
              </Match>

              <Match when={tab() === "stash"}>
                <Show when={stashes().length > 0} fallback={<text fg={theme.text.muted}>No saved stashes.</text>}>
                  <scrollbox
                    ref={(el: ScrollBoxRenderable) => (listScroll = el)}
                    maxHeight={bodyHeight()}
                    scrollbarOptions={{ visible: false }}
                    scrollAcceleration={getScrollAcceleration(config)}
                  >
                    <For each={stashes()}>
                      {(item, idx) => {
                        const active = () => idx() === selectedIndex()
                        return (
                          <box
                            flexDirection="row"
                            gap={1}
                            paddingLeft={1}
                            paddingRight={1}
                            backgroundColor={active() ? theme.background.action.primary.focused : undefined}
                            onMouseUp={() => setSelectedIndex(idx())}
                          >
                            <text
                              fg={active() ? theme.text.action.primary.focused : theme.text.feedback.info.base}
                              flexShrink={0}
                              wrapMode="none"
                            >
                              {item.ref}
                            </text>
                            <text
                              fg={active() ? theme.text.action.primary.focused : theme.text.base}
                              flexGrow={1}
                              minWidth={0}
                              wrapMode="none"
                              truncate
                            >
                              {item.message}
                            </text>
                          </box>
                        )
                      }}
                    </For>
                  </scrollbox>
                </Show>
              </Match>

              <Match when={tab() === "remotes"}>
                <Show
                  when={remotes().length > 0}
                  fallback={<text fg={theme.text.muted}>No Git remotes configured.</text>}
                >
                  <scrollbox
                    ref={(el: ScrollBoxRenderable) => (listScroll = el)}
                    maxHeight={bodyHeight()}
                    scrollbarOptions={{ visible: false }}
                    scrollAcceleration={getScrollAcceleration(config)}
                  >
                    <For each={remotes()}>
                      {(remote, idx) => {
                        const active = () => idx() === selectedIndex()
                        return (
                          <box
                            flexDirection="row"
                            gap={1}
                            paddingLeft={1}
                            paddingRight={1}
                            backgroundColor={active() ? theme.background.action.primary.focused : undefined}
                            onMouseUp={() => setSelectedIndex(idx())}
                          >
                            <text
                              fg={active() ? theme.text.action.primary.focused : theme.text.feedback.info.base}
                              flexShrink={0}
                              wrapMode="none"
                            >
                              {remote.name}
                            </text>
                            <text
                              fg={active() ? theme.text.action.primary.focused : theme.text.muted}
                              flexGrow={1}
                              minWidth={0}
                              wrapMode="none"
                              truncate
                            >
                              {remote.fetchUrl}
                            </text>
                          </box>
                        )
                      }}
                    </For>
                  </scrollbox>
                </Show>
              </Match>
            </Switch>
          </Show>
        </Show>
      </Show>
    </DialogLayout>
  )
}

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}
