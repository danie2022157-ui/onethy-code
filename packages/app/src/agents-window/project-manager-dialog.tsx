import { createMemo, createSignal, For, Show, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import type { SessionInfo } from "@opencode/client/promise"
import { getFilename } from "@opencode/util/path"
import { Badge } from "@opencode/ui/badge"
import { Button } from "@opencode/ui/button"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Tooltip } from "@opencode/ui/tooltip"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { usePlatform } from "@/runtime/platform/platform"
import type { Project } from "@/runtime/server/types"
import { useWorkbench } from "@/workbench/state"
import { ExplorerIcon, SearchCodeIcon, SettingsGearIcon } from "@/workbench/icons"
import { isNeutralDirectory } from "@/workspaces/neutral"
import { pathKey } from "@/workspaces/path-key"
import {
  ArchiveBoxIcon,
  CheckMarkIcon,
  CloseXIcon,
  ExternalOpenIcon,
  PlusSmallIcon,
} from "./icons"
import { useAgentsWindow } from "./state"

export type ManagedProjectItem = {
  readonly key: string
  readonly directory: string
  readonly name: string
  readonly project: Project | undefined
  readonly activeSessions: SessionInfo[]
  readonly archivedSessions: SessionInfo[]
  readonly hidden: boolean
}

export function ProjectManagerDialog(props: {
  sessions: Accessor<readonly SessionInfo[]>
  archivedSessions: Accessor<readonly SessionInfo[]>
  renamedProjectNames: Record<string, string | undefined>
  onRenameProject: (item: ManagedProjectItem, nextName: string) => Promise<boolean>
  onDeleteProject: (item: ManagedProjectItem) => Promise<void>
  onArchiveProject: (item: ManagedProjectItem) => Promise<void>
  onToggleVisibility: (item: ManagedProjectItem, hide: boolean) => void
  onNewSession: (directory: string) => Promise<void>
  onOpenSettings: (directory: string) => void
  onRevealFolder: (directory: string) => Promise<void>
  onAddProject: () => Promise<void>
  onAddProjectPath: (directory: string) => Promise<void>
  onClose: () => void
}) {
  const { tr } = useOnethyI18n()
  const platform = usePlatform()
  const workbench = useWorkbench()
  const agentsWindow = useAgentsWindow()

  const [query, setQuery] = createSignal("")
  const [showAddInput, setShowAddInput] = createSignal(false)
  const [newPath, setNewPath] = createSignal("")
  const [adding, setAdding] = createSignal(false)
  const [state, setState] = createStore<{
    renamingKey: string | undefined
    renameValue: string
    confirmDeleteKey: string | undefined
    busyKey: string | undefined
  }>({
    renamingKey: undefined,
    renameValue: "",
    confirmDeleteKey: undefined,
    busyKey: undefined,
  })

  const projects = createMemo<ManagedProjectItem[]>(() => {
    const ctx = workbench.activeServerCtx()
    const map = new Map<string, ManagedProjectItem>()

    const ensureEntry = (directory: string, project?: Project) => {
      const resolved = project ?? ctx?.projects.forDirectory(directory)
      const groupDir = resolved?.worktree ?? directory
      const key = pathKey(groupDir)
      const existing = map.get(key)

      if (existing) {
        if (!existing.project && resolved) {
          map.set(key, { ...existing, project: resolved })
        }

        return existing
      }

      const item: ManagedProjectItem = {
        key,
        directory: groupDir,
        name: props.renamedProjectNames[key] || resolved?.name?.trim() || getFilename(groupDir) || groupDir,
        project: resolved,
        activeSessions: [],
        archivedSessions: [],
        hidden: agentsWindow.isProjectHidden(key),
      }
      map.set(key, item)

      return item
    }

    for (const proj of ctx?.projects.used() ?? []) {
      if (!proj.worktree || proj.id === "global" || isNeutralDirectory(ctx, proj.worktree)) continue
      ensureEntry(proj.worktree, proj)
    }

    for (const proj of ctx?.projects.unique() ?? []) {
      if (!proj.worktree || proj.id === "global" || isNeutralDirectory(ctx, proj.worktree)) continue
      ensureEntry(proj.worktree, proj)
    }

    for (const session of props.sessions()) {
      const dir = session.location.directory
      if (!dir || isNeutralDirectory(ctx, dir) || ctx?.projects.forDirectory(dir)?.id === "global") continue
      ensureEntry(dir).activeSessions.push(session)
    }

    for (const session of props.archivedSessions()) {
      const dir = session.location.directory
      if (!dir || isNeutralDirectory(ctx, dir) || ctx?.projects.forDirectory(dir)?.id === "global") continue
      ensureEntry(dir).archivedSessions.push(session)
    }

    return [...map.values()].sort((a, b) => {
      if (a.hidden !== b.hidden) return a.hidden ? 1 : -1

      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
    })
  })

  const filtered = createMemo(() => {
    const needle = query().trim().toLowerCase()

    if (!needle) return projects()

    return projects().filter(
      (item) => item.name.toLowerCase().includes(needle) || item.directory.toLowerCase().includes(needle),
    )
  })

  const hiddenCount = createMemo(() => projects().filter((item) => item.hidden).length)

  const startRename = (item: ManagedProjectItem) => {
    setState({
      confirmDeleteKey: undefined,
      renamingKey: item.key,
      renameValue: item.name,
    })
  }

  const submitRename = async (item: ManagedProjectItem) => {
    if (state.renamingKey !== item.key) return
    const nextName = state.renameValue.trim()
    setState("renamingKey", undefined)

    if (!nextName || nextName === item.name) return
    setState("busyKey", item.key)
    await props.onRenameProject(item, nextName)
    setState("busyKey", undefined)
  }

  const handleDelete = async (item: ManagedProjectItem) => {
    setState("confirmDeleteKey", undefined)
    setState("busyKey", item.key)
    await props.onDeleteProject(item)
    setState("busyKey", undefined)
  }

  const handleArchive = async (item: ManagedProjectItem) => {
    setState("busyKey", item.key)
    await props.onArchiveProject(item)
    setState("busyKey", undefined)
  }

  const handleAdd = async () => {
    if (platform.platform === "desktop") {
      await props.onAddProject()

      return
    }

    setShowAddInput((open) => !open)
  }

  const submitWebPath = async () => {
    const trimmed = newPath().trim()

    if (!trimmed || adding()) return
    setAdding(true)
    await props.onAddProjectPath(trimmed)
    setAdding(false)
    setNewPath("")
    setShowAddInput(false)
  }

  return (
    <Dialog
      size="large"
      fit
      containerClass="!w-[min(calc(100vw_-_32px),760px)] !max-h-[min(calc(100vh_-_48px),680px)] !rounded-[12px] !bg-v2-background-bg-base"
      class="[font-family:var(--v2-font-family-sans)]"
    >
      <DialogHeader closeLabel={tr("Close", "Fechar")}>
        <div class="flex min-w-0 flex-1 items-start justify-between gap-3 pe-2">
          <div class="flex min-w-0 items-start gap-2.5">
            <div class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-01 text-v2-text-text-accent">
              <ExplorerIcon size={16} />
            </div>
            <DialogTitleGroup
              title={tr("Project Manager", "Gerenciador de Projetos")}
              description={tr(
                "Rename, organize, archive sessions, or remove projects from your workspace list",
                "Renomeie, organize, arquive sessões ou exclua projetos da sua lista",
              )}
            />
          </div>

          <Button size="small" variant="contrast" onClick={() => void handleAdd()}>
            <span class="inline-flex items-center gap-1.5">
              <PlusSmallIcon size={13} />
              <span>{tr("Add Project", "Adicionar projeto")}</span>
            </span>
          </Button>
        </div>
      </DialogHeader>

      <DialogBody data-scrollable class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-1">
        <Show when={showAddInput()}>
          <form
            class="flex items-center gap-2 rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-2"
            onSubmit={(e) => {
              e.preventDefault()
              void submitWebPath()
            }}
          >
            <input
              type="text"
              autofocus
              value={newPath()}
              placeholder={tr("Project directory path...", "Caminho completo da pasta do projeto...")}
              class="min-w-0 flex-1 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 py-1.5 font-mono text-[12px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
              onInput={(e) => setNewPath(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setShowAddInput(false)
              }}
            />
            <Button type="submit" size="small" variant="submit" disabled={adding()}>
              {tr("Add", "Adicionar")}
            </Button>
          </form>
        </Show>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="relative min-w-[220px] flex-1">
            <SearchCodeIcon
              size={13}
              class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-v2-icon-icon-faint"
            />
            <input
              type="search"
              value={query()}
              placeholder={tr("Filter projects by name or folder...", "Filtrar projetos por nome ou pasta...")}
              class="w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 py-1.5 ps-8 pe-3 text-[12.5px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
          </div>

          <span class="text-[11.5px] text-v2-text-text-faint">
            {tr("{{total}} projects · {{hidden}} hidden", "{{total}} projetos · {{hidden}} ocultos", {
              total: projects().length,
              hidden: hiddenCount(),
            })}
          </span>
        </div>

        <Show
          when={filtered().length > 0}
          fallback={
            <div class="rounded-lg border border-dashed border-v2-border-border-muted bg-v2-background-bg-layer-01 px-4 py-8 text-center text-[12.5px] text-v2-text-text-faint">
              {query().trim()
                ? tr("No projects match your filter", "Nenhum projeto encontrado com esse filtro")
                : tr("No projects registered yet", "Nenhum projeto registrado ainda")}
            </div>
          }
        >
          <div class="flex flex-col gap-2">
            <For each={filtered()}>
              {(item) => {
                const isRenaming = () => state.renamingKey === item.key
                const isConfirmDelete = () => state.confirmDeleteKey === item.key
                const isBusy = () => state.busyKey === item.key

                return (
                  <div class="flex flex-col gap-2 rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3">
                    <div class="flex flex-wrap items-start justify-between gap-2">
                      <div class="min-w-0 flex-1">
                        <Show
                          when={isRenaming()}
                          fallback={
                            <div class="flex flex-wrap items-center gap-2">
                              <ExplorerIcon size={14} class="shrink-0 text-v2-icon-icon-muted" />
                              <span class="truncate text-[13px] font-semibold text-v2-text-text-base">
                                {item.name}
                              </span>
                              <Show when={item.hidden}>
                                <Badge variant="neutral">{tr("Hidden", "Oculto")}</Badge>
                              </Show>
                            </div>
                          }
                        >
                          <div class="flex max-w-md items-center gap-1.5">
                            <input
                              ref={(el) => requestAnimationFrame(() => {
                                el.focus()
                                el.select()
                              })}
                              type="text"
                              value={state.renameValue}
                              class="min-w-0 flex-1 rounded border border-v2-border-border-focus bg-v2-background-bg-base px-2 py-1 text-[12.5px] text-v2-text-text-base outline-none"
                              onInput={(e) => setState("renameValue", e.currentTarget.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault()
                                  void submitRename(item)
                                }

                                if (e.key === "Escape") {
                                  e.preventDefault()
                                  setState("renamingKey", undefined)
                                }
                              }}
                            />
                            <button
                              type="button"
                              class="flex size-6 shrink-0 items-center justify-center rounded text-v2-state-fg-success hover:bg-v2-overlay-simple-overlay-hover"
                              aria-label={tr("Save", "Salvar")}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => void submitRename(item)}
                            >
                              <CheckMarkIcon size={13} />
                            </button>
                            <button
                              type="button"
                              class="flex size-6 shrink-0 items-center justify-center rounded text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover"
                              aria-label={tr("Cancel", "Cancelar")}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => setState("renamingKey", undefined)}
                            >
                              <CloseXIcon size={12} />
                            </button>
                          </div>
                        </Show>

                        <div class="mt-0.5 truncate font-mono text-[11px] text-v2-text-text-faint" title={item.directory}>
                          {item.directory}
                        </div>
                      </div>

                      <div class="flex shrink-0 items-center gap-1.5 text-[11px] text-v2-text-text-muted">
                        <Badge variant="subtle">
                          {tr("{{count}} active", "{{count}} ativas", { count: item.activeSessions.length })}
                        </Badge>
                        <Show when={item.archivedSessions.length > 0}>
                          <Badge variant="neutral">
                            {tr("{{count}} archived", "{{count}} arquivadas", {
                              count: item.archivedSessions.length,
                            })}
                          </Badge>
                        </Show>
                      </div>
                    </div>

                    <div class="flex flex-wrap items-center justify-between gap-2 border-t border-v2-border-border-muted/70 pt-2">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <Button
                          size="small"
                          variant="neutral"
                          disabled={isBusy()}
                          onClick={() => {
                            props.onClose()
                            void props.onNewSession(item.directory)
                          }}
                        >
                          <span class="inline-flex items-center gap-1">
                            <PlusSmallIcon size={12} />
                            <span>{tr("New session", "Nova sessão")}</span>
                          </span>
                        </Button>

                        <Button
                          size="small"
                          variant="ghost-muted"
                          disabled={isBusy() || isRenaming()}
                          onClick={() => startRename(item)}
                        >
                          {tr("Rename", "Renomear")}
                        </Button>

                        <Button
                          size="small"
                          variant="ghost-muted"
                          disabled={isBusy()}
                          onClick={() => props.onToggleVisibility(item, !item.hidden)}
                        >
                          {item.hidden
                            ? tr("Show in sidebar", "Mostrar na sidebar")
                            : tr("Hide", "Ocultar")}
                        </Button>

                        <Show when={item.activeSessions.length > 0}>
                          <Button
                            size="small"
                            variant="ghost-muted"
                            disabled={isBusy()}
                            onClick={() => void handleArchive(item)}
                          >
                            <span class="inline-flex items-center gap-1">
                              <ArchiveBoxIcon size={12} />
                              <span>{tr("Archive sessions", "Arquivar sessões")}</span>
                            </span>
                          </Button>
                        </Show>

                        <Show when={platform.platform === "desktop" && !platform.windowRemote && Boolean(platform.revealPath || platform.openPath)}>
                          <Tooltip placement="top" value={tr("Reveal folder", "Abrir pasta no Explorador")}>
                            <Button
                              size="small"
                              variant="ghost-muted"
                              disabled={isBusy()}
                              onClick={() => void props.onRevealFolder(item.directory)}
                            >
                              <span class="inline-flex items-center gap-1">
                                <ExternalOpenIcon size={12} />
                                <span>{tr("Folder", "Pasta")}</span>
                              </span>
                            </Button>
                          </Tooltip>
                        </Show>

                        <Tooltip placement="top" value={tr("Project settings", "Configurações do projeto")}>
                          <Button
                            size="small"
                            variant="ghost-muted"
                            disabled={isBusy()}
                            onClick={() => {
                              props.onClose()
                              props.onOpenSettings(item.directory)
                            }}
                          >
                            <span class="inline-flex items-center gap-1">
                              <SettingsGearIcon size={12} />
                              <span>{tr("Settings", "Configurações")}</span>
                            </span>
                          </Button>
                        </Tooltip>
                      </div>

                      <Show
                        when={isConfirmDelete()}
                        fallback={
                          <Button
                            size="small"
                            variant="ghost-danger"
                            disabled={isBusy()}
                            onClick={() => setState("confirmDeleteKey", item.key)}
                          >
                            {tr("Delete", "Excluir")}
                          </Button>
                        }
                      >
                        <div class="flex items-center gap-1.5">
                          <Button
                            size="small"
                            variant="ghost-danger"
                            disabled={isBusy()}
                            onClick={() => void handleDelete(item)}
                          >
                            {tr("Confirm delete", "Confirmar exclusão")}
                          </Button>
                          <Button
                            size="small"
                            variant="ghost-muted"
                            disabled={isBusy()}
                            onClick={() => setState("confirmDeleteKey", undefined)}
                          >
                            {tr("Cancel", "Cancelar")}
                          </Button>
                        </div>
                      </Show>
                    </div>
                  </div>
                )
              }}
            </For>
          </div>
        </Show>
      </DialogBody>

      <DialogFooter>
        <div class="flex w-full items-center justify-between gap-2">
          <span class="text-[11px] text-v2-text-text-faint">
            {tr(
              "Deleting removes the project from your list and deletes its sessions without modifying local files on disk.",
              "Excluir remove o projeto da lista e apaga suas sessões, sem alterar arquivos no disco.",
            )}
          </span>
          <Button size="small" variant="submit" onClick={props.onClose}>
            {tr("Close", "Fechar")}
          </Button>
        </div>
      </DialogFooter>
    </Dialog>
  )
}
