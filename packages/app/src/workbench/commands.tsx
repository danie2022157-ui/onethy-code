import { useNavigate } from "@solidjs/router"
import { useDialog } from "@opencode/ui/context/dialog"
import { useTheme } from "@opencode/ui/theme/context"
import { ServerProvider } from "@/runtime/server/current"
import { useGlobal } from "@/runtime/server/runtime"
import { useCommand } from "@/shell/commands/command"
import { usePlatform } from "@/runtime/platform/platform"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { useSettingsDialog } from "@/settings/command"
import { useFusion } from "@/providers/models/fusion"
import { showToast } from "@/shell/notifications/toast"
import { useAgentsWindow } from "@/agents-window/state"
import { useWorkbench } from "./state"

export function useWorkbenchCommands() {
  const navigate = useNavigate()
  const command = useCommand()
  const workbench = useWorkbench()
  const agentsWindow = useAgentsWindow()
  const dialog = useDialog()
  const theme = useTheme()
  const platform = usePlatform()
  const global = useGlobal()
  const openAppearanceSettings = useSettingsDialog("appearance")
  const fusion = useFusion()
  const { tr, locale } = useOnethyI18n()

  const activeServerAndDir = () => {
    const conn = workbench.activeServer()

    if (!conn) return undefined
    const dir = workbench.activeDirectory() ?? global.ensureServerCtx(conn).data.location.default().directory

    return { conn, dir }
  }

  const openMemoryBank = async () => {
    const target = activeServerAndDir()

    if (!target) {
      showToast({
        variant: "error",
        title: tr("No connected server to open Memory Bank", "Nenhum servidor conectado para abrir o Memory Bank"),
      })

      return
    }

    const { DialogMemoryBank } = await import("@/memory-bank/dialog")
    void dialog.show(() => (
      <ServerProvider conn={target.conn}>
        <DialogMemoryBank directory={target.dir} onClose={() => dialog.close()} />
      </ServerProvider>
    ))
  }

  const openCustomProvider = async () => {
    const target = activeServerAndDir()

    if (!target) {
      showToast({
        variant: "error",
        title: tr("No connected server", "Nenhum servidor conectado"),
      })

      return
    }

    const { DialogAddCustomProvider } = await import("@/providers/connect/dialog-custom")
    void dialog.show(() => (
      <ServerProvider conn={target.conn}>
        <DialogAddCustomProvider directory={target.dir} onClose={() => dialog.close()} />
      </ServerProvider>
    ))
  }

  const openStatus = async () => {
    const { DialogSystemStatus } = await import("./dialogs/status-dialog")
    void dialog.show(() => <DialogSystemStatus onClose={() => dialog.close()} />)
  }

  const openDesktopControl = async () => {
    const { DialogDesktopControl } = await import("./dialogs/desktop-control-dialog")
    void dialog.show(() => <DialogDesktopControl onClose={() => dialog.close()} />)
  }

  const switchAgent = (agentId: string, enLabel: string, ptLabel: string) => {
    workbench.setAgent(agentId)
    showToast({
      variant: "default",
      title: tr("{{label}} activated (@{{id}})", "{{label}} ativado (@{{id}})", {
        label: tr(enLabel, ptLabel),
        id: agentId,
      }),
    })
  }

  command.register("workbench", () => [
    {
      id: "workbench.sidebar.toggle",
      title: tr("Toggle Sessions Sidebar", "Alternar Sidebar de Sessões"),
      category: "IDE",
      keybind: "mod+b",
      onSelect: () => agentsWindow.toggleLeftSidebar(),
    },
    {
      id: "workbench.bottom.toggle",
      title: tr("Toggle Bottom Panel (Terminal / Logs / Problems)", "Alternar Painel Inferior (Terminal / Logs / Problems)"),
      category: "IDE",
      keybind: "mod+`",
      onSelect: () => workbench.toggleBottom(),
    },
    {
      id: "workbench.aux.toggle",
      title: tr("Toggle Right Workspace Panel", "Alternar Painel Auxiliar Direito"),
      category: "IDE",
      onSelect: () => agentsWindow.toggleAuxOpen(),
    },
    {
      id: "workbench.activity.explorer",
      title: tr("Open Files Panel", "Abrir Painel de Arquivos"),
      category: "IDE",
      keybind: "shift+mod+e",
      slash: "explorer",
      onSelect: () => {
        agentsWindow.setFilesMode("tree")
        agentsWindow.openAuxTab("files")
      },
    },
    {
      id: "workbench.activity.search",
      title: tr("Search in Files", "Buscar nos Arquivos"),
      category: "IDE",
      keybind: "shift+mod+f",
      slash: "search",
      onSelect: () => agentsWindow.openFilesSearch(),
    },
    {
      id: "workbench.activity.git",
      title: tr("Open Git Manager", "Abrir Gerenciador Git"),
      category: "IDE",
      keybind: "shift+mod+g",
      slash: "git",
      onSelect: () => navigate("/git"),
    },
    {
      id: "workbench.aux.browser",
      title: tr("Open Integrated Browser Panel", "Abrir Navegador Integrado"),
      category: "IDE",
      keybind: "shift+mod+b",
      slash: "browser",
      onSelect: () => {
        if (command.options.some((item) => item.id === "browser.open" && !item.disabled)) {
          if (agentsWindow.auxOpen() && agentsWindow.auxActiveTab() === "browser") {
            agentsWindow.setAuxOpen(false)
          }
          command.trigger("browser.open")
          return
        }
        agentsWindow.openAuxTab("browser")
      },
    },
    {
      id: "workbench.automations",
      title: tr("Open Automations", "Abrir Automações"),
      category: "OnethyCode",
      slash: "automations",
      onSelect: () => navigate("/automations"),
    },
    {
      id: "workbench.customizations.overview",
      title: tr("Open Customizations Overview", "Abrir Visão Geral de Customizações"),
      category: "OnethyCode",
      slash: "customizations",
      onSelect: () => navigate("/customizations/overview"),
    },
    {
      id: "workbench.activity.agents",
      title: tr("Manage Agents & Permissions", "Gerenciar Agentes & Permissões"),
      category: tr("Agent", "Agente"),
      slash: "agents",
      onSelect: () => navigate("/customizations/agents"),
    },
    {
      id: "workbench.activity.mcp",
      title: tr("Manage MCP Servers", "Gerenciar Servidores MCP"),
      category: "IDE",
      slash: "mcps",
      onSelect: () => navigate("/customizations/mcp"),
    },
    {
      id: "workbench.activity.skills",
      title: tr("Manage Skills", "Gerenciar Skills"),
      category: "OnethyCode",
      slash: "skills",
      onSelect: () => navigate("/customizations/skills"),
    },
    {
      id: "workbench.customizations.instructions",
      title: tr("Manage Instructions & Memory", "Gerenciar Instruções & Memória"),
      category: "OnethyCode",
      slash: "instructions",
      onSelect: () => navigate("/customizations/instructions"),
    },
    {
      id: "workbench.customizations.canvases",
      title: tr("Open Canvases", "Abrir Canvases"),
      category: "OnethyCode",
      slash: "canvases",
      onSelect: () => navigate("/customizations/canvases"),
    },
    {
      id: "workbench.activity.hooks",
      title: tr("Manage Hooks", "Gerenciar Hooks"),
      category: "OnethyCode",
      slash: "hooks",
      onSelect: () => navigate("/customizations/hooks"),
    },
    {
      id: "workbench.customizations.tools",
      title: tr("Inspect Tools Catalog", "Inspecionar Catálogo de Ferramentas"),
      category: "OnethyCode",
      slash: "tools",
      onSelect: () => navigate("/customizations/tools"),
    },
    {
      id: "workbench.activity.mods",
      title: tr("Manage Plugins & Extensions", "Gerenciar Plugins & Extensões"),
      category: "OnethyCode",
      slash: "plugins",
      onSelect: () => navigate("/customizations/plugins"),
    },
    {
      id: "workbench.customizations.extensions",
      title: tr("Manage Extensions", "Gerenciar Extensões"),
      category: "OnethyCode",
      slash: "extensions",
      onSelect: () => navigate("/customizations/extensions"),
    },
    {
      id: "workbench.bottom.terminal",
      title: tr("Open Integrated Terminal", "Abrir Terminal Integrado"),
      category: "IDE",
      slash: "terminal",
      onSelect: () => agentsWindow.openAuxTab("terminal"),
    },
    {
      id: "workbench.bottom.output",
      title: tr("Open Output Panel", "Abrir Painel Output"),
      category: "IDE",
      slash: "output",
      onSelect: () => workbench.openBottom("output"),
    },
    {
      id: "workbench.bottom.problems",
      title: tr("Open Problems Panel (Diagnostics)", "Abrir Painel Problems (Diagnósticos)"),
      category: "IDE",
      keybind: "shift+mod+m",
      slash: "problems",
      onSelect: () => workbench.openBottom("problems"),
    },
    {
      id: "workbench.bottom.logs",
      title: tr("View Core, Server & Desktop Logs", "Visualizar Logs do Core, Servidor e Desktop"),
      category: tr("System", "Sistema"),
      slash: "logs",
      onSelect: () => agentsWindow.openAuxTab("logs"),
    },
    {
      id: "workbench.bottom.debug",
      title: tr("Open Debug Console & Diagnostics", "Abrir Debug Console & Diagnósticos"),
      category: tr("System", "Sistema"),
      slash: "debug",
      onSelect: () => workbench.openBottom("debug"),
    },
    {
      id: "workbench.layout.chat",
      title: tr("Layout: Chat Focus", "Layout: Foco no Chat"),
      category: tr("View", "Visualização"),
      keybind: "ctrl+alt+1",
      onSelect: () => {
        agentsWindow.setAuxOpen(false)
        workbench.setLayoutMode("chat")
      },
    },
    {
      id: "workbench.layout.split",
      title: tr("Layout: Split Chat + Workspace Panel", "Layout: Split Chat + Painel Auxiliar"),
      category: tr("View", "Visualização"),
      keybind: "ctrl+alt+2",
      onSelect: () => {
        agentsWindow.setAuxOpen(true)
        workbench.setLayoutMode("split")
      },
    },
    {
      id: "workbench.layout.editor",
      title: tr("Layout: Maximize Workspace Panel", "Layout: Maximizar Painel Auxiliar"),
      category: tr("View", "Visualização"),
      keybind: "ctrl+alt+3",
      onSelect: () => {
        agentsWindow.setAuxOpen(true)
        agentsWindow.toggleAuxMaximized()
        workbench.setLayoutMode("editor")
      },
    },
    {
      id: "workbench.status",
      title: tr("View Onethy Code System Status", "Ver Status do Sistema Onethy Code"),
      category: tr("System", "Sistema"),
      slash: "status",
      onSelect: () => void openStatus(),
    },
    {
      id: "workbench.desktop.control",
      title: tr("Manage Desktop Computer Use", "Gerenciar Desktop Computer Use"),
      category: "OnethyCode",
      slash: "desktop",
      onSelect: () => void openDesktopControl(),
    },
    {
      id: "workbench.theme.toggle",
      title:
        theme.mode() === "dark"
          ? tr("Switch to Light Theme (Porcelain)", "Alternar para Tema Claro (Porcelain)")
          : tr("Switch to Dark Theme (Obsidian)", "Alternar para Tema Escuro (Obsidian)"),
      category: tr("View", "Visualização"),
      slash: "themes",
      onSelect: () => {
        const next = theme.mode() === "dark" ? "light" : "dark"
        theme.setColorScheme(next)
        showToast({
          variant: "default",
          title:
            next === "dark"
              ? tr("Dark mode (Obsidian) enabled", "Modo Escuro (Obsidian) ativado")
              : tr("Light mode (Porcelain) enabled", "Modo Claro (Porcelain) ativado"),
        })
      },
    },
    {
      id: "workbench.theme.settings",
      title: tr("Choose Interface Theme", "Escolher Tema da Interface"),
      category: tr("View", "Visualização"),
      onSelect: () => openAppearanceSettings(),
    },
    {
      id: "workbench.service.restart",
      title: tr("Restart Application / Service", "Reiniciar Aplicativo / Serviço"),
      category: tr("System", "Sistema"),
      slash: "restart",
      onSelect: () => void platform.restart(),
    },
    {
      id: "workbench.fusion.tier",
      title: tr("Omni Fusion — Cycle Optimization Tier", "Omni Fusion — Alternar Nível de Otimização (Tier)"),
      category: "OnethyCode",
      slash: "tier",
      onSelect: () => {
        fusion.enable()
        fusion.cycleTier()
        showToast({ variant: "default", title: `Omni Fusion: ${fusion.tierLabel(undefined, locale())}` })
      },
    },
    {
      id: "workbench.fusion.thinking",
      title: tr("Omni Fusion — Toggle Thinking Routing", "Omni Fusion — Alternar Thinking Routing"),
      category: "OnethyCode",
      slash: "thinking",
      onSelect: () => {
        fusion.toggleThinkingRouting()
        showToast({
          variant: "default",
          title: fusion.thinkingRouting()
            ? tr("Thinking Routing enabled", "Thinking Routing ativado")
            : tr("Thinking Routing disabled", "Thinking Routing desativado"),
        })
      },
    },
    {
      id: "memory.bank",
      title: "Persistent Memory Bank",
      description: tr(
        "Manage persistent project and global memory (.omnicode/memory-bank/)",
        "Gerenciar memória persistente do projeto e global (.omnicode/memory-bank/)",
      ),
      category: "OnethyCode",
      slash: "memory",
      onSelect: openMemoryBank,
    },
    {
      id: "provider.custom",
      title: tr("Add Custom Provider", "Adicionar Provedor Personalizado"),
      description: tr(
        "Connect OpenAI-compatible endpoint (Cosmos, LiteLLM, Ollama, vLLM)",
        "Conectar endpoint OpenAI-compatible (Cosmos, LiteLLM, Ollama, vLLM)",
      ),
      category: "OnethyCode",
      slash: "custom-provider",
      onSelect: openCustomProvider,
    },
    {
      id: "workbench.agent.omni",
      title: tr("Activate OnethyCode Orchestrator (@omni)", "Ativar Orquestrador OnethyCode (@omni)"),
      category: "OnethyCode",
      slash: "omni",
      onSelect: () => switchAgent("omni", "OnethyCode Orchestrator", "Orquestrador OnethyCode"),
    },
    {
      id: "workbench.agent.plan",
      title: tr("Activate Plan Mode (@planner)", "Ativar Modo Planejamento (@planner)"),
      category: "OnethyCode",
      slash: "plan",
      onSelect: () => switchAgent("planner", "Plan Mode", "Plan Mode"),
    },
    {
      id: "workbench.agent.architect",
      title: tr("Activate Software Architect (@architect)", "Ativar Especialista Arquiteto (@architect)"),
      category: "OnethyCode",
      slash: "architect",
      onSelect: () => switchAgent("architect", "Architect", "Arquiteto"),
    },
    {
      id: "workbench.agent.coder",
      title: tr("Activate Coder Specialist (@coder)", "Ativar Especialista Coder (@coder)"),
      category: "OnethyCode",
      slash: "coder",
      onSelect: () => switchAgent("coder", "Coder", "Coder"),
    },
    {
      id: "workbench.agent.reviewer",
      title: tr("Activate Code Reviewer (@reviewer)", "Ativar Especialista Code Reviewer (@reviewer)"),
      category: "OnethyCode",
      slash: "reviewer",
      onSelect: () => switchAgent("reviewer", "Reviewer", "Reviewer"),
    },
    {
      id: "workbench.agent.librarian",
      title: tr("Activate Librarian Specialist (@librarian)", "Ativar Especialista Librarian (@librarian)"),
      category: "OnethyCode",
      slash: "librarian",
      onSelect: () => switchAgent("librarian", "Librarian", "Librarian"),
    },
    ...(platform.platform === "desktop"
      ? [
          {
            id: "workbench.ssh.open",
            title: tr("Connect to SSH Host…", "Conectar a Host SSH…"),
            category: "SSH",
            onSelect: () => void command.trigger("ssh.add"),
          },
          ...(platform.windowRemote?.kind === "ssh"
            ? [
                {
                  id: "workbench.ssh.switchLocal",
                  title: tr("Switch to This Computer", "Voltar para Este Computador"),
                  category: "SSH",
                  onSelect: () => void platform.switchToLocalWindow?.(),
                },
                {
                  id: "workbench.ssh.stopServer",
                  title: tr("Stop SSH Server…", "Parar Servidor SSH…"),
                  category: "SSH",
                  onSelect: () => {
                    const serverId = platform.windowRemote?.serverId

                    if (!serverId) return
                    window.dispatchEvent(new CustomEvent("onethy:ssh-stop-server", { detail: { serverId } }))
                  },
                },
              ]
            : []),
        ]
      : []),
  ])
}
