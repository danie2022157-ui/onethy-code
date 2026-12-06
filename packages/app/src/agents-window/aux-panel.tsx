import { useLocation, useNavigate } from "@solidjs/router"
import { createMemo, For, Match, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { getFilename } from "@opencode/util/path"
import { FileIcon } from "@opencode/ui/file-icon"
import { Menu } from "@opencode/ui/menu"
import { ResizeHandle } from "@opencode/ui/resize-handle"
import { Tooltip } from "@opencode/ui/tooltip"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { usePlatform } from "@/runtime/platform/platform"
import { useCommand } from "@/shell/commands/command"
import { ExplorerPanel } from "@/workbench/panels/explorer-panel"
import { SearchPanel } from "@/workbench/panels/search-panel"
import { TerminalTab } from "@/workbench/bottom/terminal-tab"
import { OutputTab } from "@/workbench/bottom/output-tab"
import { ProblemsTab } from "@/workbench/bottom/problems-tab"
import { LogsTab } from "@/workbench/bottom/logs-tab"
import { GitBranchIcon, LogsStreamIcon, SearchCodeIcon, TerminalPromptIcon } from "@/workbench/icons"
import { useWorkbench } from "@/workbench/state"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BrowserGlobeIcon,
  CloseXIcon,
  ExternalOpenIcon,
  FilesDocIcon,
  MaximizeExpandIcon,
  PlusSmallIcon,
} from "./icons"
import { AuxFileEditorTab } from "./file-editor-tab"
import { AuxSessionDetailsTab } from "./session-details-tab"
import {
  filePathFromAuxTab,
  isFileAuxTab,
  useAgentsWindow,
  type AuxTabId,
  type BuiltinAuxTabId,
} from "./state"

function canOpenNativeBrowser(command: ReturnType<typeof useCommand>) {
  return command.options.some((item) => item.id === "browser.open" && !item.disabled)
}

export function AgentsQuickRail() {
  const agentsWindow = useAgentsWindow()
  const command = useCommand()
  const navigate = useNavigate()
  const location = useLocation()
  const { tr } = useOnethyI18n()

  const active = (tab: BuiltinAuxTabId) => agentsWindow.auxOpen() && agentsWindow.auxActiveTab() === tab
  const openBrowser = () => {
    if (canOpenNativeBrowser(command)) {
      if (agentsWindow.auxOpen() && agentsWindow.auxActiveTab() === "browser") {
        agentsWindow.setAuxOpen(false)
      }
      command.trigger("browser.open")
      return
    }
    agentsWindow.toggleAuxTab("browser")
  }

  return (
    <div
      data-slot="agents-quick-rail"
      aria-label={tr("Workspace tools", "Ferramentas do workspace")}
    >
      <Tooltip placement="left" value={tr("Git Manager (Ctrl+Shift+G)", "Gerenciador Git (Ctrl+Shift+G)")}>
        <button
          type="button"
          data-slot="agents-quick-rail-btn"
          data-active={location.pathname.startsWith("/git") ? "true" : "false"}
          aria-label="Git"
          onClick={() => navigate("/git")}
        >
          <GitBranchIcon size={15} />
        </button>
      </Tooltip>

      <Tooltip placement="left" value={tr("Files (Ctrl+Shift+E)", "Arquivos (Ctrl+Shift+E)")}>
        <button
          type="button"
          data-slot="agents-quick-rail-btn"
          data-active={active("files") ? "true" : "false"}
          aria-label={tr("Files", "Arquivos")}
          onClick={() => agentsWindow.toggleAuxTab("files")}
        >
          <FilesDocIcon size={15} />
        </button>
      </Tooltip>

      <Tooltip placement="left" value={tr("Browser (Ctrl+Shift+B)", "Navegador (Ctrl+Shift+B)")}>
        <button
          type="button"
          data-slot="agents-quick-rail-btn"
          data-active={active("browser") ? "true" : "false"}
          aria-label={tr("Browser", "Navegador")}
          onClick={openBrowser}
        >
          <BrowserGlobeIcon size={15} />
        </button>
      </Tooltip>

      <Tooltip placement="left" value={tr("Terminal & Output", "Terminal e Saída")}>
        <button
          type="button"
          data-slot="agents-quick-rail-btn"
          data-active={active("terminal") ? "true" : "false"}
          aria-label={tr("Terminal", "Terminal")}
          onClick={() => agentsWindow.toggleAuxTab("terminal")}
        >
          <TerminalPromptIcon size={15} />
        </button>
      </Tooltip>
    </div>
  )
}

export function AgentsAuxPanel() {
  const agentsWindow = useAgentsWindow()
  const workbench = useWorkbench()
  const platform = usePlatform()
  const command = useCommand()
  const navigate = useNavigate()
  const { tr } = useOnethyI18n()

  const [terminalSubTab, setTerminalSubTab] = createStore<{
    tab: "terminal" | "output" | "problems" | "logs" | "details"
  }>({ tab: "terminal" })

  const auxTerminalVisible = createMemo(
    () => agentsWindow.auxOpen() && agentsWindow.auxActiveTab() === "terminal" && terminalSubTab.tab === "terminal",
  )
  const auxOutputVisible = createMemo(
    () => agentsWindow.auxOpen() && agentsWindow.auxActiveTab() === "terminal" && terminalSubTab.tab === "output",
  )
  const auxLogsVisible = createMemo(
    () => agentsWindow.auxOpen() && agentsWindow.auxActiveTab() === "terminal" && terminalSubTab.tab === "logs",
  )
  const directLogsVisible = createMemo(
    () => agentsWindow.auxOpen() && agentsWindow.auxActiveTab() === "logs",
  )

  const [browserState, setBrowserState] = createStore<{
    input: string
    activeUrl: string
    historyIndex: number
    showHistory: boolean
  }>({
    input: agentsWindow.browserUrl(),
    activeUrl: agentsWindow.browserUrl(),
    historyIndex: 0,
    showHistory: false,
  })

  const tabTitle = (tab: AuxTabId) => {
    if (tab === "files") return tr("Files", "Arquivos")
    if (tab === "browser") return tr("Browser", "Navegador")
    if (tab === "terminal") return tr("Terminal", "Terminal")
    if (tab === "logs") return tr("Logs", "Logs")
    if (tab === "details") return tr("Session Details", "Detalhes")

    const path = filePathFromAuxTab(tab)

    return path ? getFilename(path) || path : tab
  }

  const navigateBrowser = (raw: string) => {
    const trimmed = raw.trim()

    if (!trimmed) return
    const normalized = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`
    agentsWindow.recordBrowserUrl(normalized)
    setBrowserState({ input: normalized, activeUrl: normalized, showHistory: false })
  }

  const openExternalBrowser = async (url: string) => {
    if (!url) return

    if (platform.openBrowser) {
      const opened = await platform.openBrowser(url)

      if (opened) return
    }

    platform.openExternal(url)
  }

  const activeFilePath = createMemo(() => filePathFromAuxTab(agentsWindow.auxActiveTab()))
  const activeFileLine = createMemo(() => {
    const jump = agentsWindow.fileJump()
    const path = activeFilePath()

    if (!jump || !path || jump.path !== path) return undefined

    return jump.line
  })

  return (
    <Show when={agentsWindow.auxOpen()}>
      <aside
        data-slot="agents-aux-panel"
        class="relative flex h-full min-h-0 shrink-0 flex-col select-none"
        style={{
          width: agentsWindow.auxMaximized() ? "min(72vw, 960px)" : `${agentsWindow.auxWidth()}px`,
        }}
      >
        <ResizeHandle
          class="-start-1"
          direction="horizontal"
          edge="start"
          size={agentsWindow.auxWidth()}
          min={320}
          max={760}
          onResize={(width) => agentsWindow.setAuxWidth(width)}
        />

        {/* Tab Strip Header */}
        <div
          data-slot="agents-aux-tabs"
          class="flex shrink-0 items-center justify-between gap-1 overflow-hidden pe-1.5"
        >
          <div class="flex min-w-0 flex-1 items-center overflow-x-auto no-scrollbar">
            <For each={agentsWindow.auxTabs()}>
              {(tab) => {
                const isActive = () => agentsWindow.auxActiveTab() === tab
                const filePath = () => filePathFromAuxTab(tab)

                return (
                  <div
                    role="tab"
                    tabIndex={0}
                    aria-selected={isActive()}
                    data-slot="agents-aux-tab"
                    data-active={isActive() ? "true" : "false"}
                    class="group cursor-pointer"
                    onClick={() => agentsWindow.openAuxTab(tab)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        agentsWindow.openAuxTab(tab)
                      }
                    }}
                  >
                    <Switch>
                      <Match when={tab === "files"}>
                        <FilesDocIcon size={13} class="shrink-0" />
                      </Match>
                      <Match when={tab === "browser"}>
                        <BrowserGlobeIcon size={13} class="shrink-0" />
                      </Match>
                      <Match when={tab === "terminal"}>
                        <TerminalPromptIcon size={13} class="shrink-0" />
                      </Match>
                      <Match when={tab === "logs"}>
                        <LogsStreamIcon size={13} class="shrink-0" />
                      </Match>
                      <Match when={filePath()}>
                        {(path) => <FileIcon node={{ path: path(), type: "file" }} class="size-3.5 shrink-0" />}
                      </Match>
                    </Switch>

                    <span class="max-w-[130px] truncate">{tabTitle(tab)}</span>

                    <button
                      type="button"
                      class="ms-0.5 flex size-4 items-center justify-center rounded opacity-60 hover:bg-v2-overlay-simple-overlay-hover hover:opacity-100"
                      aria-label={tr("Close tab", "Fechar aba")}
                      onClick={(e) => {
                        e.stopPropagation()
                        agentsWindow.closeAuxTab(tab)
                      }}
                    >
                      <CloseXIcon size={11} />
                    </button>
                  </div>
                )
              }}
            </For>

            {/* + New Tab Menu */}
            <Menu gutter={4} placement="bottom-start">
              <Menu.Trigger
                type="button"
                data-slot="agents-titlebar-btn"
                class="mx-1 h-6 min-w-6"
                aria-label={tr("Open auxiliary tab", "Abrir aba auxiliar")}
              >
                <PlusSmallIcon size={13} />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content style={{ "min-width": "190px" }}>
                  <Menu.Item onSelect={() => navigate("/git")}>
                    <span>{tr("Git Manager (/git)", "Gerenciador Git (/git)")}</span>
                  </Menu.Item>
                  <Menu.Item onSelect={() => agentsWindow.openAuxTab("files")}>
                    <span>{tr("Files & Code Search", "Arquivos & Busca")}</span>
                  </Menu.Item>
                  <Menu.Item
                    onSelect={() => {
                      if (canOpenNativeBrowser(command)) {
                        command.trigger("browser.open")
                        return
                      }
                      agentsWindow.openAuxTab("browser")
                    }}
                  >
                    <span>{tr("Integrated Browser", "Navegador Integrado")}</span>
                  </Menu.Item>
                  <Menu.Item onSelect={() => agentsWindow.openAuxTab("terminal")}>
                    <span>{tr("Integrated Terminal", "Terminal Integrado")}</span>
                  </Menu.Item>
                  <Menu.Item onSelect={() => agentsWindow.openAuxTab("logs")}>
                    <span>{tr("System Logs", "Logs do Sistema")}</span>
                  </Menu.Item>
                  <Menu.Item onSelect={() => agentsWindow.openAuxTab("details")}>
                    <span>{tr("Session Details", "Detalhes da Sessão")}</span>
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu>
          </div>

          <div class="flex shrink-0 items-center gap-0.5">
            <Tooltip
              placement="bottom"
              value={agentsWindow.auxMaximized() ? tr("Restore width", "Restaurar largura") : tr("Maximize panel", "Maximizar painel")}
            >
              <button
                type="button"
                data-slot="agents-titlebar-btn"
                data-active={agentsWindow.auxMaximized() ? "true" : "false"}
                aria-label={tr("Maximize panel", "Maximizar painel")}
                onClick={() => agentsWindow.toggleAuxMaximized()}
              >
                <MaximizeExpandIcon size={13} />
              </button>
            </Tooltip>

            <Tooltip placement="bottom" value={tr("Close panel", "Fechar painel")}>
              <button
                type="button"
                data-slot="agents-titlebar-btn"
                aria-label={tr("Close panel", "Fechar painel")}
                onClick={() => agentsWindow.setAuxOpen(false)}
              >
                <CloseXIcon size={13} />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Active Tab Body */}
        <div class="flex min-h-0 flex-1 flex-col overflow-hidden bg-v2-background-bg-base">
          <Switch>
            {/* Files Explorer + Global Code Search */}
            <Match when={agentsWindow.auxActiveTab() === "files"}>
              <div class="flex min-h-0 flex-1 flex-col">
                <div class="flex shrink-0 items-center justify-between gap-2 border-b border-v2-border-border-muted bg-v2-background-bg-deep px-2.5 py-1.5">
                  <div class="flex items-center gap-1">
                    <button
                      type="button"
                      class="rounded-md px-2 py-1 text-[11.5px] font-medium transition-colors"
                      classList={{
                        "bg-v2-background-bg-layer-02 text-v2-text-text-base": agentsWindow.filesMode() === "tree",
                        "text-v2-text-text-muted hover:text-v2-text-text-base": agentsWindow.filesMode() !== "tree",
                      }}
                      onClick={() => agentsWindow.setFilesMode("tree")}
                    >
                      {tr("Explorer", "Explorador")}
                    </button>
                    <button
                      type="button"
                      class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium transition-colors"
                      classList={{
                        "bg-v2-background-bg-layer-02 text-v2-text-text-base": agentsWindow.filesMode() === "search",
                        "text-v2-text-text-muted hover:text-v2-text-text-base": agentsWindow.filesMode() !== "search",
                      }}
                      onClick={() => agentsWindow.setFilesMode("search")}
                    >
                      <SearchCodeIcon size={12} />
                      <span>{tr("Search in Files", "Buscar nos Arquivos")}</span>
                    </button>
                  </div>
                </div>
                <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <Show when={agentsWindow.filesMode() === "tree"} fallback={<SearchPanel />}>
                    <ExplorerPanel />
                  </Show>
                </div>
              </div>
            </Match>

            {/* Integrated Browser Tab */}
            <Match when={agentsWindow.auxActiveTab() === "browser"}>
              <div class="flex min-h-0 flex-1 flex-col">
                <form
                  class="flex shrink-0 items-center gap-1.5 border-b border-v2-border-border-muted bg-v2-background-bg-deep px-2.5 py-1.5"
                  onSubmit={(e) => {
                    e.preventDefault()
                    navigateBrowser(browserState.input)
                  }}
                >
                  <button
                    type="button"
                    data-slot="agents-titlebar-btn"
                    class="h-6 min-w-6"
                    disabled={agentsWindow.browserHistory().length < 2}
                    onClick={() => {
                      const list = agentsWindow.browserHistory()
                      const nextIdx = Math.min(list.length - 1, browserState.historyIndex + 1)
                      const url = list[nextIdx]

                      if (!url) return
                      setBrowserState({ historyIndex: nextIdx, input: url, activeUrl: url })
                    }}
                  >
                    <ArrowLeftIcon size={13} />
                  </button>
                  <button
                    type="button"
                    data-slot="agents-titlebar-btn"
                    class="h-6 min-w-6"
                    disabled={browserState.historyIndex <= 0}
                    onClick={() => {
                      const list = agentsWindow.browserHistory()
                      const nextIdx = Math.max(0, browserState.historyIndex - 1)
                      const url = list[nextIdx]

                      if (!url) return
                      setBrowserState({ historyIndex: nextIdx, input: url, activeUrl: url })
                    }}
                  >
                    <ArrowRightIcon size={13} />
                  </button>

                  <input
                    type="text"
                    value={browserState.input}
                    placeholder={tr("Search or enter URL (e.g. http://localhost:3000)", "Digite uma URL (ex: http://localhost:3000)")}
                    class="h-7 min-w-0 flex-1 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2.5 text-[12px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
                    onInput={(e) => setBrowserState("input", e.currentTarget.value)}
                  />

                  <Show when={browserState.activeUrl}>
                    <Tooltip placement="bottom" value={tr("Open in external browser", "Abrir no navegador externo")}>
                      <button
                        type="button"
                        data-slot="agents-titlebar-btn"
                        class="h-6 min-w-6"
                        onClick={() => void openExternalBrowser(browserState.activeUrl)}
                      >
                        <ExternalOpenIcon size={13} />
                      </button>
                    </Tooltip>
                  </Show>
                </form>

                <Show
                  when={browserState.activeUrl && !browserState.showHistory}
                  fallback={
                    <div data-scrollable class="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-y-auto p-6">
                      <div class="flex flex-col items-center gap-2 text-center">
                        <BrowserGlobeIcon size={28} class="text-v2-icon-icon-faint" />
                        <div class="text-[13px] font-medium text-v2-text-text-base">
                          {tr("Integrated Workspace Preview", "Navegador Integrado do Workspace")}
                        </div>
                        <p class="max-w-[280px] text-[11.5px] text-v2-text-text-faint">
                          {platform.platform === "desktop"
                            ? tr(
                                "Use OnethyCode's native Chromium browser inside a session so you and the AI share live tabs.",
                                "Use o navegador Chromium nativo do OnethyCode dentro de uma sessão para compartilhar abas ao vivo com a IA.",
                              )
                            : tr(
                                "Preview local dev servers (localhost) or open documentation URLs directly beside your agent session.",
                                "Visualize servidores locais (localhost) ou documentação diretamente ao lado da sessão do agente.",
                              )}
                        </p>
                        <Show when={platform.platform === "desktop"}>
                          <Show
                            when={canOpenNativeBrowser(command)}
                            fallback={
                              <span class="text-[11px] text-v2-text-text-muted">
                                {tr("Open a session to launch the native browser.", "Abra uma sessão para iniciar o navegador nativo.")}
                              </span>
                            }
                          >
                            <button
                              type="button"
                              class="mt-1 rounded-md border border-v2-border-border-strong bg-v2-background-bg-layer-02 px-3 py-1.5 text-[11.5px] font-medium text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                              onClick={() => {
                                agentsWindow.setAuxOpen(false)
                                command.trigger("browser.open")
                              }}
                            >
                              {tr("Open Native Browser", "Abrir Navegador Nativo")}
                            </button>
                          </Show>
                        </Show>
                      </div>

                      <div class="flex flex-wrap items-center justify-center gap-2 text-[11.5px]">
                        <button
                          type="button"
                          class="rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2.5 py-1 text-v2-text-text-base hover:border-v2-border-border-strong"
                          onClick={() => navigateBrowser("http://localhost:3000")}
                        >
                          localhost:3000
                        </button>
                        <button
                          type="button"
                          class="rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2.5 py-1 text-v2-text-text-base hover:border-v2-border-border-strong"
                          onClick={() => navigateBrowser("http://localhost:5173")}
                        >
                          localhost:5173
                        </button>
                      </div>

                      <Show when={agentsWindow.browserHistory().length > 0}>
                        <div class="w-full max-w-[340px] rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-2.5">
                          <div class="mb-1.5 flex items-center justify-between text-[11px] font-medium text-v2-text-text-muted">
                            <span>{tr("Recent URLs", "Histórico Recente")}</span>
                            <button
                              type="button"
                              class="text-v2-text-text-faint hover:text-v2-text-text-base"
                              onClick={() => agentsWindow.clearBrowserHistory()}
                            >
                              {tr("Clear", "Limpar")}
                            </button>
                          </div>
                          <div class="flex flex-col gap-0.5">
                            <For each={agentsWindow.browserHistory().slice(0, 8)}>
                              {(url) => (
                                <button
                                  type="button"
                                  class="truncate rounded px-2 py-1 text-start font-mono text-[11px] text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                                  onClick={() => navigateBrowser(url)}
                                >
                                  {url}
                                </button>
                              )}
                            </For>
                          </div>
                        </div>
                      </Show>
                    </div>
                  }
                >
                  <div class="flex min-h-0 flex-1 flex-col">
                    <div class="flex shrink-0 items-center justify-between border-b border-v2-border-border-muted bg-v2-background-bg-layer-01 px-3 py-1 text-[11px] text-v2-text-text-faint">
                      <span class="truncate">{browserState.activeUrl}</span>
                      <div class="flex items-center gap-2">
                        <button
                          type="button"
                          class="hover:text-v2-text-text-base"
                          onClick={() => setBrowserState("showHistory", true)}
                        >
                          {tr("History", "Histórico")}
                        </button>
                        <button
                          type="button"
                          class="text-v2-text-text-accent hover:underline"
                          onClick={() => void openExternalBrowser(browserState.activeUrl)}
                        >
                          {tr("Open Externally", "Abrir Externo")}
                        </button>
                      </div>
                    </div>
                    <iframe
                      title={tr("Integrated Browser Preview", "Prévia do Navegador Integrado")}
                      src={browserState.activeUrl}
                      class="min-h-0 w-full flex-1 border-0 bg-v2-background-bg-base"
                      sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                    />
                  </div>
                </Show>
              </div>
            </Match>

            {/* Terminal + Output + Problems + Logs + Session Details */}
            <Match when={agentsWindow.auxActiveTab() === "terminal"}>
              <div class="flex min-h-0 flex-1 flex-col">
                <div class="flex shrink-0 items-center gap-1 border-b border-v2-border-border-muted bg-v2-background-bg-deep px-2 py-1 text-[11.5px]">
                  <For
                    each={[
                      { id: "terminal" as const, label: tr("Terminal", "Terminal") },
                      { id: "output" as const, label: tr("Output", "Output") },
                      {
                        id: "problems" as const,
                        label: `${tr("Problems", "Problemas")} (${workbench.problems().length})`,
                      },
                      { id: "logs" as const, label: tr("Logs", "Logs") },
                      { id: "details" as const, label: tr("Details", "Detalhes") },
                    ]}
                  >
                    {(item) => (
                      <button
                        type="button"
                        class="rounded-md px-2 py-0.5 font-medium transition-colors"
                        classList={{
                          "bg-v2-background-bg-layer-02 text-v2-text-text-base": terminalSubTab.tab === item.id,
                          "text-v2-text-text-muted hover:text-v2-text-text-base": terminalSubTab.tab !== item.id,
                        }}
                        onClick={() => setTerminalSubTab("tab", item.id)}
                      >
                        {item.label}
                      </button>
                    )}
                  </For>
                </div>
                <div class="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                  <div
                    class="size-full"
                    classList={{ hidden: terminalSubTab.tab !== "terminal" }}
                  >
                    <TerminalTab visible={auxTerminalVisible()} />
                  </div>
                  <Switch>
                    <Match when={terminalSubTab.tab === "output"}>
                      <OutputTab visible={auxOutputVisible()} />
                    </Match>
                    <Match when={terminalSubTab.tab === "problems"}>
                      <ProblemsTab onOpenOutput={() => setTerminalSubTab("tab", "output")} />
                    </Match>
                    <Match when={terminalSubTab.tab === "logs"}>
                      <LogsTab visible={auxLogsVisible()} />
                    </Match>
                    <Match when={terminalSubTab.tab === "details"}>
                      <AuxSessionDetailsTab />
                    </Match>
                  </Switch>
                </div>
              </div>
            </Match>

            {/* Direct Logs Tab */}
            <Match when={agentsWindow.auxActiveTab() === "logs"}>
              <LogsTab visible={directLogsVisible()} />
            </Match>

            {/* Direct Session Details Tab */}
            <Match when={agentsWindow.auxActiveTab() === "details"}>
              <AuxSessionDetailsTab />
            </Match>

            {/* Opened Workspace File Editor Tab */}
            <Match when={isFileAuxTab(agentsWindow.auxActiveTab()) && activeFilePath()}>
              {(path) => <AuxFileEditorTab path={path()} line={activeFileLine()} />}
            </Match>
          </Switch>
        </div>
      </aside>
    </Show>
  )
}
