import { createEffect, createMemo, For, Show, untrack } from "solid-js"
import { createStore, unwrap } from "solid-js/store"
import { useLocation, useNavigate } from "@solidjs/router"
import { getFilename } from "@opencode/util/path"
import { useDialog } from "@opencode/ui/context/dialog"
import { Menu } from "@opencode/ui/menu"
import { Tooltip } from "@opencode/ui/tooltip"
import { useTheme } from "@opencode/ui/theme/context"
import { usePlatform } from "@/runtime/platform/platform"
import { useCommand } from "@/shell/commands/command"
import { useLanguage } from "@/runtime/i18n/language"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { useGlobal } from "@/runtime/server/runtime"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useLayout } from "@/shell/state/layout"
import { useTabs } from "@/shell/tabs/tabs"
import { useSettingsDialog } from "@/settings/command"
import { applyPath, backPath, forwardPath, type HistoryLocation } from "@/shell/titlebar/history"
import { WindowsAppMenu } from "@/shell/titlebar/windows-menu"
import { showToast } from "@/shell/notifications/toast"
import { isNeutralDirectory } from "@/workspaces/neutral"
import { pathKey } from "@/workspaces/path-key"
import { useDirectoryPicker } from "@/workspaces/selection/picker"
import { useWorkbench } from "@/workbench/state"
import {
  ExplorerIcon,
  MemoryDbIcon,
  MoonModeIcon,
  OnethyLogoMark,
  PanelBottomIcon,
  PlayRunIcon,
  SettingsGearIcon,
  SidebarLeftIcon,
  SunModeIcon,
} from "@/workbench/icons"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronIcon,
  ExternalOpenIcon,
  PanelRightIcon,
  UserProfileIcon,
} from "./icons"
import { useAgentsWindow } from "./state"

const WINDOWS_CONTROLS_BASE_WIDTH = 138
const MAC_TRAFFIC_LIGHTS_WIDTH = 74
const MIN_TITLEBAR_ZOOM = 0.25

export function AgentsTitleBar() {
  const platform = usePlatform()
  const command = useCommand()
  const language = useLanguage()
  const theme = useTheme()
  const dialog = useDialog()
  const navigate = useNavigate()
  const location = useLocation()
  const global = useGlobal()
  const servers = useServers()
  const layout = useLayout()
  const tabs = useTabs()
  const workbench = useWorkbench()
  const agentsWindow = useAgentsWindow()
  const openSettings = useSettingsDialog()
  const pickDirectory = useDirectoryPicker()
  const { tr } = useOnethyI18n()

  const mac = createMemo(() => platform.platform === "desktop" && platform.os === "macos")
  const windows = createMemo(() => platform.platform === "desktop" && platform.os === "windows")
  const zoom = () => platform.webviewZoom?.() ?? 1
  const titlebarZoom = () => (windows() ? Math.max(zoom(), MIN_TITLEBAR_ZOOM) : zoom())
  const windowsControlsWidth = () => `${WINDOWS_CONTROLS_BASE_WIDTH / Math.max(titlebarZoom(), 1)}px`

  const [history, setHistory] = createStore<{
    stack: HistoryLocation[]
    index: number
    action: "back" | "forward" | undefined
  }>({
    stack: [],
    index: 0,
    action: undefined,
  })

  const [runState, setRunState] = createStore<{ running: boolean }>({ running: false })

  const currentPath = () => `${location.pathname}${location.search}${location.hash}`

  createEffect(() => {
    const current = { url: currentPath(), state: location.state }

    untrack(() => {
      const next = applyPath(history, current)

      if (next === history) return
      setHistory(next)
    })
  })

  const canGoBack = () => history.index > 0
  const canGoForward = () => history.index < history.stack.length - 1

  const goBack = () => {
    const next = backPath(history)

    if (!next) return
    setHistory(next.state)
    navigate(next.to.url, { state: unwrap(next.to.state) })
  }

  const goForward = () => {
    const next = forwardPath(history)

    if (!next) return
    setHistory(next.state)
    navigate(next.to.url, { state: unwrap(next.to.state) })
  }

  command.register("agents-titlebar", () => [
    {
      id: "common.goBack",
      keybind: "mod+[",
      title: language.t("common.goBack"),
      category: language.t("command.category.view"),
      onSelect: goBack,
    },
    {
      id: "common.goForward",
      keybind: "mod+]",
      title: language.t("common.goForward"),
      category: language.t("command.category.view"),
      onSelect: goForward,
    },
    {
      id: "tab.new",
      keybind: "mod+t,mod+n",
      title: tr("New Session", "Nova Sessão"),
      category: tr("Session", "Sessão"),
      onSelect: () => {
        const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]
        const dir = workbench.activeServerCtx()?.data.location.default().directory

        if (!conn || !dir) {
          navigate("/")

          return
        }

        void tabs.newDraft({ server: ServerConnection.key(conn), directory: dir }, "")
      },
    },
  ])

  const workspaceDir = createMemo(() => workbench.activeDirectory())
  const workspaceName = createMemo(() => {
    const dir = workspaceDir()

    if (!dir) return "OnethyCode"

    return getFilename(dir) || dir
  })

  const projects = createMemo(() => {
    const ctx = workbench.activeServerCtx()

    return (ctx?.projects.list() ?? []).filter(
      (project) => project.id !== "global" && !isNeutralDirectory(ctx, project.worktree),
    )
  })

  const connectionStatus = createMemo(() => {
    const conn = workbench.activeServer()

    if (!conn) return { tone: "danger" as const, label: tr("Disconnected", "Desconectado") }

    const health = global.servers.health[ServerConnection.key(conn)]

    if (health?.healthy) return { tone: "success" as const, label: tr("Connected", "Conectado") }
    if (health?.unauthorized) return { tone: "warning" as const, label: tr("Auth required", "Autenticação necessária") }

    return { tone: "warning" as const, label: tr("Connecting...", "Conectando...") }
  })

  const mcpSummary = createMemo(() => {
    const ctx = workbench.activeServerCtx()
    const loc = workbench.activeLocation() ?? ctx?.data.location.default()

    if (!ctx || !loc) return { total: 0, connected: 0, failed: 0 }
    const list = ctx.data.location.mcp.server.list(loc) ?? []

    return {
      total: list.length,
      connected: list.filter((item) => item.status.status === "connected").length,
      failed: list.filter((item) => item.status.status === "failed").length,
    }
  })

  const openSystemStatus = async () => {
    const { DialogSystemStatus } = await import("@/workbench/dialogs/status-dialog")
    void dialog.show(() => <DialogSystemStatus onClose={() => dialog.close()} />)
  }

  const openMemoryBank = () => {
    void command.trigger("memory.bank", "palette")
  }

  const openCommandPalette = () => {
    void command.trigger("command.palette", "palette")
  }

  const selectProject = (worktree: string) => {
    const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]

    if (!conn) return
    const key = ServerConnection.key(conn)
    agentsWindow.unhideProject(pathKey(worktree))
    workbench.activeServerCtx()?.projects.touch(worktree)
    layout.home.setSelection({ server: key, directory: worktree })
    void tabs.newDraft({ server: key, directory: worktree }, "")
  }

  const detachProject = () => {
    const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]

    if (!conn) {
      navigate("/")

      return
    }

    const key = ServerConnection.key(conn)
    layout.home.setSelection({ server: key, directory: undefined })
    const dir = workbench.activeServerCtx()?.data.location.default().directory

    if (!dir) {
      navigate("/")

      return
    }

    void tabs.newDraft({ server: key, directory: dir }, "")
  }

  const openFolderPicker = async () => {
    const conn = workbench.activeServer() ?? servers.visible[0] ?? servers.list[0]

    if (!conn) {
      openCommandPalette()

      return
    }

    pickDirectory({
      server: conn,
      title: tr("Open Project Folder", "Abrir Pasta do Projeto"),
      onSelect: (picked) => {
        const dir = Array.isArray(picked) ? picked[0] : picked

        if (dir) selectProject(dir)
      },
    })
  }

  const revealWorkspace = async () => {
    const dir = workspaceDir()

    if (!dir) return

    if (platform.revealPath) {
      await platform.revealPath(dir)

      return
    }

    if (platform.openPath) {
      await platform.openPath(dir)

      return
    }

    showToast({ variant: "default", title: dir })
  }

  const runWorkspaceCommand = async (label: string, cmd: string) => {
    if (runState.running) return
    setRunState("running", true)
    workbench.openBottom("output")
    const result = await workbench.runShellCommand(cmd)
    setRunState("running", false)

    if (result.error || (result.exit !== undefined && result.exit !== 0)) {
      showToast({
        variant: "error",
        title: tr("Command failed: {{label}}", "Falha ao executar: {{label}}", { label }),
        description: result.error || `exit ${result.exit}`,
      })

      return
    }

    showToast({
      variant: "success",
      title: tr("Completed: {{label}}", "Concluído: {{label}}", { label }),
    })
  }

  const toggleTheme = () => {
    const next = theme.mode() === "dark" ? "light" : "dark"
    theme.setColorScheme(next)
    showToast({
      variant: "default",
      title:
        next === "dark"
          ? tr("Obsidian Dark enabled", "Tema Escuro (Obsidian) ativado")
          : tr("Porcelain Light enabled", "Tema Claro (Porcelain) ativado"),
    })
  }

  return (
    <header
      data-slot="agents-titlebar"
      data-tauri-drag-region
      class="relative z-30 flex shrink-0 items-center justify-between gap-2 px-2 select-none"
      style={{
        height: windows() ? "env(titlebar-area-height, 38px)" : "38px",
      }}
    >
      {/* Left: macOS clearance + Windows menu + Sidebar toggle */}
      <div class="flex min-w-0 items-center gap-1 [app-region:no-drag]">
        <Show when={mac() && !platform.windowFullscreen?.()}>
          <div class="shrink-0" style={{ width: `${MAC_TRAFFIC_LIGHTS_WIDTH}px` }} />
        </Show>

        <Show when={windows()}>
          <WindowsAppMenu command={command} platform={platform} />
        </Show>

        <Tooltip placement="bottom" value={tr("Toggle Sidebar (Ctrl+B)", "Alternar Sidebar (Ctrl+B)")}>
          <button
            type="button"
            data-slot="agents-titlebar-btn"
            data-active={agentsWindow.leftSidebarOpen() ? "true" : "false"}
            aria-label={tr("Toggle Sidebar", "Alternar Sidebar")}
            aria-pressed={agentsWindow.leftSidebarOpen()}
            onClick={() => agentsWindow.toggleLeftSidebar()}
          >
            <SidebarLeftIcon size={15} />
          </button>
        </Tooltip>

        <Tooltip placement="bottom" value="OnethyCode">
          <button
            type="button"
            data-slot="agents-titlebar-btn"
            class="gap-1.5 px-1.5 text-[12px] font-medium text-v2-text-text-base"
            onClick={() => navigate("/")}
          >
            <OnethyLogoMark size={14} class="text-v2-icon-icon-accent" />
            <span class="hidden sm:inline">OnethyCode</span>
          </button>
        </Tooltip>
      </div>

      {/* Center: Navigation arrows + Workspace / Command Bar + Run Menu + Open External */}
      <div class="flex min-w-0 flex-1 items-center justify-center gap-1.5 [app-region:no-drag]">
        <div class="flex items-center gap-0.5">
          <Tooltip placement="bottom" value={tr("Go Back (Ctrl+[)", "Voltar (Ctrl+[)")}>
            <button
              type="button"
              data-slot="agents-titlebar-btn"
              disabled={!canGoBack()}
              aria-label={tr("Go Back", "Voltar")}
              onClick={goBack}
            >
              <ArrowLeftIcon size={14} />
            </button>
          </Tooltip>
          <Tooltip placement="bottom" value={tr("Go Forward (Ctrl+])", "Avançar (Ctrl+])")}>
            <button
              type="button"
              data-slot="agents-titlebar-btn"
              disabled={!canGoForward()}
              aria-label={tr("Go Forward", "Avançar")}
              onClick={goForward}
            >
              <ArrowRightIcon size={14} />
            </button>
          </Tooltip>
        </div>

        {/* Workspace / Command Palette Pill */}
        <div class="flex min-w-0 max-w-[460px] flex-1 items-center">
          <button
            type="button"
            data-slot="agents-titlebar-command"
            class="flex min-w-0 flex-1 items-center justify-between gap-2 px-2.5 text-[12px]"
            onClick={openCommandPalette}
            title={workspaceDir() ?? tr("Search commands, sessions & files", "Buscar comandos, sessões e arquivos")}
          >
            <span class="flex min-w-0 items-center gap-1.5 truncate">
              <ExplorerIcon size={13} class="shrink-0 text-v2-icon-icon-muted" />
              <span class="truncate font-medium text-v2-text-text-base">{workspaceName()}</span>
            </span>
            <span class="hidden shrink-0 rounded bg-v2-background-bg-layer-02 px-1.5 py-0.5 font-mono text-[10px] text-v2-text-text-faint md:inline">
              Ctrl+K
            </span>
          </button>

          <Menu gutter={6} placement="bottom-end">
            <Menu.Trigger
              type="button"
              data-slot="agents-titlebar-btn"
              class="ms-0.5"
              aria-label={tr("Switch Workspace", "Trocar Workspace")}
            >
              <ChevronIcon size={13} direction="down" />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content style={{ "min-width": "240px" }}>
                <Menu.Item onSelect={detachProject}>
                  <span class="inline-flex items-center gap-2">
                    <OnethyLogoMark size={13} class="text-v2-icon-icon-muted" />
                    <span>{tr("No project (Free chat)", "Sem projeto (Chat livre)")}</span>
                  </span>
                </Menu.Item>
                <Menu.Item onSelect={() => void openFolderPicker()}>
                  <span class="inline-flex items-center gap-2">
                    <ExplorerIcon size={13} class="text-v2-icon-icon-accent" />
                    <span>{tr("Open Folder...", "Abrir Pasta...")}</span>
                  </span>
                </Menu.Item>
                <Menu.Item onSelect={openCommandPalette} shortcut="Ctrl+K">
                  <span>{tr("Command Palette...", "Paleta de Comandos...")}</span>
                </Menu.Item>
                <Show when={projects().length > 0}>
                  <Menu.Separator />
                  <For each={projects().slice(0, 8)}>
                    {(project) => (
                      <Menu.Item onSelect={() => selectProject(project.worktree)}>
                        <span class="flex min-w-0 flex-col">
                          <span class="truncate text-[12px] font-medium">
                            {getFilename(project.worktree) || project.worktree}
                          </span>
                          <span class="truncate font-mono text-[10.5px] text-v2-text-text-faint">
                            {project.worktree}
                          </span>
                        </span>
                      </Menu.Item>
                    )}
                  </For>
                </Show>
              </Menu.Content>
            </Menu.Portal>
          </Menu>
        </div>

        {/* Run Actions Dropdown */}
        <Menu gutter={6} placement="bottom-start">
          <Menu.Trigger
            type="button"
            data-slot="agents-titlebar-btn"
            class="gap-0.5 px-1.5"
            aria-label={tr("Run actions", "Ações de execução")}
          >
            <PlayRunIcon size={13} class={runState.running ? "text-v2-text-text-accent" : undefined} />
            <ChevronIcon size={11} direction="down" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content style={{ "min-width": "220px" }}>
              <Menu.Item onSelect={() => agentsWindow.openAuxTab("terminal")}>
                <span>{tr("Open Terminal Panel", "Abrir Terminal Integrado")}</span>
              </Menu.Item>
              <Menu.Item onSelect={() => workbench.openBottom("terminal")}>
                <span>{tr("Open Bottom Terminal", "Abrir Terminal Inferior")}</span>
              </Menu.Item>
              <Menu.Separator />
              <Menu.Item onSelect={() => void runWorkspaceCommand("git status", "git status -sb")}>
                <span>{tr("Run Git Status", "Executar Git Status")}</span>
              </Menu.Item>
              <Menu.Item onSelect={() => void runWorkspaceCommand("typecheck", "bun run check")}>
                <span>{tr("Run Check / Lint", "Executar Check / Lint")}</span>
              </Menu.Item>
              <Menu.Item onSelect={() => void runWorkspaceCommand("tests", "bun test")}>
                <span>{tr("Run Project Tests", "Executar Testes")}</span>
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu>

        {/* Reveal / Open Workspace Externally (local only) */}
        <Show when={workspaceDir() && !platform.windowRemote}>
          <Tooltip placement="bottom" value={tr("Reveal Workspace in File Manager", "Abrir Pasta no Explorador")}>
            <button
              type="button"
              data-slot="agents-titlebar-btn"
              aria-label={tr("Reveal Workspace", "Abrir Pasta do Projeto")}
              onClick={() => void revealWorkspace()}
            >
              <ExternalOpenIcon size={14} />
            </button>
          </Tooltip>
        </Show>
      </div>

      {/* Right: Layout toggles + Connection indicator + Profile & Settings + Windows caption clearance */}
      <div class="flex shrink-0 items-center gap-1 [app-region:no-drag]">
        <Tooltip placement="bottom" value={tr("Toggle Bottom Panel (Ctrl+`)", "Alternar Painel Inferior (Ctrl+`)")}>
          <button
            type="button"
            data-slot="agents-titlebar-btn"
            data-active={workbench.bottomOpen() ? "true" : "false"}
            aria-label={tr("Toggle Bottom Panel", "Alternar Painel Inferior")}
            onClick={() => workbench.toggleBottom()}
          >
            <PanelBottomIcon size={15} />
          </button>
        </Tooltip>

        <Tooltip placement="bottom" value={tr("Toggle Right Auxiliary Panel", "Alternar Painel Auxiliar Direito")}>
          <button
            type="button"
            data-slot="agents-titlebar-btn"
            data-active={agentsWindow.auxOpen() ? "true" : "false"}
            aria-label={tr("Toggle Auxiliary Panel", "Alternar Painel Auxiliar")}
            onClick={() => agentsWindow.toggleAuxOpen()}
          >
            <PanelRightIcon size={15} />
          </button>
        </Tooltip>

        <Tooltip
          placement="bottom"
          value={`${connectionStatus().label} · MCP ${mcpSummary().connected}/${mcpSummary().total}`}
        >
          <button
            type="button"
            data-slot="agents-titlebar-btn"
            class="gap-1.5 px-1.5 text-[11.5px]"
            aria-label={tr("System & Connection Status", "Status do Sistema e Conexão")}
            onClick={() => void openSystemStatus()}
          >
            <span data-slot="agents-dot" data-tone={connectionStatus().tone} />
            <span class="hidden text-v2-text-text-muted lg:inline">{connectionStatus().label}</span>
          </button>
        </Tooltip>

        <Menu gutter={6} placement="bottom-end">
          <Menu.Trigger
            type="button"
            data-slot="agents-titlebar-btn"
            aria-label={tr("Profile & Window Settings", "Perfil e Configurações")}
          >
            <UserProfileIcon size={15} />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content style={{ "min-width": "228px" }}>
              <Menu.Item onSelect={() => openSettings()}>
                <span class="inline-flex items-center gap-2">
                  <SettingsGearIcon size={14} class="text-v2-icon-icon-muted" />
                  <span>{tr("Settings", "Configurações")}</span>
                </span>
              </Menu.Item>
              <Menu.Item onSelect={toggleTheme}>
                <span class="inline-flex items-center gap-2">
                  <Show
                    when={theme.mode() === "dark"}
                    fallback={<MoonModeIcon size={14} class="text-v2-icon-icon-muted" />}
                  >
                    <SunModeIcon size={14} class="text-v2-icon-icon-muted" />
                  </Show>
                  <span>
                    {theme.mode() === "dark"
                      ? tr("Switch to Light Theme", "Alternar para Tema Claro")
                      : tr("Switch to Dark Theme", "Alternar para Tema Escuro")}
                  </span>
                </span>
              </Menu.Item>
              <Menu.Item onSelect={openMemoryBank}>
                <span class="inline-flex items-center gap-2">
                  <MemoryDbIcon size={14} class="text-v2-icon-icon-muted" />
                  <span>Memory Bank (.omnicode)</span>
                </span>
              </Menu.Item>
              <Menu.Item onSelect={() => void openSystemStatus()}>
                <span class="inline-flex items-center gap-2">
                  <span data-slot="agents-dot" data-tone={connectionStatus().tone} />
                  <span>{tr("System Status & Diagnostics", "Status do Sistema & Diagnósticos")}</span>
                </span>
              </Menu.Item>
              <Menu.Separator />
              <Menu.Item onSelect={() => navigate("/customizations/overview")}>
                <span>{tr("Customizations Overview", "Visão Geral de Customizações")}</span>
              </Menu.Item>
              <Menu.Item onSelect={() => navigate("/automations")}>
                <span>{tr("Automations", "Automações")}</span>
              </Menu.Item>
              <Menu.Item onSelect={() => navigate("/git")}>
                <span>{tr("Git Manager", "Gerenciador Git")}</span>
              </Menu.Item>
              <Menu.Item onSelect={() => void command.trigger("workbench.desktop.control", "palette")}>
                <span>{tr("Desktop Computer Use", "Controle Desktop")}</span>
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu>

        <Show when={windows()}>
          <div class="shrink-0" style={{ width: windowsControlsWidth() }} />
        </Show>
      </div>
    </header>
  )
}
