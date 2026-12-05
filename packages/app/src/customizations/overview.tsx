import { createEffect, createMemo, For, Show, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { useNavigate } from "@solidjs/router"
import type { AgentInfo, PluginInfo } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { useGlobal } from "@/runtime/server/runtime"
import { ServerConnection } from "@/runtime/server/registry"
import { useCommand } from "@/shell/commands/command"
import { useFusion } from "@/providers/models/fusion"
import { sessionTitle } from "@/session/title"
import { useTabs } from "@/shell/tabs/tabs"
import { useWorkbench } from "@/workbench/state"
import {
  AgentsIcon,
  ExtensionsBlocksIcon,
  McpPlugIcon,
  MemoryDbIcon,
  SkillsSparkIcon,
} from "@/workbench/icons"
import {
  CanvasBoardIcon,
  HookBoltIcon,
  InstructionsBookIcon,
  OverviewHomeIcon,
  PluginPuzzleIcon,
  ToolsWrenchIcon,
} from "@/agents-window/icons"
import type { CustomizationSectionId } from "@/agents-window/state"
import { ManagementPageShell } from "./page-shell"

type QuickCard = {
  id: CustomizationSectionId
  titleEn: string
  titlePt: string
  descEn: string
  descPt: string
  icon: Component<{ size?: number; class?: string }>
}

const SECTION_CARDS: readonly QuickCard[] = [
  {
    id: "plugins",
    titleEn: "Plugins",
    titlePt: "Plugins",
    descEn: "Server packages and desktop GUI plugins with lifecycle controls.",
    descPt: "Pacotes do servidor e plugins GUI desktop com controle de ciclo de vida.",
    icon: PluginPuzzleIcon,
  },
  {
    id: "mcp",
    titleEn: "MCP Servers",
    titlePt: "Servidores MCP",
    descEn: "Connect Model Context Protocol servers, OAuth integrations, and resources.",
    descPt: "Conecte servidores MCP, integrações OAuth e catálogos de recursos.",
    icon: McpPlugIcon,
  },
  {
    id: "skills",
    titleEn: "Skills",
    titlePt: "Skills",
    descEn: "Inspect, create, edit, and activate workspace SKILL.md capabilities.",
    descPt: "Inspecione, crie, edite e ative skills SKILL.md do workspace.",
    icon: SkillsSparkIcon,
  },
  {
    id: "instructions",
    titleEn: "Instructions",
    titlePt: "Instruções",
    descEn: "Edit AGENTS.md, CLAUDE.md, Memory Bank, and session instruction entries.",
    descPt: "Edite AGENTS.md, CLAUDE.md, Memory Bank e instruções de sessão.",
    icon: InstructionsBookIcon,
  },
  {
    id: "canvases",
    titleEn: "Canvases",
    titlePt: "Canvases",
    descEn: "Visual Markdown and architecture boards saved in .omnicode/canvases.",
    descPt: "Quadros visuais em Markdown e arquitetura salvos em .omnicode/canvases.",
    icon: CanvasBoardIcon,
  },
  {
    id: "agents",
    titleEn: "Agents",
    titlePt: "Agentes",
    descEn: "Primary orchestrators, specialists, custom .opencode/agents, and permissions.",
    descPt: "Orquestradores, especialistas, agentes customizados e permissões salvas.",
    icon: AgentsIcon,
  },
  {
    id: "hooks",
    titleEn: "Hooks",
    titlePt: "Hooks",
    descEn: "Event triggers, workspace hook descriptors, and execution logs.",
    descPt: "Gatilhos de eventos, descritores de hooks do workspace e logs.",
    icon: HookBoltIcon,
  },
  {
    id: "tools",
    titleEn: "Tools",
    titlePt: "Ferramentas",
    descEn: "Core tools, MCP capabilities, usage telemetry, and saved permission rules.",
    descPt: "Ferramentas internas, capacidades MCP, telemetria e regras de permissão.",
    icon: ToolsWrenchIcon,
  },
  {
    id: "extensions",
    titleEn: "Extensions",
    titlePt: "Extensões",
    descEn: "Manage installed extensions, update checks, and runtime modules.",
    descPt: "Gerencie extensões instaladas, atualizações e módulos de runtime.",
    icon: ExtensionsBlocksIcon,
  },
]

export function CustomizationsOverviewView() {
  const navigate = useNavigate()
  const workbench = useWorkbench()
  const global = useGlobal()
  const dialog = useDialog()
  const command = useCommand()
  const tabs = useTabs()
  const fusion = useFusion()
  const { tr, relativeTime } = useOnethyI18n()

  const [meta, setMeta] = createStore<{
    agents: readonly AgentInfo[]
    plugins: readonly PluginInfo[]
    providersConnected: number
  }>({
    agents: [],
    plugins: [],
    providersConnected: 0,
  })

  createEffect(() => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return
    const loc = workbench.activeLocation() ?? ctx.data.location.default()

    void ctx.sdk.api.agent
      .list({ location: loc })
      .then((res) => setMeta("agents", res.data))
      .catch(() => undefined)
    void ctx.sdk.api.plugin
      .list({ location: loc })
      .then((res) => setMeta("plugins", res.data))
      .catch(() => undefined)
    void ctx.sdk.api.provider
      .list({ location: loc })
      .then((res) => {
        const connected = res.data.filter((item) => item.activation !== "disabled").length
        setMeta("providersConnected", connected)
      })
      .catch(() => undefined)
  })

  const mcps = createMemo(() => {
    const ctx = workbench.activeServerCtx()
    const loc = workbench.activeLocation() ?? ctx?.data.location.default()

    if (!ctx || !loc) return []

    return ctx.data.location.mcp.server.list(loc) ?? []
  })

  const skills = createMemo(() => {
    const ctx = workbench.activeServerCtx()
    const loc = workbench.activeLocation() ?? ctx?.data.location.default()

    if (!ctx || !loc) return []

    return ctx.data.location.skill.list(loc) ?? []
  })

  const recentSessions = createMemo(() => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return []

    return ctx.data.session
      .list()
      .filter((item) => !item.parentID && !item.time.archived)
      .sort((a, b) => (b.time.updated ?? b.time.created) - (a.time.updated ?? a.time.created))
      .slice(0, 6)
  })

  const serverHealthy = createMemo(() => {
    const conn = workbench.activeServer()

    if (!conn) return false

    return Boolean(global.servers.health[ServerConnection.key(conn)]?.healthy)
  })

  const openSystemStatus = async () => {
    const { DialogSystemStatus } = await import("@/workbench/dialogs/status-dialog")
    void dialog.show(() => <DialogSystemStatus onClose={() => dialog.close()} />)
  }

  return (
    <ManagementPageShell
      title={tr("Customizations Overview", "Visão Geral de Customizações")}
      subtitle={tr(
        "Live status of your OnethyCode runtime: agents, connected providers, active MCP servers, skills, and recent sessions.",
        "Status em tempo real do runtime OnethyCode: agentes, provedores conectados, MCPs ativos, skills e sessões recentes.",
      )}
      icon={<OverviewHomeIcon size={18} />}
      badge={serverHealthy() ? tr("Runtime Online", "Runtime Online") : tr("Connecting", "Conectando")}
      actions={
        <>
          <Button variant="ghost-muted" size="normal" onClick={() => void command.trigger("memory.bank", "palette")}>
            <MemoryDbIcon size={14} />
            <span>Memory Bank</span>
          </Button>
          <Button variant="ghost-muted" size="normal" onClick={() => void openSystemStatus()}>
            {tr("System Diagnostics", "Diagnóstico do Sistema")}
          </Button>
        </>
      }
    >
      {/* Live KPI Cards */}
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div data-slot="agents-mgmt-card" class="flex flex-col gap-1 p-3.5">
          <span class="text-[11px] uppercase tracking-[0.04em] text-v2-text-text-faint">
            {tr("Agents", "Agentes")}
          </span>
          <span class="text-[22px] font-semibold text-v2-text-text-base">{meta.agents.length}</span>
          <span class="text-[11px] text-v2-text-text-muted">{tr("Available personas", "Personas disponíveis")}</span>
        </div>

        <div data-slot="agents-mgmt-card" class="flex flex-col gap-1 p-3.5">
          <span class="text-[11px] uppercase tracking-[0.04em] text-v2-text-text-faint">
            {tr("Providers", "Provedores")}
          </span>
          <span class="text-[22px] font-semibold text-v2-text-text-base">{meta.providersConnected}</span>
          <span class="text-[11px] text-v2-text-text-muted">
            {fusion.enabled() ? "Omni Fusion Auto" : tr("Connected providers", "Provedores conectados")}
          </span>
        </div>

        <div data-slot="agents-mgmt-card" class="flex flex-col gap-1 p-3.5">
          <span class="text-[11px] uppercase tracking-[0.04em] text-v2-text-text-faint">MCP Servers</span>
          <span class="text-[22px] font-semibold text-v2-text-text-base">
            {mcps().filter((m) => m.status.status === "connected").length}/{mcps().length}
          </span>
          <span class="text-[11px] text-v2-text-text-muted">{tr("Connected / Total", "Conectados / Total")}</span>
        </div>

        <div data-slot="agents-mgmt-card" class="flex flex-col gap-1 p-3.5">
          <span class="text-[11px] uppercase tracking-[0.04em] text-v2-text-text-faint">Skills</span>
          <span class="text-[22px] font-semibold text-v2-text-text-base">{skills().length}</span>
          <span class="text-[11px] text-v2-text-text-muted">{tr("Installed skills", "Skills instaladas")}</span>
        </div>

        <div data-slot="agents-mgmt-card" class="flex flex-col gap-1 p-3.5">
          <span class="text-[11px] uppercase tracking-[0.04em] text-v2-text-text-faint">Plugins</span>
          <span class="text-[22px] font-semibold text-v2-text-text-base">{meta.plugins.length}</span>
          <span class="text-[11px] text-v2-text-text-muted">
            {meta.plugins.filter((p) => p.state.status === "active").length} {tr("active", "ativos")}
          </span>
        </div>
      </div>

      {/* Navigation Grid to All Customizations Screens */}
      <div>
        <h2 class="mb-2.5 text-[13px] font-semibold text-v2-text-text-base">
          {tr("Manage Capabilities", "Gerenciar Recursos")}
        </h2>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <For each={SECTION_CARDS}>
            {(card) => {
              const IconComp = card.icon

              return (
                <button
                  type="button"
                  data-slot="agents-mgmt-card"
                  class="flex items-start gap-3 p-3.5 text-start hover:bg-v2-background-bg-layer-02"
                  onClick={() => navigate(`/customizations/${card.id}`)}
                >
                  <div class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border border-v2-border-border-base bg-v2-background-bg-base text-v2-icon-icon-base">
                    <IconComp size={15} />
                  </div>
                  <div class="min-w-0">
                    <div class="text-[13px] font-semibold text-v2-text-text-base">
                      {tr(card.titleEn, card.titlePt)}
                    </div>
                    <p class="mt-0.5 text-[11.5px] leading-[1.45] text-v2-text-text-muted">
                      {tr(card.descEn, card.descPt)}
                    </p>
                  </div>
                </button>
              )
            }}
          </For>
        </div>
      </div>

      {/* Recent Activity / Sessions */}
      <Show when={recentSessions().length > 0}>
        <div data-slot="agents-mgmt-card" class="flex flex-col gap-2 p-4">
          <div class="flex items-center justify-between">
            <h2 class="text-[13px] font-semibold text-v2-text-text-base">
              {tr("Recent Session Activity", "Atividade Recente de Sessões")}
            </h2>
            <span class="text-[11px] text-v2-text-text-faint">{recentSessions().length}</span>
          </div>
          <div class="flex flex-col gap-1">
            <For each={recentSessions()}>
              {(session) => (
                <button
                  type="button"
                  class="flex items-center justify-between gap-2 rounded-md px-2.5 py-2 text-start hover:bg-v2-overlay-simple-overlay-hover"
                  onClick={() => {
                    const conn = workbench.activeServer()

                    if (!conn) return
                    const tab = tabs.addSessionTab({ server: ServerConnection.key(conn), sessionId: session.id })
                    tabs.select(tab)
                  }}
                >
                  <div class="min-w-0">
                    <div class="truncate text-[12.5px] font-medium text-v2-text-text-base">
                      {sessionTitle(session.title) || tr("New session", "Nova sessão")}
                    </div>
                    <div class="truncate font-mono text-[11px] text-v2-text-text-faint">
                      {session.location.directory}
                    </div>
                  </div>
                  <span class="shrink-0 text-[11px] text-v2-text-text-faint">
                    {relativeTime(session.time.updated ?? session.time.created)}
                  </span>
                </button>
              )}
            </For>
          </div>
        </div>
      </Show>
    </ManagementPageShell>
  )
}
