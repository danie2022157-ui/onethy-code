import { useNavigate } from "@solidjs/router"
import { onCleanup, onMount, Show, startTransition, Suspense, type ParentProps } from "solid-js"
import { createMediaQuery } from "@solid-primitives/media"
import { useDialog } from "@opencode/ui/context/dialog"
import { Titlebar } from "@/shell/titlebar/titlebar"
import { ToastRegion } from "@/shell/notifications/toast"
import { UploadToastHost } from "@/composer/attachments/uploads"
import { useSettingsCommand } from "@/settings/command"
import { useSettingsSurface } from "@/settings/surface"
import { useSettings } from "@/settings/model"
import { PluginServerCover } from "@/runtime/plugin/server-shell"
import { PluginSlot } from "@/runtime/plugin/render"
import { COMMAND_SEARCH_ID, useCommand } from "@/shell/commands/command"
import { useLanguage } from "@/runtime/i18n/language"
import { useGlobal } from "@/runtime/server/runtime"
import { useServers } from "@/runtime/server/registry"
import { useTabs } from "@/shell/tabs/tabs"
import { useWorkbench, WorkbenchProvider } from "@/workbench/state"
import { WorkbenchBottomPanel } from "@/workbench/bottom-panel"
import { useWorkbenchCommands } from "@/workbench/commands"
import { AgentsWindowProvider, useAgentsWindow } from "@/agents-window/state"
import { AgentsTitleBar } from "@/agents-window/title-bar"
import { AgentsSidebar } from "@/agents-window/sidebar"
import { AgentsAuxPanel, AgentsQuickRail } from "@/agents-window/aux-panel"
import "@/workbench/workbench.css"
import "@/agents-window/agents-window.css"

export const sidebarToggleCommand = { id: "sidebar.toggle", keybind: "mod+b" }

export default function Layout(props: ParentProps) {
  return (
    <WorkbenchProvider>
      <AgentsWindowProvider>
        <ShellContent>{props.children}</ShellContent>
      </AgentsWindowProvider>
    </WorkbenchProvider>
  )
}

function ShellContent(props: ParentProps) {
  useWorkbenchCommands()
  useSettingsCommand()
  const settings = useSettingsSurface()
  const navigate = useNavigate()
  const preferences = useSettings()
  const command = useCommand()
  const language = useLanguage()
  const dialog = useDialog()
  const global = useGlobal()
  const servers = useServers()
  const tabs = useTabs()
  const workbench = useWorkbench()
  const agentsWindow = useAgentsWindow()
  const mobile = createMediaQuery("(max-width: 767px)")

  onMount(() => {
    const unregister = workbench.registerAuxHandlers({
      openFile: (path, line) => agentsWindow.openAuxFile(path, line),
      openDiff: () => navigate("/git"),
    })
    onCleanup(unregister)
  })

  // Every surface has a palette: routes with their own register under the same key, and the newest wins.
  command.register("palette", () => [
    {
      id: "command.palette",
      title: language.t("command.palette"),
      hidden: true,
      onSelect: async () => {
        const conn = servers.visible.find((item) => servers.current(item)) ?? servers.visible[0]

        if (!conn) return
        const { HomeCommandPalette } = await import("@/home/start/command-palette")
        void dialog.show(() => (
          <HomeCommandPalette
            server={conn}
            onSelectSession={(entry) => {
              if (!entry.sessionID || !entry.directory || !entry.server) return
              const sessionID = entry.sessionID
              const server = entry.server
              global.ensureServerCtx(conn).projects.touch(entry.project?.worktree ?? entry.directory)
              void startTransition(() => {
                tabs.select(tabs.addSessionTab({ server, sessionId: sessionID }))
              })
            }}
          />
        ))
      },
    },
  ])

  command.register("commands", () => [
    {
      id: COMMAND_SEARCH_ID,
      title: language.t("command.commands.search"),
      category: language.t("command.category.view"),
      onSelect: async () => {
        const { DialogCommandSearch } = await import("@/shell/commands/command-search")
        void dialog.show(() => <DialogCommandSearch />)
      },
    },
  ])

  const bottomTitlebar = () => mobile() && preferences.general.mobileTitlebarPosition() === "bottom"

  return (
    <div
      class="relative flex flex-1 min-h-0 min-w-0 flex-col bg-v2-background-bg-deep select-none [&_input]:select-text [&_textarea]:select-text [&_[contenteditable]]:select-text"
      style={{
        "--shell-inline-inset": "0px",
        "--shell-top-inset": "0px",
        "--shell-bottom-inset": bottomTitlebar()
          ? "8px"
          : "max(0px, var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))",
      }}
    >
      <Show when={!mobile()} fallback={<Titlebar />}>
        <AgentsTitleBar />
      </Show>

      <div class="relative flex flex-1 min-h-0 min-w-0 flex-row overflow-hidden">
        <Show when={!mobile()}>
          <AgentsSidebar />
        </Show>

        {/* Center Main Canvas + Floating Quick-Rail + Optional Bottom Panel */}
        <div
          data-slot="agents-main-surface"
          class="relative flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden"
        >
          <main
            class="relative flex flex-1 min-h-0 min-w-0 flex-col items-stretch overflow-x-hidden contain-content"
            style={{
              "padding-top": bottomTitlebar() ? "env(safe-area-inset-top, 0px)" : "0px",
              "padding-bottom":
                bottomTitlebar() || settings.active()
                  ? "0px"
                  : "var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))",
              "--settings-bottom-inset": bottomTitlebar()
                ? "40px"
                : "var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))",
            }}
          >
            <PluginServerCover>
              <Suspense>{props.children}</Suspense>
            </PluginServerCover>
          </main>

          <Show when={!mobile()}>
            <AgentsQuickRail />
            <WorkbenchBottomPanel />
          </Show>
        </div>

        <Show when={!mobile()}>
          <AgentsAuxPanel />
        </Show>
      </div>

      <PluginSlot at="window.bottom" input={{}} />
      <ToastRegion />
      <UploadToastHost />
    </div>
  )
}
