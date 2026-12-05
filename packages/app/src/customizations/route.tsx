import { Match, Switch } from "solid-js"
import { useParams } from "@solidjs/router"
import { isCustomizationSection } from "@/agents-window/state"
import { CustomizationsOverviewView } from "./overview"
import { CustomizationsPluginsView } from "./plugins"
import { CustomizationsMcpView } from "./mcp"
import { CustomizationsSkillsView } from "./skills"
import { CustomizationsInstructionsView } from "./instructions"
import { CustomizationsCanvasesView } from "./canvases"
import { CustomizationsAgentsView } from "./agents"
import { CustomizationsHooksView } from "./hooks"
import { CustomizationsToolsView } from "./tools"
import { CustomizationsExtensionsView } from "./extensions"

export function CustomizationsRoute() {
  const params = useParams<{ section?: string }>()
  const section = () => (isCustomizationSection(params.section) ? params.section : "overview")

  return (
    <Switch fallback={<CustomizationsOverviewView />}>
      <Match when={section() === "overview"}>
        <CustomizationsOverviewView />
      </Match>
      <Match when={section() === "plugins"}>
        <CustomizationsPluginsView />
      </Match>
      <Match when={section() === "mcp"}>
        <CustomizationsMcpView />
      </Match>
      <Match when={section() === "skills"}>
        <CustomizationsSkillsView />
      </Match>
      <Match when={section() === "instructions"}>
        <CustomizationsInstructionsView />
      </Match>
      <Match when={section() === "canvases"}>
        <CustomizationsCanvasesView />
      </Match>
      <Match when={section() === "agents"}>
        <CustomizationsAgentsView />
      </Match>
      <Match when={section() === "hooks"}>
        <CustomizationsHooksView />
      </Match>
      <Match when={section() === "tools"}>
        <CustomizationsToolsView />
      </Match>
      <Match when={section() === "extensions"}>
        <CustomizationsExtensionsView />
      </Match>
    </Switch>
  )
}
