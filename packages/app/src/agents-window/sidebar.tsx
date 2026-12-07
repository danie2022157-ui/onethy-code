import { batch, createEffect, createMemo, For, onCleanup, Show, untrack, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { Key } from "@solid-primitives/keyed"
import { useLocation, useNavigate } from "@solidjs/router"
import type { SessionInfo } from "@opencode/client/promise"
import { getFilename } from "@opencode/util/path"
import { useDialog } from "@opencode/ui/context/dialog"
import { Menu } from "@opencode/ui/menu"
import { ResizeHandle } from "@opencode/ui/resize-handle"
import { Spinner } from "@opencode/ui/spinner"
import { Loader } from "@opencode/ui/loader"
import { Tooltip } from "@opencode/ui/tooltip"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { usePlatform } from "@/runtime/platform/platform"
import { usePluginServers } from "@/runtime/plugin/servers"
import { useGlobal } from "@/runtime/server/runtime"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import type { Project } from "@/runtime/server/types"
import { useSettingsSurface } from "@/settings/surface"
import { useCommand } from "@/shell/commands/command"
import { useLayout } from "@/shell/state/layout"
import { useTabs } from "@/shell/tabs/tabs"
import { sessionTitle } from "@/session/title"
import { sessionTreeIDs } from "@/session/requests/session-request-tree"
import { notifySessionTabsRemoved } from "@/shell/titlebar/session-events"
import { showToast } from "@/shell/notifications/toast"
import { isNeutralDirectory, isNeutralProject, isNeutralSession } from "@/workspaces/neutral"
import { pathKey } from "@/workspaces/path-key"
import { useDirectoryPicker } from "@/workspaces/selection/picker"
import { projectSettingsKey, useSettings } from "@/settings/model"
import { useWorkbench } from "@/workbench/state"
import {
  AgentsIcon,
  ExplorerIcon,
  ExtensionsBlocksIcon,
  GitBranchIcon,
  McpPlugIcon,
  SearchCodeIcon,
  SessionsIcon,
  SkillsSparkIcon,
} from "@/workbench/icons"
import {
  ArchiveBoxIcon,
  AutomationsClockIcon,
  CanvasBoardIcon,
  CheckMarkIcon,
  ChevronIcon,
  CloseXIcon,
  FilterFunnelIcon,
  HookBoltIcon,
  InstructionsBookIcon,
  MoreDotsIcon,
  OverviewHomeIcon,
  PluginPuzzleIcon,
  PlusSmallIcon,
  ToolsWrenchIcon,
} from "./icons"
import {
  useAgentsWindow,
  type CustomizationSectionId,
  type SessionFilterMode,
} from "./state"
import { ProjectManagerDialog, type ManagedProjectItem } from "./project-manager-dialog"

type CustomizationNavItem = {
  id: CustomizationSectionId
  labelEn: string
  labelPt: string
  icon: Component<{ size?: number; class?: string }>
}

const CUSTOMIZATION_ITEMS: readonly CustomizationNavItem[] = [
  { id: "overview", labelEn: "Overview", labelPt: "Overview", icon: OverviewHomeIcon },
  { id: "plugins", labelEn: "Plugins", labelPt: "Plugins", icon: PluginPuzzleIcon },
  { id: "mcp", labelEn: "MCP Servers", labelPt: "MCP Servers", icon: McpPlugIcon },
  { id: "skills", labelEn: "Skills", labelPt: "Skills", icon: SkillsSparkIcon },
  { id: "instructions", labelEn: "Instructions", labelPt: "Instructions", icon: InstructionsBookIcon },
  { id: "canvases", labelEn: "Canvases", labelPt: "Canvases", icon: CanvasBoardIcon },
  { id: "agents", labelEn: "Agents", labelPt: "Agents", icon: AgentsIcon },
  { id: "hooks", labelEn: "Hooks", labelPt: "Hooks", icon: HookBoltIcon },
  { id: "tools", labelEn: "Tools", labelPt: "Tools", icon: ToolsWrenchIcon },
  { id: "extensions", labelEn: "Extensions", labelPt: "Extensions", icon: ExtensionsBlocksIcon },
]

export function AgentsSidebar() {
  const navigate = useNavigate()
  const location = useLocation()
  const dialog = useDialog()
  const platform = usePlatform()
  const pluginServers = usePluginServers()
  const global = useGlobal()
  const settings = useSettings()
  const settingsSurface = useSettingsSurface()
  const command = useCommand()
  const workbench = useWorkbench()
  const agentsWindow = useAgentsWindow()
  const servers = useServers()
  const layout = useLayout()
  const tabs = useTabs()
  const pickDirectory = useDirectoryPicker()
  const { tr, relativeTime } = useOnethyI18n()

  const remoteWindow = () => platform.windowRemote
  const isSshWindow = () => remoteWindow()?.kind === "ssh"
  const isLocalServer = createMemo(() => {
    if (isSshWindow()) return false
    const conn = workbench.activeServer()

    return conn ? ServerConnection.local(conn) : true
  })
  const sshPluginServers = createMemo(() => pluginServers.list().filter((item) => item.plugin === "ssh"))
  const currentSshStatus = createMemo(() => {
    const remote = remoteWindow()

    if (!remote) return undefined
    const conn = workbench.activeServer()
    const health = conn ? global.servers.health[ServerConnection.key(conn)] : undefined
    const connecting = conn?.type === "plugin" ? conn.connecting : false

    return {
      label: remote.hostLabel,
      serverId: remote.serverId,
      connected: Boolean(health?.healthy) && !health?.checking,
      connecting: Boolean(connecting || health?.checking),
    }
  })

  const [state, setState] = createStore<{
    sessions: readonly SessionInfo[]
    archivedSessions: readonly SessionInfo[]
    loading: boolean
    loadError: string | undefined
    renamingId: string | undefined
    renameValue: string
    confirmDeleteId: string | undefined
    renamingProjectDir: string | undefined
    renameProjectValue: string
    renamedProjectNames: Record<string, string | undefined>
    confirmDeleteProjectDir: string | undefined
    openProjectMenuKey: string | undefined
    openSessionMenuId: string | undefined
    showAddProjectInput: boolean
    newProjectPath: string
    addingProject: boolean
    busySessionId: string | undefined
    busyProjectDir: string | undefined
    agentCount: number
    pluginCount: number
    inboxShowAll: boolean
  }>({
    sessions: [],
    archivedSessions: [],
    loading: false,
    loadError: undefined,
    renamingId: undefined,
    renameValue: "",
    confirmDeleteId: undefined,
    renamingProjectDir: undefined,
    renameProjectValue: "",
    renamedProjectNames: {},
    confirmDeleteProjectDir: undefined,
    openProjectMenuKey: undefined,
    openSessionMenuId: undefined,
    showAddProjectInput: false,
    newProjectPath: "",
    addingProject: false,
    busySessionId: undefined,
    busyProjectDir: undefined,
    agentCount: 0,
    pluginCount: 0,
    inboxShowAll: false,
  })

  let fetchGen = 0

  const loadSessions = async (options?: { readonly includeArchived?: boolean }) => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) {
      batch(() => {
        setState("sessions", [])
        setState("archivedSessions", [])
        setState("loading", false)
        setState("loadError", undefined)
      })

      return
    }

    const gen = ++fetchGen
    const shouldLoadArchived = options?.includeArchived ?? true
    setState("loading", true)
    setState("loadError", undefined)

    const [activeRes, archivedRes] = await Promise.all([
      ctx.sdk.api.session
        .list({ limit: 120, order: "desc", parentID: null, archived: false })
        .then((res) => ({ ok: true as const, data: res.data }))
        .catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) })),
      shouldLoadArchived
        ? ctx.sdk.api.session
            .list({ limit: 60, order: "desc", parentID: null, archived: true })
            .then((res) => ({ ok: true as const, data: res.data }))
            .catch(() => ({ ok: true as const, data: [] as SessionInfo[] }))
        : Promise.resolve(undefined),
    ])

    if (gen !== fetchGen) return

    batch(() => {
      setState("loading", false)

      if (!activeRes.ok) {
        setState("loadError", activeRes.error)

        return
      }

      setState("sessions", activeRes.data)
      if (archivedRes) setState("archivedSessions", archivedRes.data)
      setState("loadError", undefined)
    })
  }

  createEffect(() => {
    const ctx = workbench.activeServerCtx()
    fetchGen += 1

    if (!ctx) {
      batch(() => {
        setState("sessions", [])
        setState("archivedSessions", [])
        setState("loading", false)
      })

      return
    }

    if (ctx.sdk.connection.status() !== "connected") return

    void loadSessions({ includeArchived: true })
  })

  createEffect(() => {
    const ctx = workbench.activeServerCtx()
    const status = ctx?.sdk.connection.status()
    const needsArchived =
      agentsWindow.sessionFilter() === "archived" ||
      !agentsWindow.isGroupCollapsed("done") ||
      agentsWindow.showArchived()

    if (!ctx || status !== "connected" || !needsArchived || state.archivedSessions.length > 0) return

    void loadSessions({ includeArchived: true })
  })

  const customizationKey = createMemo(() => {
    const ctx = workbench.activeServerCtx()
    const loc = workbench.activeLocation() ?? ctx?.data.location.default()

    if (!ctx || !loc?.directory) return undefined

    return `${ctx.sdk.url}\0${loc.directory}`
  })

  createEffect(() => {
    const key = customizationKey()

    if (!key) {
      batch(() => {
        setState("agentCount", 0)
        setState("pluginCount", 0)
      })

      return
    }

    const ctx = untrack(workbench.activeServerCtx)
    const loc = untrack(() => workbench.activeLocation() ?? ctx?.data.location.default())

    if (!ctx || !loc?.directory) return

    const cachedAgents = ctx.data.location.agent.list(loc)

    if (cachedAgents !== undefined) setState("agentCount", cachedAgents.length)
    else {
      void ctx.sdk.api.agent
        .list({ location: loc })
        .then((res) => setState("agentCount", res.data.length))
        .catch(() => undefined)
    }

    void ctx.sdk.api.plugin
      .list({ location: loc })
      .then((res) => setState("pluginCount", res.data.length))
      .catch(() => undefined)
  })

  createEffect(() => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return

    let timer: ReturnType<typeof setTimeout> | undefined
    let includeArchived = false

    const scheduleReload = (withArchived = false) => {
      if (withArchived) includeArchived = true
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        const reloadArchived = includeArchived
        includeArchived = false
        void loadSessions(reloadArchived ? { includeArchived: true } : undefined)
      }, 150)
    }

    const unsubCreated = ctx.data.on("session.created", () => scheduleReload())
    const unsubForked = ctx.data.on("session.forked", () => scheduleReload())
    const unsubArchived = ctx.data.on("session.archived", () => scheduleReload(true))
    const unsubUnarchived = ctx.data.on("session.unarchived", () => scheduleReload(true))
    const unsubDeleted = ctx.data.on("session.deleted", () => scheduleReload(true))

    onCleanup(() => {
      if (timer !== undefined) clearTimeout(timer)
      unsubCreated()
      unsubForked()
      unsubArchived()
      unsubUnarchived()
      unsubDeleted()
    })
  })

  // Auto-disarm delete confirmations
  createEffect(() => {
    const id = state.confirmDeleteId

    if (!id) return
    const timer = setTimeout(() => {
      if (state.confirmDeleteId === id) setState("confirmDeleteId", undefined)
    }, 15_000)
    onCleanup(() => clearTimeout(timer))
  })

  createEffect(() => {
    const dir = state.confirmDeleteProjectDir

    if (!dir) return

    const timer = setTimeout(() => {
      if (state.confirmDeleteProjectDir === dir) setState("confirmDeleteProjectDir", undefined)
    }, 15_000)

    onCleanup(() => clearTimeout(timer))
  })

  const mergedActiveSessions = createMemo<readonly SessionInfo[]>(() => {
    const ctx = workbench.activeServerCtx()
    const live = (ctx?.data.session.list() ?? []).filter((item) => !item.parentID && !item.time.archived)
    const map = new Map<string, SessionInfo>()

    for (const item of state.sessions) {
      if (!item.parentID && !item.time.archived) map.set(item.id, item)
    }

    for (const item of live) {
      map.set(item.id, item)
    }

    return [...map.values()].sort((a, b) => (b.time.updated ?? b.time.created) - (a.time.updated ?? a.time.created))
  })

  const isSessionRunning = (id: string) => workbench.activeServerCtx()?.data.session.status(id) === "running"

  const sessionNeedsAttention = (id: string) => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return false

    const session = ctx.data.session.get(id)
    const autoApproves = settings.permissions.autoApproves(projectSettingsKey(ctx.sdk.scope, session?.projectID))
    const hasPermission = !autoApproves && (ctx.data.session.permission.list(id)?.length ?? 0) > 0

    return hasPermission || (ctx.data.session.form.list(id)?.length ?? 0) > 0
  }

  const formatTitle = (session: SessionInfo) => {
    const cleaned = sessionTitle(session.title)

    if (!cleaned || cleaned === "New session") return tr("New session", "Nova sessão")

    return cleaned
  }

  const matchesQuery = (session: SessionInfo, query: string) => {
    if (!query) return true
    const title = formatTitle(session).toLowerCase()
    const project = (getFilename(session.location.directory) || session.location.directory).toLowerCase()

    return title.includes(query) || project.includes(query) || session.id.toLowerCase().includes(query)
  }

  const isInboxMode = () => settings.appearance.tabLayout() === "inbox"

  const isSessionUnread = (session: SessionInfo) =>
    session.time.idle !== undefined && (session.time.viewed === undefined || session.time.idle > session.time.viewed)

  const isSessionInboxPriority = (session: SessionInfo) => {
    const r = activeRoute()

    if (r.type === "session" && r.sessionId === session.id) return true

    return isSessionRunning(session.id) || sessionNeedsAttention(session.id) || isSessionUnread(session)
  }

  const filteredSessions = createMemo(() => {
    const filter = agentsWindow.sessionFilter()
    const query = agentsWindow.sessionSearchQuery().trim().toLowerCase()
    const base =
      filter === "archived"
        ? state.archivedSessions
        : agentsWindow.showArchived()
          ? [...mergedActiveSessions(), ...state.archivedSessions]
          : mergedActiveSessions()

    return base.filter((session) => {
      if (filter === "running" && !isSessionRunning(session.id)) return false
      if (filter === "attention" && !sessionNeedsAttention(session.id)) return false
      if (filter === "done" && (isSessionRunning(session.id) || sessionNeedsAttention(session.id))) return false
      if (isInboxMode() && !state.inboxShowAll && filter === "all" && !query && !isSessionInboxPriority(session)) {
        return false
      }

      return matchesQuery(session, query)
    })
  })

  type ProjectGroup = {
    key: string
    directory: string
    name: string
    project: Project | undefined
    items: SessionInfo[]
  }

  const groupedSessions = createMemo(() => {
    const ctx = workbench.activeServerCtx()
    const all = filteredSessions()
    const filter = agentsWindow.sessionFilter()
    const query = agentsWindow.sessionSearchQuery().trim().toLowerCase()
    const quickChats = all.filter((session) => !session.time.archived)
    const archivedMap = new Map<string, SessionInfo>()
    const projectMap = new Map<string, ProjectGroup>()

    // Seed with client's used and known server projects so every non-hidden project and its sessions show cleanly.
    for (const proj of [...(ctx?.projects.used() ?? []), ...(ctx?.projects.unique() ?? [])]) {
      if (isNeutralProject(ctx, proj)) continue
      const dir = proj.worktree
      const k = pathKey(dir)

      if (agentsWindow.isProjectHidden(k)) continue
      const displayName = state.renamedProjectNames[k] || proj.name?.trim() || getFilename(dir) || dir

      if (query && !displayName.toLowerCase().includes(query) && !dir.toLowerCase().includes(query)) continue

      if (!projectMap.has(k)) {
        projectMap.set(k, {
          key: k,
          directory: dir,
          name: displayName,
          project: proj,
          items: [],
        })
      }
    }

    for (const session of all) {
      if (session.time.archived) {
        archivedMap.set(session.id, session)
        continue
      }

      if (isNeutralSession(ctx, session)) continue
      const dir = session.location.directory
      const proj = ctx?.projects.forDirectory(dir)
      const groupDir = proj?.worktree ?? dir
      const k = pathKey(groupDir)

      if (agentsWindow.isProjectHidden(k)) continue
      const existing = projectMap.get(k)

      if (existing) {
        existing.items.push(session)
        continue
      }

      const displayName = state.renamedProjectNames[k] || proj?.name?.trim() || getFilename(groupDir) || groupDir

      projectMap.set(k, {
        key: k,
        directory: groupDir,
        name: displayName,
        project: proj,
        items: [session],
      })
    }

    for (const session of state.archivedSessions) {
      if (!matchesQuery(session, query)) continue
      if (!archivedMap.has(session.id)) archivedMap.set(session.id, session)
    }

    const doneMap = new Map<string, SessionInfo>()
    const archivedList = [...archivedMap.values()].sort(
      (a, b) => (b.time.updated ?? b.time.created) - (a.time.updated ?? a.time.created),
    )

    for (const session of archivedList) {
      doneMap.set(session.id, session)
    }

    if (filter !== "archived") {
      for (const session of quickChats) {
        if (!isSessionRunning(session.id) && !sessionNeedsAttention(session.id) && !doneMap.has(session.id)) {
          doneMap.set(session.id, session)
        }
      }
    }

    const groups = [...projectMap.values()].sort((a, b) => {
      const aRunning = a.items.some((item) => isSessionRunning(item.id)) ? 1 : 0
      const bRunning = b.items.some((item) => isSessionRunning(item.id)) ? 1 : 0

      if (aRunning !== bRunning) return bRunning - aRunning

      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
    })

    return {
      quickChats,
      projects: groups,
      done: [...doneMap.values()],
    }
  })

  const customizationCounts = createMemo<Partial<Record<CustomizationSectionId, number>>>(() => {
    const ctx = workbench.activeServerCtx()
    const loc = workbench.activeLocation() ?? ctx?.data.location.default()

    if (!ctx || !loc) return {}

    const mcps = ctx.data.location.mcp.server.list(loc) ?? []
    const skills = ctx.data.location.skill.list(loc) ?? []
    const commands = ctx.data.location.command.list(loc) ?? []
    const hooksCount = skills.filter((item) => item.name.toLowerCase().includes("hook")).length +
      commands.filter((item) => item.name.toLowerCase().includes("hook")).length

    return {
      plugins: state.pluginCount || undefined,
      mcp: mcps.length || undefined,
      skills: skills.length || undefined,
      agents: state.agentCount || undefined,
      hooks: hooksCount || undefined,
      tools: commands.length + mcps.length > 0 ? commands.length + mcps.length : undefined,
      extensions: state.pluginCount || undefined,
    }
  })

  const activeRoute = () => layout.route()

  const startNewSession = async (directory?: string) => {
    const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]
    const dir = directory ?? workbench.activeServerCtx()?.data.location.default().directory

    if (!conn || !dir) {
      navigate("/")

      return
    }

    await tabs.newDraft({ server: ServerConnection.key(conn), directory: dir }, "")
  }

  const openSession = (session: SessionInfo) => {
    const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]
    const ctx = workbench.activeServerCtx()

    if (!conn || !ctx) return
    ctx.data.session.remember(session)
    void ctx.data.session.message.sync(session.id).catch(() => undefined)
    if (!isNeutralDirectory(ctx, session.location.directory)) ctx.projects.touch(session.location.directory)
    const tab = tabs.addSessionTab({ server: ServerConnection.key(conn), sessionId: session.id })
    tabs.select(tab)
  }

  const beginRename = (session: SessionInfo, rowKey: string) => {
    batch(() => {
      setState("openSessionMenuId", undefined)
      setState("renamingId", rowKey)
      setState("renameValue", formatTitle(session))
    })
  }

  const commitRename = async (session: SessionInfo) => {
    const nextTitle = state.renameValue.trim()
    setState("renamingId", undefined)

    if (!nextTitle || nextTitle === formatTitle(session)) return
    const ctx = workbench.activeServerCtx()

    if (!ctx) return
    setState("busySessionId", session.id)

    const ok = await ctx.sdk.api.session
      .update({ sessionID: session.id, title: nextTitle })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to rename session", "Falha ao renomear sessão"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("busySessionId", undefined)

    if (!ok) return
    ctx.data.session.invalidate(session.id)
    void loadSessions()
  }

  const forkSession = async (session: SessionInfo) => {
    const conn = workbench.activeServer()
    const ctx = workbench.activeServerCtx()

    if (!conn || !ctx) return
    setState("busySessionId", session.id)

    const forked = await ctx.sdk.api.session
      .fork({ sessionID: session.id })
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to duplicate session", "Falha ao duplicar sessão"),
          description: err instanceof Error ? err.message : String(err),
        })

        return undefined
      })

    setState("busySessionId", undefined)

    if (!forked) return
    ctx.data.session.remember(forked)
    const tab = tabs.addSessionTab({ server: ServerConnection.key(conn), sessionId: forked.id })
    tabs.select(tab)
    void loadSessions()
    showToast({ variant: "success", title: tr("Session duplicated", "Sessão duplicada"), description: formatTitle(forked) })
  }

  const toggleArchiveSession = async (session: SessionInfo) => {
    const conn = workbench.activeServer()
    const ctx = workbench.activeServerCtx()

    if (!conn || !ctx) return
    const archived = !session.time.archived
    setState("busySessionId", session.id)

    const ok = await ctx.sdk.api.session
      .update({ sessionID: session.id, archived })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to update session", "Falha ao atualizar sessão"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("busySessionId", undefined)

    if (!ok) return
    ctx.data.session.invalidate(session.id)

    if (archived) {
      const ids = sessionTreeIDs(ctx.data.session.list(), session.id)
      notifySessionTabsRemoved({
        server: ServerConnection.key(conn),
        directory: session.location.directory,
        sessionIDs: ids,
      })
    }

    void loadSessions({ includeArchived: true })
    showToast({
      variant: "default",
      title: archived ? tr("Session archived", "Sessão arquivada") : tr("Session restored", "Sessão restaurada"),
      description: formatTitle(session),
    })
  }

  const armDeleteSession = (rowKey: string) => {
    batch(() => {
      setState("openSessionMenuId", undefined)
      setState("confirmDeleteId", rowKey)
    })
  }

  const deleteSession = async (session: SessionInfo) => {
    const conn = workbench.activeServer()
    const ctx = workbench.activeServerCtx()

    if (!conn || !ctx) return
    setState("confirmDeleteId", undefined)
    setState("busySessionId", session.id)

    const ids = sessionTreeIDs(ctx.data.session.list(), session.id)
    const ok = await ctx.data.session
      .remove(session.id)
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to delete session", "Falha ao excluir sessão"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("busySessionId", undefined)

    if (!ok) return
    notifySessionTabsRemoved({
      server: ServerConnection.key(conn),
      directory: session.location.directory,
      sessionIDs: ids,
    })
    void loadSessions()
    showToast({ variant: "default", title: tr("Session deleted", "Sessão excluída"), description: formatTitle(session) })
  }

  const addProjectDirectory = async (directory: string) => {
    const trimmed = directory.trim()

    if (!trimmed || state.addingProject) return
    const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]
    const ctx = workbench.activeServerCtx()

    if (!conn || !ctx) return

    setState("addingProject", true)

    const added = await ctx.projects.add(trimmed)

    setState("addingProject", false)

    if (!added) return

    batch(() => {
      setState("showAddProjectInput", false)
      setState("newProjectPath", "")
    })

    const targetDir = added.worktree
    const serverKey = ServerConnection.key(conn)
    agentsWindow.unhideProject(pathKey(targetDir))
    ctx.projects.touch(targetDir)
    layout.home.setSelection({ server: serverKey, directory: targetDir })
    showToast({
      variant: "success",
      title: tr("Project added", "Projeto adicionado"),
      description: added.name?.trim() || getFilename(targetDir) || targetDir,
    })
    await tabs.newDraft({ server: serverKey, directory: targetDir }, "")
  }

  const openAddProject = async () => {
    const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]

    if (conn) {
      pickDirectory({
        server: conn,
        title: tr("Add Project Folder", "Adicionar Pasta de Projeto"),
        onSelect: (picked) => {
          const dir = Array.isArray(picked) ? picked[0] : picked

          if (dir) void addProjectDirectory(dir)
        },
      })

      return
    }

    setState("showAddProjectInput", !state.showAddProjectInput)
  }

  const beginProjectRename = (group: ProjectGroup) => {
    batch(() => {
      setState("openProjectMenuKey", undefined)
      setState("renamingProjectDir", group.directory)
      setState("renameProjectValue", group.name)
    })
  }

  const renameProject = async (
    target: { key: string; directory: string; name: string; project: Project | undefined },
    nextNameRaw: string,
  ): Promise<boolean> => {
    const nextName = nextNameRaw.trim()

    if (!nextName || nextName === target.name) return false
    const ctx = workbench.activeServerCtx()

    if (!ctx) return false

    const folderName = getFilename(target.directory) || target.directory
    const persistedName = nextName === folderName ? "" : nextName
    const resolvedProject = target.project ?? ctx.projects.forDirectory(target.directory)

    setState("busyProjectDir", target.directory)

    const ok = await (async () => {
      const resolved = resolvedProject ?? (await ctx.projects.add(target.directory))

      if (resolved?.id && resolved.id !== "global") {
        const updated = await ctx.sdk.api.project.update({ projectID: resolved.id, name: persistedName })
        ctx.sync.project.update(updated)

        return true
      }

      ctx.sync.project.meta(target.directory, { name: persistedName })

      return true
    })().catch((err) => {
      showToast({
        variant: "error",
        title: tr("Failed to rename project", "Falha ao renomear projeto"),
        description: err instanceof Error ? err.message : String(err),
      })

      return false
    })

    setState("busyProjectDir", undefined)

    if (!ok) return false
    setState("renamedProjectNames", target.key, nextName)
    showToast({
      variant: "success",
      title: tr("Project renamed", "Projeto renomeado"),
      description: nextName,
    })

    return true
  }

  const commitProjectRename = async (group: ProjectGroup) => {
    if (state.renamingProjectDir !== group.directory) return
    const nextName = state.renameProjectValue
    setState("renamingProjectDir", undefined)
    await renameProject(group, nextName)
  }

  const openProjectSettings = (group: ProjectGroup) => {
    const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]

    if (!conn) return
    setState("openProjectMenuKey", undefined)
    settingsSurface.openProject({
      server: ServerConnection.key(conn),
      project: group.directory,
    })
  }

  const openProjectInAux = async (group: ProjectGroup, tab: "files" | "terminal") => {
    const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]
    const ctx = workbench.activeServerCtx()

    setState("openProjectMenuKey", undefined)

    if (conn) {
      const serverKey = ServerConnection.key(conn)
      layout.home.setSelection({ server: serverKey, directory: group.directory })
      ctx?.projects.touch(group.directory)

      const currentDir = workbench.activeDirectory()

      if (!currentDir || pathKey(currentDir) !== group.key) {
        const firstSession = group.items[0]

        if (firstSession) {
          openSession(firstSession)
        } else {
          await tabs.newDraft({ server: serverKey, directory: group.directory }, "")
        }
      }
    }

    agentsWindow.openAuxTab(tab)
  }

  const openProjectGit = (group: ProjectGroup) => {
    const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]
    const ctx = workbench.activeServerCtx()

    setState("openProjectMenuKey", undefined)

    if (conn) {
      const serverKey = ServerConnection.key(conn)
      layout.home.setSelection({ server: serverKey, directory: group.directory })
      ctx?.projects.touch(group.directory)
    }

    navigate("/git")
  }

  const revealProjectFolder = async (group: ProjectGroup) => {
    if (platform.revealPath) {
      await platform.revealPath(group.directory)

      return
    }

    if (platform.openPath) {
      await platform.openPath(group.directory)
    }
  }

  const copyProjectPath = async (group: ProjectGroup) => {
    await (platform.writeClipboardText?.(group.directory) ?? navigator.clipboard.writeText(group.directory)).catch(
      () => undefined,
    )
    showToast({
      variant: "success",
      title: tr("Path copied", "Caminho copiado"),
      description: group.directory,
    })
  }

  const archiveProjectSessions = async (group: {
    key: string
    directory: string
    name: string
    items: readonly SessionInfo[]
  }) => {
    const conn = workbench.activeServer()
    const ctx = workbench.activeServerCtx()

    if (!conn || !ctx || group.items.length === 0) return
    setState("busyProjectDir", group.directory)

    const allSessions = ctx.data.session.list()
    const removedIDs: string[] = []

    await Promise.all(
      group.items.map(async (session) => {
        const ok = await ctx.sdk.api.session
          .update({ sessionID: session.id, archived: true })
          .then(() => true)
          .catch(() => false)

        if (!ok) return
        ctx.data.session.invalidate(session.id)
        removedIDs.push(...sessionTreeIDs(allSessions, session.id))
      }),
    )

    setState("busyProjectDir", undefined)

    if (removedIDs.length > 0) {
      notifySessionTabsRemoved({
        server: ServerConnection.key(conn),
        directory: group.directory,
        sessionIDs: [...new Set(removedIDs)],
      })
    }

    void loadSessions({ includeArchived: true })
    showToast({
      variant: "default",
      title: tr("Project sessions archived", "Sessões do projeto arquivadas"),
      description: group.name,
    })
  }

  const toggleProjectVisibility = (target: { key: string; directory: string; name: string }, hide: boolean) => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return

    if (hide) {
      agentsWindow.hideProject(target.key)
      ctx.projects.hide({ worktree: target.directory })
      showToast({
        variant: "default",
        title: tr("Project removed from sidebar", "Projeto ocultado da sidebar"),
        description: target.name,
      })

      return
    }

    agentsWindow.unhideProject(target.key)
    ctx.projects.touch(target.directory)
    showToast({
      variant: "success",
      title: tr("Project shown in sidebar", "Projeto exibido na sidebar"),
      description: target.name,
    })
  }

  const hideProjectFromSidebar = (group: ProjectGroup) => {
    setState("openProjectMenuKey", undefined)
    toggleProjectVisibility(group, true)
  }

  const armDeleteProject = (group: ProjectGroup) => {
    batch(() => {
      setState("openProjectMenuKey", undefined)
      setState("confirmDeleteProjectDir", group.directory)
    })
  }

  const deleteProjectAndSessions = async (group: {
    key: string
    directory: string
    name: string
    items: readonly SessionInfo[]
  }) => {
    const conn = workbench.activeServer()
    const ctx = workbench.activeServerCtx()

    setState("openProjectMenuKey", undefined)

    if (!conn || !ctx) return
    setState("confirmDeleteProjectDir", undefined)
    setState("busyProjectDir", group.directory)

    const allSessions = ctx.data.session.list()
    const matchingSessions = [
      ...group.items,
      ...state.archivedSessions.filter((item) => {
        const ownerDir = ctx.projects.forDirectory(item.location.directory)?.worktree ?? item.location.directory

        return pathKey(ownerDir) === group.key
      }),
    ]
    const uniqueSessions = [...new Map(matchingSessions.map((item) => [item.id, item])).values()]
    const removedIDs: string[] = []

    await Promise.all(
      uniqueSessions.map(async (session) => {
        const ids = sessionTreeIDs(allSessions, session.id)
        const ok = await ctx.data.session
          .remove(session.id)
          .then(() => true)
          .catch(() => false)

        if (ok) removedIDs.push(...ids)
      }),
    )

    const matchingProjects = ctx.projects
      .list()
      .filter((item) => item.id !== "global" && pathKey(item.worktree) === group.key)
    let archived = matchingProjects.length === 0

    if (matchingProjects.length > 0) {
      const results = await Promise.all(
        matchingProjects.map(async (project) => {
          const updated = await ctx.sdk.api.project
            .update({ projectID: project.id, archived: true })
            .catch(() => undefined)

          if (!updated) return false
          ctx.sync.project.update(updated)

          return true
        }),
      )
      archived = results.every(Boolean)
    }

    if (archived) agentsWindow.unhideProject(group.key)
    if (!archived) agentsWindow.hideProject(group.key)
    ctx.projects.hide({ worktree: group.directory })
    const homeSel = layout.home.selection()

    if (homeSel.directory && pathKey(homeSel.directory) === group.key) {
      layout.home.setSelection({ server: homeSel.server, directory: undefined })
    }
    setState("busyProjectDir", undefined)

    if (removedIDs.length > 0) {
      notifySessionTabsRemoved({
        server: ServerConnection.key(conn),
        directory: group.directory,
        sessionIDs: [...new Set(removedIDs)],
      })
    }

    void loadSessions({ includeArchived: true })
    showToast({
      variant: "default",
      title: tr("Project removed & sessions deleted", "Projeto excluído da lista e sessões apagadas"),
      description: tr("Local files on disk were not modified.", "Os arquivos locais no disco não foram alterados."),
    })
  }

  const openProjectManager = () => {
    void loadSessions({ includeArchived: true })
    void dialog.show(() => (
      <ProjectManagerDialog
        sessions={mergedActiveSessions}
        archivedSessions={() => state.archivedSessions}
        renamedProjectNames={state.renamedProjectNames}
        onRenameProject={(item, nextName) => renameProject(item, nextName)}
        onDeleteProject={(item: ManagedProjectItem) =>
          deleteProjectAndSessions({
            key: item.key,
            directory: item.directory,
            name: item.name,
            items: [...item.activeSessions, ...item.archivedSessions],
          })
        }
        onArchiveProject={(item: ManagedProjectItem) =>
          archiveProjectSessions({
            key: item.key,
            directory: item.directory,
            name: item.name,
            items: item.activeSessions,
          })
        }
        onToggleVisibility={(item, hide) => toggleProjectVisibility(item, hide)}
        onNewSession={(directory) => startNewSession(directory)}
        onOpenSettings={(directory) => {
          const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]

          if (!conn) return
          settingsSurface.openProject({ server: ServerConnection.key(conn), project: directory })
        }}
        onRevealFolder={(directory) => revealProjectFolder({ key: pathKey(directory), directory, name: directory, project: undefined, items: [] })}
        onAddProject={() => openAddProject()}
        onAddProjectPath={(directory) => addProjectDirectory(directory)}
        onClose={() => dialog.close()}
      />
    ))
  }

  const filterLabel = (mode: SessionFilterMode) => {
    if (mode === "running") return tr("Running", "Em execução")
    if (mode === "attention") return tr("Needs attention", "Requer atenção")
    if (mode === "done") return tr("Completed", "Concluídas")
    if (mode === "archived") return tr("Archived", "Arquivadas")

    return tr("All sessions", "Todas as sessões")
  }

  const renderSessionRow = (session: () => SessionInfo, section: string) => {
    const active = () => {
      const r = activeRoute()

      return r.type === "session" && r.sessionId === session().id
    }

    const rowKey = () => `${section}:${session().id}`
    const running = () => isSessionRunning(session().id)
    const attention = () => sessionNeedsAttention(session().id)
    const isRenaming = () => state.renamingId === rowKey()
    const isArmedDelete = () => state.confirmDeleteId === rowKey()
    const isMenuOpen = () => state.openSessionMenuId === rowKey()

    return (
      <div
        data-slot="agents-sidebar-row"
        data-active={active() ? "true" : "false"}
        class="group cursor-pointer"
        title={`${formatTitle(session())} · ${relativeTime(session().time.updated ?? session().time.created)}`}
        onClick={() => {
          if (isRenaming() || isArmedDelete()) return
          openSession(session())
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          batch(() => {
            setState("openProjectMenuKey", undefined)
            setState("openSessionMenuId", rowKey())
          })
        }}
      >
        <span class="flex size-4 shrink-0 items-center justify-center">
          <Show
            when={running()}
            fallback={
              <Show
                when={attention()}
                fallback={
                  <span
                    data-slot="agents-dot"
                    data-tone={session().time.archived ? undefined : active() ? "accent" : undefined}
                    class="opacity-70"
                  />
                }
              >
                <span data-slot="agents-dot" data-tone="warning" class="onethy-pulse-dot" />
              </Show>
            }
          >
            <Spinner class="size-3.5 text-v2-text-text-accent" />
          </Show>
        </span>

        <div class="flex min-w-0 flex-1 flex-col">
          <Show
            when={isRenaming()}
            fallback={
              <span class="truncate text-[12.5px] leading-[1.35] font-[450] text-v2-text-text-base">
                {formatTitle(session())}
              </span>
            }
          >
            <div class="flex min-w-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
              <input
                ref={(el) => requestAnimationFrame(() => {
                  el.focus()
                  el.select()
                })}
                type="text"
                value={state.renameValue}
                class="min-w-0 flex-1 rounded border border-v2-border-border-focus bg-v2-background-bg-base px-1.5 py-0.5 text-[12px] text-v2-text-text-base outline-none"
                onInput={(e) => setState("renameValue", e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    void commitRename(session())
                  }

                  if (e.key === "Escape") {
                    e.preventDefault()
                    setState("renamingId", undefined)
                  }
                }}
              />
              <button
                type="button"
                class="flex size-5 shrink-0 items-center justify-center rounded text-v2-state-fg-success hover:bg-v2-overlay-simple-overlay-hover"
                aria-label={tr("Save", "Salvar")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void commitRename(session())}
              >
                <CheckMarkIcon size={12} />
              </button>
              <button
                type="button"
                class="flex size-5 shrink-0 items-center justify-center rounded text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover"
                aria-label={tr("Cancel", "Cancelar")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setState("renamingId", undefined)}
              >
                <CloseXIcon size={11} />
              </button>
            </div>
          </Show>

          <Show when={running() || attention()}>
            <span class="truncate text-[11px] leading-tight text-v2-text-text-faint">
              {running()
                ? tr("Working...", "Trabalhando...")
                : tr("Waiting approval", "Aguardando aprovação")}
            </span>
          </Show>
        </div>

        {/* Hover quick actions + Inline delete confirmation + Context Menu */}
        <Show
          when={!isArmedDelete()}
          fallback={
            <div
              class="flex shrink-0 items-center gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                class="rounded bg-v2-state-bg-danger px-1.5 py-0.5 text-[11px] font-medium text-v2-state-fg-danger hover:opacity-90"
                onClick={() => void deleteSession(session())}
              >
                {tr("Confirm", "Confirmar")}
              </button>
              <button
                type="button"
                class="flex size-5 items-center justify-center rounded text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                aria-label={tr("Cancel", "Cancelar")}
                onClick={() => setState("confirmDeleteId", undefined)}
              >
                <CloseXIcon size={11} />
              </button>
            </div>
          }
        >
          <Show when={!isRenaming()}>
            <div
              class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
              classList={{ "opacity-100": active() || isMenuOpen() }}
              onClick={(e) => e.stopPropagation()}
            >
              <Tooltip placement="top" value={tr("Duplicate session", "Duplicar sessão")}>
                <button
                  type="button"
                  class="flex size-5 items-center justify-center rounded text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                  aria-label={tr("Duplicate session", "Duplicar sessão")}
                  onClick={() => void forkSession(session())}
                >
                  <PlusSmallIcon size={12} />
                </button>
              </Tooltip>

              <Tooltip
                placement="top"
                value={session().time.archived ? tr("Restore session", "Restaurar sessão") : tr("Archive / Mark Done", "Arquivar / Concluir")}
              >
                <button
                  type="button"
                  class="flex size-5 items-center justify-center rounded text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                  aria-label={tr("Archive session", "Arquivar sessão")}
                  onClick={() => void toggleArchiveSession(session())}
                >
                  <CheckMarkIcon size={12} />
                </button>
              </Tooltip>

              <Menu
                gutter={4}
                modal={false}
                placement="bottom-end"
                open={isMenuOpen()}
                onOpenChange={(open) => {
                  batch(() => {
                    if (open) setState("openProjectMenuKey", undefined)
                    setState("openSessionMenuId", open ? rowKey() : undefined)
                  })
                }}
              >
                <Menu.Trigger
                  type="button"
                  class="flex size-5 items-center justify-center rounded text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                  aria-label={tr("Session actions", "Ações da sessão")}
                >
                  <MoreDotsIcon size={12} />
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Content
                    style={{ "min-width": "188px" }}
                    onCloseAutoFocus={(e) => {
                      if (state.renamingId) e.preventDefault()
                    }}
                  >
                    <Menu.Item onSelect={() => openSession(session())}>
                      <span>{tr("Open session", "Abrir sessão")}</span>
                    </Menu.Item>
                    <Menu.Item onSelect={() => beginRename(session(), rowKey())}>
                      <span>{tr("Rename...", "Renomear...")}</span>
                    </Menu.Item>
                    <Menu.Item onSelect={() => void forkSession(session())}>
                      <span>{tr("Duplicate / Fork", "Duplicar / Fork")}</span>
                    </Menu.Item>
                    <Menu.Item onSelect={() => void toggleArchiveSession(session())}>
                      <span>
                        {session().time.archived
                          ? tr("Unarchive session", "Desarquivar sessão")
                          : tr("Archive session", "Arquivar sessão")}
                      </span>
                    </Menu.Item>
                    <Menu.Separator />
                    <Menu.Item
                      onSelect={() => armDeleteSession(rowKey())}
                      class="text-v2-state-fg-danger"
                    >
                      <span>{tr("Delete session...", "Excluir sessão...")}</span>
                    </Menu.Item>
                  </Menu.Content>
                </Menu.Portal>
              </Menu>
            </div>
          </Show>
        </Show>
      </div>
    )
  }

  return (
    <Show when={agentsWindow.leftSidebarOpen()}>
      <aside
        data-slot="agents-sidebar"
        class="relative flex h-full min-h-0 shrink-0 flex-col select-none"
        style={{ width: `${agentsWindow.leftSidebarWidth()}px` }}
      >
        {/* Top Primary Actions: New Session + Automations */}
        <div class="flex shrink-0 flex-col gap-0.5 px-2 pt-2 pb-1.5">
          <button
            type="button"
            data-slot="agents-sidebar-action"
            data-active={activeRoute().type === "draft" || activeRoute().type === "home" ? "true" : "false"}
            onClick={() => void startNewSession()}
          >
            <span class="flex items-center gap-2">
              <PlusSmallIcon size={14} class="text-v2-icon-icon-base" />
              <span>{tr("New Session", "Nova Sessão")}</span>
            </span>
            <span class="flex items-center gap-0.5 text-[10px] text-v2-text-text-faint">
              <kbd class="rounded border border-v2-border-border-base bg-v2-background-bg-layer-01 px-1 py-0.5 font-mono leading-none">
                Ctrl
              </kbd>
              <span>+</span>
              <kbd class="rounded border border-v2-border-border-base bg-v2-background-bg-layer-01 px-1 py-0.5 font-mono leading-none">
                N
              </kbd>
            </span>
          </button>

          <button
            type="button"
            data-slot="agents-sidebar-action"
            data-active={location.pathname.startsWith("/automations") ? "true" : "false"}
            onClick={() => navigate("/automations")}
          >
            <span class="flex items-center gap-2">
              <AutomationsClockIcon size={14} class="text-v2-icon-icon-muted" />
              <span>{tr("Automations", "Automações")}</span>
            </span>
          </button>
          <button
            type="button"
            data-slot="agents-sidebar-action"
            data-active={activeRoute().type === "git" ? "true" : "false"}
            onClick={() => navigate("/git")}
          >
            <span class="flex items-center gap-2">
              <GitBranchIcon size={14} class="text-v2-icon-icon-muted" />
              <span>Git</span>
            </span>
          </button>
          <button
            type="button"
            data-slot="agents-sidebar-action"
            data-active="false"
            onClick={openProjectManager}
          >
            <span class="flex items-center gap-2">
              <ExplorerIcon size={14} class="text-v2-icon-icon-muted" />
              <span>{tr("Projects", "Projetos")}</span>
            </span>
          </button>
        </div>

        {/* Sessions Section Header */}
        <div class="flex shrink-0 items-center justify-between gap-1 px-3 pt-2 pb-1">
          <span class="text-[11.5px] font-semibold tracking-[0.01em] text-v2-text-text-muted">
            {tr("Sessions", "Sessões")}
          </span>

          <div class="flex items-center gap-0.5">
            <Show
              when={platform.platform === "desktop" && !isSshWindow()}
              fallback={
                <Tooltip
                  placement="top"
                  value={
                    isSshWindow()
                      ? tr("Add remote project folder", "Adicionar pasta de projeto remoto")
                      : tr("Add project folder", "Adicionar pasta de projeto")
                  }
                >
                  <button
                    type="button"
                    data-slot="agents-titlebar-btn"
                    class="h-6 min-w-6"
                    aria-label={tr("Add project folder", "Adicionar pasta de projeto")}
                    onClick={() => void openAddProject()}
                  >
                    <PlusSmallIcon size={13} />
                  </button>
                </Tooltip>
              }
            >
              <Menu gutter={4} modal={false} placement="bottom-start">
                <Tooltip placement="top" value={tr("Create new project or open SSH host", "Criar projeto ou abrir Host SSH")}>
                  <Menu.Trigger
                    type="button"
                    data-slot="agents-titlebar-btn"
                    class="h-6 min-w-6"
                    aria-label={tr("Add project folder", "Adicionar pasta de projeto")}
                  >
                    <PlusSmallIcon size={13} />
                  </Menu.Trigger>
                </Tooltip>
                <Menu.Portal>
                  <Menu.Content style={{ "min-width": "210px" }}>
                    <Menu.Item onSelect={() => void openAddProject()}>
                      <span>{tr("Open local folder…", "Abrir pasta local…")}</span>
                    </Menu.Item>
                    <Menu.Item onSelect={() => void command.trigger("ssh.add")}>
                      <span>{tr("Open SSH Host…", "Abrir Host SSH…")}</span>
                    </Menu.Item>
                    <Show when={sshPluginServers().length > 0}>
                      <Menu.Separator />
                      <Menu.Group>
                        <Menu.GroupLabel>{tr("SSH Hosts", "Hosts SSH")}</Menu.GroupLabel>
                        <For each={sshPluginServers()}>
                          {(sshServer) => (
                            <Menu.Item
                              onSelect={() => {
                                const serverId = sshServer.key.slice(4)
                                void platform.openSshWindow?.({
                                  serverId,
                                  hostLabel: sshServer.displayName || serverId,
                                })
                              }}
                            >
                              <span class="flex w-full items-center justify-between gap-2">
                                <span class="truncate">{sshServer.displayName || sshServer.key.slice(4)}</span>
                                <span class="text-[10.5px] font-mono text-v2-text-text-faint">SSH</span>
                              </span>
                            </Menu.Item>
                          )}
                        </For>
                      </Menu.Group>
                    </Show>
                  </Menu.Content>
                </Menu.Portal>
              </Menu>
            </Show>

            <Tooltip
              placement="top"
              value={
                agentsWindow.showArchived()
                  ? tr("Hide archived sessions", "Ocultar arquivadas")
                  : tr("Show archived sessions", "Mostrar arquivadas")
              }
            >
              <button
                type="button"
                data-slot="agents-titlebar-btn"
                class="h-6 min-w-6"
                data-active={agentsWindow.showArchived() ? "true" : "false"}
                aria-label={tr("Toggle archived", "Alternar arquivadas")}
                onClick={() => agentsWindow.toggleShowArchived()}
              >
                <ArchiveBoxIcon size={13} />
              </button>
            </Tooltip>

            <Menu gutter={4} modal={false} placement="bottom-end">
              <Tooltip placement="top" value={`${tr("Filter", "Filtrar")}: ${filterLabel(agentsWindow.sessionFilter())}`}>
                <Menu.Trigger
                  type="button"
                  data-slot="agents-titlebar-btn"
                  class="h-6 min-w-6"
                  data-active={agentsWindow.sessionFilter() !== "all" ? "true" : "false"}
                  aria-label={tr("Filter sessions", "Filtrar sessões")}
                >
                  <FilterFunnelIcon size={13} />
                </Menu.Trigger>
              </Tooltip>
              <Menu.Portal>
                <Menu.Content style={{ "min-width": "176px" }}>
                  <Menu.RadioGroup
                    value={agentsWindow.sessionFilter()}
                    onChange={(value) => {
                      if (
                        value === "all" ||
                        value === "running" ||
                        value === "attention" ||
                        value === "done" ||
                        value === "archived"
                      ) {
                        agentsWindow.setSessionFilter(value)
                      }
                    }}
                  >
                    <Menu.RadioItem value="all" closeOnSelect>
                      {tr("All sessions", "Todas as sessões")}
                    </Menu.RadioItem>
                    <Menu.RadioItem value="running" closeOnSelect>
                      {tr("Working / Running", "Em execução")}
                    </Menu.RadioItem>
                    <Menu.RadioItem value="attention" closeOnSelect>
                      {tr("Needs attention", "Requer atenção")}
                    </Menu.RadioItem>
                    <Menu.RadioItem value="done" closeOnSelect>
                      {tr("Completed", "Concluídas")}
                    </Menu.RadioItem>
                    <Menu.RadioItem value="archived" closeOnSelect>
                      {tr("Archived", "Arquivadas")}
                    </Menu.RadioItem>
                  </Menu.RadioGroup>
                </Menu.Content>
              </Menu.Portal>
            </Menu>

            <Tooltip placement="top" value={tr("Search sessions", "Pesquisar sessões")}>
              <button
                type="button"
                data-slot="agents-titlebar-btn"
                class="h-6 min-w-6"
                data-active={agentsWindow.sessionSearchOpen() ? "true" : "false"}
                aria-label={tr("Search sessions", "Pesquisar sessões")}
                onClick={() => agentsWindow.toggleSessionSearch()}
              >
                <SearchCodeIcon size={13} />
              </button>
            </Tooltip>

            <Menu gutter={4} modal={false} placement="bottom-end">
              <Menu.Trigger
                type="button"
                data-slot="agents-titlebar-btn"
                class="h-6 min-w-6"
                aria-label={tr("More session options", "Mais opções de sessões")}
              >
                <MoreDotsIcon size={13} />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content style={{ "min-width": "190px" }}>
                  <Menu.Item onSelect={() => void loadSessions({ includeArchived: true })}>
                    <span>{tr("Refresh sessions", "Atualizar sessões")}</span>
                  </Menu.Item>
                  <Menu.Item onSelect={() => void startNewSession()}>
                    <span>{tr("New session", "Nova sessão")}</span>
                  </Menu.Item>
                  <Menu.Item onSelect={() => void openAddProject()}>
                    <span>{tr("Add project folder...", "Adicionar pasta de projeto...")}</span>
                  </Menu.Item>
                  <Menu.Item onSelect={openProjectManager}>
                    <span>{tr("Manage projects...", "Gerenciar projetos...")}</span>
                  </Menu.Item>
                  <Menu.Separator />
                  <Menu.Item onSelect={() => agentsWindow.setGroupCollapsed("done", false)}>
                    <span>{tr("Expand Done group", "Expandir Concluídas")}</span>
                  </Menu.Item>
                  <Menu.Item onSelect={() => agentsWindow.setGroupCollapsed("done", true)}>
                    <span>{tr("Collapse Done group", "Recolher Concluídas")}</span>
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu>
          </div>
        </div>

        {/* Inline Add Project input (web fallback) */}
        <Show when={state.showAddProjectInput}>
          <form
            class="flex shrink-0 items-center gap-1 px-2 pb-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              void addProjectDirectory(state.newProjectPath)
            }}
          >
            <input
              type="text"
              autofocus
              value={state.newProjectPath}
              placeholder={tr("Project directory path...", "Caminho da pasta do projeto...")}
              class="min-w-0 flex-1 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1 font-mono text-[11.5px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
              onInput={(e) => setState("newProjectPath", e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setState("showAddProjectInput", false)
              }}
            />
            <button
              type="submit"
              disabled={state.addingProject}
              class="rounded-md bg-v2-background-bg-layer-02 px-2 py-1 text-[11px] font-medium text-v2-text-text-base hover:bg-v2-background-bg-layer-03"
            >
              {tr("Add", "Add")}
            </button>
          </form>
        </Show>

        {/* Search Input when open */}
        <Show when={agentsWindow.sessionSearchOpen()}>
          <div class="shrink-0 px-2 pb-1.5">
            <input
              type="search"
              value={agentsWindow.sessionSearchQuery()}
              placeholder={tr("Filter sessions or projects...", "Filtrar sessões ou projetos...")}
              class="w-full rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2.5 py-1 text-[12px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
              onInput={(e) => agentsWindow.setSessionSearchQuery(e.currentTarget.value)}
            />
          </div>
        </Show>

        {/* Inbox Mode Banner */}
        <Show when={isInboxMode()}>
          <div class="mx-2 mb-1.5 flex shrink-0 items-center justify-between gap-2 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1 text-[11px]">
            <span class="truncate font-medium text-v2-text-text-muted">
              {state.inboxShowAll
                ? tr("Inbox · Showing all", "Caixa de Entrada · Todas")
                : tr("Inbox · Unread & active", "Caixa de Entrada · Prioritárias")}
            </span>
            <button
              type="button"
              class="shrink-0 font-medium text-v2-text-text-accent hover:underline"
              onClick={() => setState("inboxShowAll", !state.inboxShowAll)}
            >
              {state.inboxShowAll ? tr("Priority", "Prioritárias") : tr("Show all", "Ver todas")}
            </button>
          </div>
        </Show>

        {/* Scrollable Sessions Tree */}
        <div data-scrollable class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2">
          <Show when={state.loading && state.sessions.length === 0}>
            <div class="flex items-center gap-2 px-2 py-3 text-[12px] text-v2-text-text-faint">
              <Loader class="size-3.5" />
              <span>{tr("Loading sessions...", "Carregando sessões...")}</span>
            </div>
          </Show>

          <Show when={state.loadError}>
            {(err) => (
              <div class="mx-1 rounded-md border border-v2-state-border-danger bg-v2-state-bg-danger px-2.5 py-2 text-[11.5px] text-v2-state-fg-danger">
                <div>{err()}</div>
                <button
                  type="button"
                  class="mt-1 underline"
                  onClick={() => void loadSessions({ includeArchived: true })}
                >
                  {tr("Retry", "Tentar novamente")}
                </button>
              </div>
            )}
          </Show>

          {/* Chats Group */}
          <div class="flex flex-col">
            <div
              data-slot="agents-sidebar-row"
              class="group cursor-pointer text-[12px] font-medium text-v2-text-text-muted"
              onClick={() => agentsWindow.toggleGroupCollapsed("chats")}
            >
              <ChevronIcon
                size={12}
                direction={agentsWindow.isGroupCollapsed("chats") ? "right" : "down"}
                class="shrink-0 text-v2-icon-icon-faint"
              />
              <SessionsIcon size={13} class="shrink-0 text-v2-icon-icon-muted" />
              <span class="min-w-0 flex-1 truncate">{tr("Chats", "Chats")}</span>
              <Show when={groupedSessions().quickChats.length > 0}>
                <span class="text-[10.5px] text-v2-text-text-faint">{groupedSessions().quickChats.length}</span>
              </Show>
              <button
                type="button"
                class="flex size-5 items-center justify-center rounded opacity-0 group-hover:opacity-100 hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                title={tr("New chat", "Novo chat")}
                onClick={(e) => {
                  e.stopPropagation()
                  void startNewSession()
                }}
              >
                <PlusSmallIcon size={12} />
              </button>
            </div>

            <Show when={!agentsWindow.isGroupCollapsed("chats")}>
              <div class="flex flex-col gap-0.5 ps-3">
                <Show
                  when={groupedSessions().quickChats.length > 0}
                  fallback={
                    <div class="px-2 py-1.5 text-[11px] text-v2-text-text-faint">
                      {tr("No active chats", "Nenhum chat ativo")}
                    </div>
                  }
                >
                  <Key each={groupedSessions().quickChats} by={(item) => item.id}>
                    {(session) => renderSessionRow(session, "chats")}
                  </Key>
                </Show>
              </div>
            </Show>
          </div>

          {/* Project Groups */}
          <Key each={groupedSessions().projects} by={(item) => item.key}>
            {(group) => {
              const key = () => `project:${group().key}`
              const collapsed = () => agentsWindow.isGroupCollapsed(key())
              const isRenamingProject = () => state.renamingProjectDir === group().directory
              const isArmedDeleteProject = () => state.confirmDeleteProjectDir === group().directory
              const isProjectMenuOpen = () => state.openProjectMenuKey === group().key

              return (
                <div class="flex flex-col">
                  <div
                    data-slot="agents-sidebar-row"
                    class="group cursor-pointer text-[12px] font-medium text-v2-text-text-muted"
                    onClick={() => {
                      if (isRenamingProject() || isArmedDeleteProject()) return
                      agentsWindow.toggleGroupCollapsed(key())
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      batch(() => {
                        setState("openSessionMenuId", undefined)
                        setState("openProjectMenuKey", group().key)
                      })
                    }}
                    title={group().directory}
                  >
                    <ChevronIcon
                      size={12}
                      direction={collapsed() ? "right" : "down"}
                      class="shrink-0 text-v2-icon-icon-faint"
                    />
                    <ExplorerIcon size={13} class="shrink-0 text-v2-icon-icon-muted" />

                    <Show
                      when={isRenamingProject()}
                      fallback={<span class="min-w-0 flex-1 truncate">{group().name}</span>}
                    >
                      <div class="flex min-w-0 flex-1 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        <input
                          ref={(el) => requestAnimationFrame(() => {
                            el.focus()
                            el.select()
                          })}
                          type="text"
                          value={state.renameProjectValue}
                          class="min-w-0 flex-1 rounded border border-v2-border-border-focus bg-v2-background-bg-base px-1.5 py-0.5 text-[12px] font-normal text-v2-text-text-base outline-none"
                          onInput={(e) => setState("renameProjectValue", e.currentTarget.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault()
                              void commitProjectRename(group())
                            }

                            if (e.key === "Escape") {
                              e.preventDefault()
                              setState("renamingProjectDir", undefined)
                            }
                          }}
                        />
                        <button
                          type="button"
                          class="flex size-5 shrink-0 items-center justify-center rounded text-v2-state-fg-success hover:bg-v2-overlay-simple-overlay-hover"
                          aria-label={tr("Save", "Salvar")}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => void commitProjectRename(group())}
                        >
                          <CheckMarkIcon size={12} />
                        </button>
                        <button
                          type="button"
                          class="flex size-5 shrink-0 items-center justify-center rounded text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover"
                          aria-label={tr("Cancel", "Cancelar")}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => setState("renamingProjectDir", undefined)}
                        >
                          <CloseXIcon size={11} />
                        </button>
                      </div>
                    </Show>

                    <Show
                      when={!isArmedDeleteProject()}
                      fallback={
                        <div class="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            class="rounded bg-v2-state-bg-danger px-1.5 py-0.5 text-[11px] font-medium text-v2-state-fg-danger hover:opacity-90"
                            onClick={() => void deleteProjectAndSessions(group())}
                          >
                            {tr("Confirm", "Confirmar")}
                          </button>
                          <button
                            type="button"
                            class="flex size-5 items-center justify-center rounded text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                            aria-label={tr("Cancel", "Cancelar")}
                            onClick={() => setState("confirmDeleteProjectDir", undefined)}
                          >
                            <CloseXIcon size={11} />
                          </button>
                        </div>
                      }
                    >
                      <Show when={!isRenamingProject()}>
                        <span class="shrink-0 text-[10.5px] text-v2-text-text-faint">
                          {group().items.length}
                        </span>

                        <div
                          class="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
                          classList={{ "opacity-100": isProjectMenuOpen() }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Tooltip
                            placement="top"
                            value={tr("New session in {{name}}", "Nova sessão em {{name}}", { name: group().name })}
                          >
                            <button
                              type="button"
                              class="flex size-5 items-center justify-center rounded text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                              aria-label={tr("New session in project", "Nova sessão no projeto")}
                              onClick={() => void startNewSession(group().directory)}
                            >
                              <PlusSmallIcon size={12} />
                            </button>
                          </Tooltip>

                          <Menu
                            gutter={4}
                            modal={false}
                            placement="bottom-end"
                            open={isProjectMenuOpen()}
                            onOpenChange={(open) => {
                              batch(() => {
                                if (open) setState("openSessionMenuId", undefined)
                                setState("openProjectMenuKey", open ? group().key : undefined)
                              })
                            }}
                          >
                            <Menu.Trigger
                              type="button"
                              class="flex size-5 items-center justify-center rounded text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                              aria-label={tr("Project actions", "Ações do projeto")}
                            >
                              <MoreDotsIcon size={12} />
                            </Menu.Trigger>
                            <Menu.Portal>
                              <Menu.Content
                                style={{ "min-width": "218px" }}
                                onCloseAutoFocus={(e) => {
                                  if (state.renamingProjectDir) e.preventDefault()
                                }}
                              >
                                <Menu.Item onSelect={() => void startNewSession(group().directory)}>
                                  <span>{tr("New session", "Criar nova sessão")}</span>
                                </Menu.Item>
                                <Menu.Item onSelect={() => beginProjectRename(group())}>
                                  <span>{tr("Rename project...", "Renomear projeto...")}</span>
                                </Menu.Item>
                                <Menu.Item onSelect={() => openProjectSettings(group())}>
                                  <span>{tr("Project settings...", "Configurações do projeto...")}</span>
                                </Menu.Item>
                                <Menu.Separator />
                                <Menu.Item onSelect={() => void openProjectInAux(group(), "files")}>
                                  <span>{tr("Open files panel", "Abrir arquivos")}</span>
                                </Menu.Item>
                                <Menu.Item onSelect={() => openProjectGit(group())}>
                                  <span>{tr("View Git changes", "Ver alterações Git")}</span>
                                </Menu.Item>
                                <Menu.Item onSelect={() => void openProjectInAux(group(), "terminal")}>
                                  <span>{tr("Open terminal", "Abrir terminal")}</span>
                                </Menu.Item>
                                <Show
                                  when={
                                    platform.platform === "desktop" &&
                                    isLocalServer() &&
                                    Boolean(platform.revealPath || platform.openPath)
                                  }
                                >
                                  <Menu.Item onSelect={() => void revealProjectFolder(group())}>
                                    <span>{tr("Reveal in File Manager", "Mostrar no Explorador")}</span>
                                  </Menu.Item>
                                </Show>
                                <Menu.Item onSelect={() => void copyProjectPath(group())}>
                                  <span>{tr("Copy folder path", "Copiar caminho da pasta")}</span>
                                </Menu.Item>
                                <Menu.Separator />
                                <Show when={group().items.length > 0}>
                                  <Menu.Item onSelect={() => void archiveProjectSessions(group())}>
                                    <span>
                                      {tr("Archive all sessions ({{count}})", "Arquivar sessões ({{count}})", {
                                        count: group().items.length,
                                      })}
                                    </span>
                                  </Menu.Item>
                                </Show>
                                <Menu.Item onSelect={() => hideProjectFromSidebar(group())}>
                                  <span>{tr("Remove from sidebar", "Remover da sidebar")}</span>
                                </Menu.Item>
                                <Menu.Item
                                  onSelect={() => armDeleteProject(group())}
                                  class="text-v2-state-fg-danger"
                                >
                                  <span>{tr("Delete project & sessions...", "Excluir projeto e sessões...")}</span>
                                </Menu.Item>
                              </Menu.Content>
                            </Menu.Portal>
                          </Menu>
                        </div>
                      </Show>
                    </Show>
                  </div>

                  <Show when={!collapsed()}>
                    <div class="flex flex-col gap-0.5 ps-3">
                      <Show
                        when={group().items.length > 0}
                        fallback={
                          <button
                            type="button"
                            class="flex items-center gap-1.5 rounded-md px-2 py-1 text-start text-[11.5px] text-v2-text-text-faint hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                            onClick={() => void startNewSession(group().directory)}
                          >
                            <PlusSmallIcon size={11} />
                            <span>{tr("New session", "Criar sessão")}</span>
                          </button>
                        }
                      >
                        <Key each={group().items} by={(item) => item.id}>
                          {(session) => renderSessionRow(session, key())}
                        </Key>
                      </Show>
                    </div>
                  </Show>
                </div>
              )
            }}
          </Key>

          {/* Done / Archived Group */}
          <div class="mt-0.5 flex flex-col">
            <div
              data-slot="agents-sidebar-row"
              class="cursor-pointer text-[12px] font-medium text-v2-text-text-muted"
              onClick={() => agentsWindow.toggleGroupCollapsed("done")}
            >
              <ChevronIcon
                size={12}
                direction={agentsWindow.isGroupCollapsed("done") ? "right" : "down"}
                class="shrink-0 text-v2-icon-icon-faint"
              />
              <ArchiveBoxIcon size={13} class="shrink-0 text-v2-icon-icon-muted" />
              <span class="min-w-0 flex-1 truncate">{tr("Done", "Concluídas")}</span>
              <Show when={groupedSessions().done.length > 0}>
                <span class="text-[10.5px] text-v2-text-text-faint">{groupedSessions().done.length}</span>
              </Show>
            </div>

            <Show when={!agentsWindow.isGroupCollapsed("done")}>
              <div class="flex flex-col gap-0.5 ps-3">
                <Show
                  when={groupedSessions().done.length > 0}
                  fallback={
                    <div class="px-2 py-1.5 text-[11px] text-v2-text-text-faint">
                      {tr("No completed sessions", "Nenhuma sessão concluída")}
                    </div>
                  }
                >
                  <Key each={groupedSessions().done} by={(item) => item.id}>
                    {(session) => renderSessionRow(session, "done")}
                  </Key>
                </Show>
              </div>
            </Show>
          </div>

          <Show when={!state.loading && filteredSessions().length === 0 && !state.loadError}>
            <div class="px-3 py-4 text-center text-[11.5px] text-v2-text-text-faint">
              {agentsWindow.sessionSearchQuery()
                ? tr("No sessions match your search", "Nenhuma sessão encontrada")
                : tr("Start a new session above", "Inicie uma nova sessão acima")}
            </div>
          </Show>
        </div>

        {/* Bottom Customizations Section (All 10 items + Less/More toggle) */}
        <div data-slot="agents-sidebar-customizations" class="flex shrink-0 flex-col px-2 pt-2 pb-1.5">
          <div class="flex items-center justify-between px-1.5 pb-1">
            <span class="text-[11px] font-semibold tracking-[0.01em] text-v2-text-text-muted">
              {tr("Customizations", "Customizações")}
            </span>
            <Show when={!agentsWindow.customizationsExpanded()}>
              <span class="text-[10.5px] text-v2-text-text-faint">10</span>
            </Show>
          </div>

          <Show when={agentsWindow.customizationsExpanded()}>
            <nav aria-label={tr("Customizations", "Customizações")} class="flex flex-col gap-0.5">
              <For each={CUSTOMIZATION_ITEMS}>
                {(item) => {
                  const IconComp = item.icon
                  const isActive = () => location.pathname === `/customizations/${item.id}`
                  const count = () => customizationCounts()[item.id]

                  return (
                    <button
                      type="button"
                      data-slot="agents-sidebar-row"
                      data-active={isActive() ? "true" : "false"}
                      class="h-[27px] min-h-0 py-0 text-start"
                      onClick={() => navigate(`/customizations/${item.id}`)}
                    >
                      <IconComp size={14} class="shrink-0 text-v2-icon-icon-muted" />
                      <span class="min-w-0 flex-1 truncate text-[12px]">{tr(item.labelEn, item.labelPt)}</span>
                      <Show when={count() !== undefined}>
                        <span class="shrink-0 font-mono text-[11px] text-v2-text-text-faint">{count()}</span>
                      </Show>
                    </button>
                  )
                }}
              </For>
            </nav>
          </Show>

          <button
            type="button"
            data-slot="agents-sidebar-row"
            class="mt-0.5 h-[26px] min-h-0 py-0 text-[11.5px] text-v2-text-text-faint hover:text-v2-text-text-base"
            onClick={() => agentsWindow.toggleCustomizationsExpanded()}
          >
            <ChevronIcon size={12} direction={agentsWindow.customizationsExpanded() ? "up" : "down"} />
            <span>
              {agentsWindow.customizationsExpanded() ? tr("Less", "Menos") : tr("More", "Mais")}
            </span>
          </button>
        </div>

        {/* Bottom-left Remote / SSH Host Indicator */}
        <Show when={platform.platform === "desktop"}>
          <div class="shrink-0 border-t border-v2-border-border-muted px-2 py-1.5">
            <Show
              when={currentSshStatus()}
              fallback={
                <Menu gutter={4} modal={false} placement="top-start">
                  <Menu.Trigger
                    type="button"
                    data-slot="agents-sidebar-row"
                    class="h-[28px] w-full min-h-0 py-0 text-[12px] text-v2-text-text-muted hover:text-v2-text-text-base"
                  >
                    <span class="size-2 shrink-0 rounded-full bg-v2-text-text-faint" />
                    <span class="min-w-0 flex-1 truncate text-start">{tr("SSH Host…", "Host SSH…")}</span>
                    <Show when={sshPluginServers().length > 0}>
                      <span class="shrink-0 font-mono text-[10.5px] text-v2-text-text-faint">
                        {sshPluginServers().length}
                      </span>
                    </Show>
                  </Menu.Trigger>
                  <Menu.Portal>
                    <Menu.Content style={{ "min-width": "210px" }}>
                      <Menu.Item onSelect={() => void command.trigger("ssh.add")}>
                        <span>{tr("Open SSH Host…", "Abrir Host SSH…")}</span>
                      </Menu.Item>
                      <Show when={sshPluginServers().length > 0}>
                        <Menu.Separator />
                        <For each={sshPluginServers()}>
                          {(sshServer) => (
                            <Menu.Item
                              onSelect={() => {
                                const serverId = sshServer.key.slice(4)
                                void platform.openSshWindow?.({
                                  serverId,
                                  hostLabel: sshServer.displayName || serverId,
                                })
                              }}
                            >
                              <span class="truncate">SSH: {sshServer.displayName || sshServer.key.slice(4)}</span>
                            </Menu.Item>
                          )}
                        </For>
                      </Show>
                    </Menu.Content>
                  </Menu.Portal>
                </Menu>
              }
            >
              {(sshStatus) => (
                <Menu gutter={4} modal={false} placement="top-start">
                  <Menu.Trigger
                    type="button"
                    data-slot="agents-sidebar-row"
                    data-active="true"
                    class="h-[28px] w-full min-h-0 py-0 text-[12px] font-medium text-v2-text-text-base"
                  >
                    <span
                      class="size-2 shrink-0 rounded-full"
                      classList={{
                        "bg-emerald-500": sshStatus().connected,
                        "bg-amber-400 animate-pulse": !sshStatus().connected && sshStatus().connecting,
                        "bg-red-500": !sshStatus().connected && !sshStatus().connecting,
                      }}
                    />
                    <span class="min-w-0 flex-1 truncate text-start">SSH: {sshStatus().label}</span>
                    <ChevronIcon size={11} direction="down" />
                  </Menu.Trigger>
                  <Menu.Portal>
                    <Menu.Content style={{ "min-width": "220px" }}>
                      <Menu.Item onSelect={() => void platform.switchToLocalWindow?.()}>
                        <span>{tr("Switch to This Computer", "Voltar para Este Computador")}</span>
                      </Menu.Item>
                      <Menu.Item onSelect={() => void command.trigger("ssh.add")}>
                        <span>{tr("Open SSH Host…", "Abrir outro Host SSH…")}</span>
                      </Menu.Item>
                      <Menu.Item
                        onSelect={() => {
                          window.dispatchEvent(
                            new CustomEvent("onethy:ssh-reconnect-server", {
                              detail: { serverId: sshStatus().serverId },
                            }),
                          )
                          global.servers.retry()
                        }}
                      >
                        <span>{tr("Reconnect", "Reconectar")}</span>
                      </Menu.Item>
                      <Menu.Separator />
                      <Menu.Item
                        class="text-v2-state-fg-danger"
                        onSelect={() => {
                          window.dispatchEvent(
                            new CustomEvent("onethy:ssh-stop-server", {
                              detail: { serverId: sshStatus().serverId },
                            }),
                          )
                        }}
                      >
                        <span>{tr("Stop SSH Server…", "Parar Servidor SSH…")}</span>
                      </Menu.Item>
                    </Menu.Content>
                  </Menu.Portal>
                </Menu>
              )}
            </Show>
          </div>
        </Show>

        <ResizeHandle
          class="-end-1"
          direction="horizontal"
          size={agentsWindow.leftSidebarWidth()}
          min={220}
          max={420}
          onResize={(width) => agentsWindow.setLeftSidebarWidth(width)}
        />
      </aside>
    </Show>
  )
}
