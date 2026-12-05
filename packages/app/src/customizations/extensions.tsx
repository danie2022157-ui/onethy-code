import { batch, createEffect, createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { PluginInfo } from "@opencode/client/promise"
import type { Installed } from "@opencode/plugin/gui/host"
import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { usePlatform } from "@/runtime/platform/platform"
import { useSettingsDialog } from "@/settings/command"
import { showToast } from "@/shell/notifications/toast"
import { ExtensionsBlocksIcon } from "@/workbench/icons"
import { useWorkbench } from "@/workbench/state"
import { ManagementPageShell } from "./page-shell"

type ExtensionFilter = "all" | "enabled" | "disabled" | "updates"

export function CustomizationsExtensionsView() {
  const workbench = useWorkbench()
  const platform = usePlatform()
  const openSettings = useSettingsDialog()
  const { tr } = useOnethyI18n()

  const [state, setState] = createStore<{
    query: string
    filter: ExtensionFilter
    guiPlugins: readonly Installed[]
    serverPlugins: readonly PluginInfo[]
    loading: boolean
    checking: boolean
    busyKey: string | undefined
  }>({
    query: "",
    filter: "all",
    guiPlugins: [],
    serverPlugins: [],
    loading: false,
    checking: false,
    busyKey: undefined,
  })

  const loadAll = async () => {
    const ctx = workbench.activeServerCtx()
    setState("loading", true)
    const loc = ctx ? (workbench.activeLocation() ?? ctx.data.location.default()) : undefined

    const [gui, srv] = await Promise.all([
      platform.plugins?.manager ? platform.plugins.manager.list().catch(() => [] as Installed[]) : Promise.resolve([]),
      ctx ? ctx.sdk.api.plugin.list({ location: loc }).then((r) => r.data).catch(() => [] as PluginInfo[]) : Promise.resolve([]),
    ])

    batch(() => {
      setState("guiPlugins", gui)
      setState("serverPlugins", srv)
      setState("loading", false)
    })
  }

  createEffect(() => {
    void workbench.activeServerCtx()
    void loadAll()
  })

  const outdatedTargets = createMemo(() =>
    state.serverPlugins
      .filter((p) => p.source.type === "package" && Boolean(p.source.outdated))
      .map((p) => (p.source.type === "package" ? p.source.target : ""))
      .filter(Boolean),
  )

  const updateAll = async () => {
    const ctx = workbench.activeServerCtx()
    const targets = outdatedTargets()

    if (!ctx || targets.length === 0) return
    setState("checking", true)
    const loc = workbench.activeLocation() ?? ctx.data.location.default()

    await ctx.sdk.api.plugin
      .update({ location: loc, targets })
      .then(() => showToast({ variant: "success", title: tr("Extensions updated", "Extensões atualizadas") }))
      .catch((err) =>
        showToast({
          variant: "error",
          title: tr("Update failed", "Falha ao atualizar"),
          description: err instanceof Error ? err.message : String(err),
        }),
      )

    setState("checking", false)
    void loadAll()
  }

  const checkUpdates = async () => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return
    setState("checking", true)
    const loc = workbench.activeLocation() ?? ctx.data.location.default()

    await ctx.sdk.api.plugin
      .check({ location: loc })
      .then((res) => {
        setState("serverPlugins", res.data)
        showToast({ variant: "success", title: tr("Checked for extension updates", "Verificação de atualizações concluída") })
      })
      .catch(() => undefined)

    setState("checking", false)
  }

  const toggleGui = async (plugin: Installed) => {
    const manager = platform.plugins?.manager

    if (!manager || state.busyKey) return
    setState("busyKey", plugin.id)
    await (plugin.enabled ? manager.disable(plugin.id) : manager.enable(plugin.id)).catch(() => undefined)
    setState("busyKey", undefined)
    void loadAll()
  }

  const filteredGui = createMemo(() => {
    const q = state.query.trim().toLowerCase()

    return state.guiPlugins.filter((item) => {
      if (state.filter === "enabled" && !item.enabled) return false
      if (state.filter === "disabled" && item.enabled) return false
      if (state.filter === "updates") return false
      if (!q) return true

      return item.id.toLowerCase().includes(q)
    })
  })

  const filteredServer = createMemo(() => {
    const q = state.query.trim().toLowerCase()

    return state.serverPlugins.filter((item) => {
      if (state.filter === "enabled" && item.state.status !== "active") return false
      if (state.filter === "disabled" && item.state.status === "active") return false
      if (state.filter === "updates" && !(item.source.type === "package" && item.source.outdated)) return false
      if (!q) return true

      const label =
        item.id ||
        (item.source.type === "package"
          ? item.source.target
          : item.source.type === "local"
            ? item.source.path
            : item.source.type)

      return label.toLowerCase().includes(q)
    })
  })

  return (
    <ManagementPageShell
      title={tr("Extensions", "Extensões")}
      subtitle={tr(
        "Enable, disable, update, and configure installed OnethyCode GUI and runtime extensions.",
        "Ative, desative, atualize e configure extensões GUI e pacotes de runtime do OnethyCode.",
      )}
      icon={<ExtensionsBlocksIcon size={18} />}
      badge={`${state.guiPlugins.length + state.serverPlugins.length}`}
      actions={
        <>
          <Show when={outdatedTargets().length > 0}>
            <Button variant="contrast" size="normal" disabled={state.checking} onClick={() => void updateAll()}>
              {tr("Update All ({{count}})", "Atualizar Todas ({{count}})", { count: outdatedTargets().length })}
            </Button>
          </Show>
          <Button variant="ghost-muted" size="normal" disabled={state.checking} onClick={() => void checkUpdates()}>
            {state.checking ? tr("Checking...", "Verificando...") : tr("Check Updates", "Verificar Atualizações")}
          </Button>
          <Button variant="ghost-muted" size="normal" onClick={() => openSettings()}>
            {tr("Configure", "Configurar")}
          </Button>
        </>
      }
      toolbar={
        <>
          <input
            type="search"
            value={state.query}
            onInput={(e) => setState("query", e.currentTarget.value)}
            placeholder={tr("Search installed extensions...", "Pesquisar extensões instaladas...")}
            class="h-8 w-full max-w-[320px] rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 text-[12px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
          />
          <div class="flex items-center gap-1">
            <For
              each={[
                { id: "all" as const, label: tr("All", "Todas") },
                { id: "enabled" as const, label: tr("Active", "Ativas") },
                { id: "disabled" as const, label: tr("Disabled / Failed", "Desativadas") },
                { id: "updates" as const, label: tr("Updates", "Atualizações") },
              ]}
            >
              {(tab) => (
                <button
                  type="button"
                  class="rounded-md px-2.5 py-1 text-[11.5px] font-medium"
                  classList={{
                    "bg-v2-background-bg-layer-02 text-v2-text-text-base": state.filter === tab.id,
                    "text-v2-text-text-muted hover:text-v2-text-text-base": state.filter !== tab.id,
                  }}
                  onClick={() => setState("filter", tab.id)}
                >
                  {tab.label}
                </button>
              )}
            </For>
          </div>
        </>
      }
    >
      <Show when={state.loading}>
        <div class="flex items-center gap-2 py-8 text-[12.5px] text-v2-text-text-muted">
          <Loader class="size-4" />
          <span>{tr("Loading extensions...", "Carregando extensões...")}</span>
        </div>
      </Show>

      <Show when={!state.loading}>
        <Show when={filteredGui().length > 0}>
          <section class="flex flex-col gap-2">
            <h2 class="text-[12.5px] font-semibold text-v2-text-text-muted">
              {tr("UI Extensions", "Extensões de Interface")} ({filteredGui().length})
            </h2>
            <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              <For each={filteredGui()}>
                {(ext) => (
                  <div data-slot="agents-mgmt-card" class="flex items-center justify-between gap-3 p-3.5">
                    <div class="min-w-0">
                      <div class="flex items-center gap-2">
                        <span class="truncate text-[13px] font-semibold text-v2-text-text-base">{ext.id}</span>
                        <span data-slot="agents-badge" data-tone={ext.enabled ? "success" : undefined}>
                          {ext.enabled ? tr("Enabled", "Ativa") : tr("Disabled", "Desativada")}
                        </span>
                        <Show when={ext.builtin}>
                          <span data-slot="agents-badge">builtin</span>
                        </Show>
                      </div>
                      <Show when={ext.error}>
                        <div class="mt-0.5 text-[11px] text-v2-state-fg-danger">{ext.error}</div>
                      </Show>
                    </div>
                    <Button
                      variant={ext.enabled ? "ghost-muted" : "contrast"}
                      size="small"
                      disabled={state.busyKey === ext.id}
                      onClick={() => void toggleGui(ext)}
                    >
                      {ext.enabled ? tr("Disable", "Desativar") : tr("Enable", "Ativar")}
                    </Button>
                  </div>
                )}
              </For>
            </div>
          </section>
        </Show>

        <section class="flex flex-col gap-2">
          <h2 class="text-[12.5px] font-semibold text-v2-text-text-muted">
            {tr("Runtime Package Extensions", "Extensões de Pacote / Runtime")} ({filteredServer().length})
          </h2>
          <Show
            when={filteredServer().length > 0}
            fallback={
              <div data-slot="agents-mgmt-card" class="p-6 text-center text-[12px] text-v2-text-text-muted">
                {tr("No extensions match this filter.", "Nenhuma extensão corresponde ao filtro atual.")}
              </div>
            }
          >
            <div class="flex flex-col gap-2">
              <For each={filteredServer()}>
                {(pkg) => {
                  const title =
                    pkg.id ||
                    (pkg.source.type === "package"
                      ? pkg.source.target
                      : pkg.source.type === "local"
                        ? pkg.source.path
                        : pkg.source.type)

                  return (
                    <div data-slot="agents-mgmt-card" class="flex flex-wrap items-center justify-between gap-2 p-3.5">
                      <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-2">
                          <span class="truncate text-[13px] font-semibold text-v2-text-text-base">{title}</span>
                          <span
                            data-slot="agents-badge"
                            data-tone={pkg.state.status === "active" ? "success" : "danger"}
                          >
                            {pkg.state.status}
                          </span>
                          <span data-slot="agents-badge">{pkg.source.type}</span>
                          <Show when={pkg.source.type === "package" && pkg.source.version}>
                            <span class="font-mono text-[11px] text-v2-text-text-faint">
                              v{pkg.source.type === "package" ? pkg.source.version : ""}
                            </span>
                          </Show>
                        </div>
                      </div>
                    </div>
                  )
                }}
              </For>
            </div>
          </Show>
        </section>
      </Show>
    </ManagementPageShell>
  )
}
