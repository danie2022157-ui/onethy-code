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
import { useWorkbench } from "@/workbench/state"
import { PluginPuzzleIcon } from "@/agents-window/icons"
import { ManagementPageShell } from "./page-shell"

export function CustomizationsPluginsView() {
  const workbench = useWorkbench()
  const platform = usePlatform()
  const openSettings = useSettingsDialog()
  const { tr } = useOnethyI18n()

  const [state, setState] = createStore<{
    serverPlugins: readonly PluginInfo[]
    guiPlugins: readonly Installed[]
    query: string
    loading: boolean
    checking: boolean
    busyKey: string | undefined
    error: string | undefined
  }>({
    serverPlugins: [],
    guiPlugins: [],
    query: "",
    loading: false,
    checking: false,
    busyKey: undefined,
    error: undefined,
  })

  let gen = 0

  const loadAll = async () => {
    const ctx = workbench.activeServerCtx()
    const requestGen = ++gen

    batch(() => {
      setState("loading", true)
      setState("error", undefined)
    })

    const loc = ctx ? (workbench.activeLocation() ?? ctx.data.location.default()) : undefined

    const [serverRes, guiRes] = await Promise.all([
      ctx
        ? ctx.sdk.api.plugin
            .list({ location: loc })
            .then((res) => ({ ok: true as const, data: res.data }))
            .catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }))
        : Promise.resolve({ ok: true as const, data: [] as PluginInfo[] }),
      platform.plugins?.manager
        ? platform.plugins.manager
            .list()
            .then((list) => list)
            .catch(() => [] as Installed[])
        : Promise.resolve([] as Installed[]),
    ])

    if (requestGen !== gen) return

    batch(() => {
      setState("loading", false)
      setState("guiPlugins", guiRes)

      if (!serverRes.ok) {
        setState("error", serverRes.error)

        return
      }

      setState("serverPlugins", serverRes.data)
    })
  }

  createEffect(() => {
    void workbench.activeServerCtx()
    void workbench.activeDirectory()
    void loadAll()
  })

  const checkUpdates = async () => {
    const ctx = workbench.activeServerCtx()

    if (!ctx || state.checking) return
    setState("checking", true)
    const loc = workbench.activeLocation() ?? ctx.data.location.default()

    const res = await ctx.sdk.api.plugin
      .check({ location: loc })
      .then((out) => ({ ok: true as const, data: out.data }))
      .catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }))

    setState("checking", false)

    if (!res.ok) {
      showToast({ variant: "error", title: tr("Failed to check updates", "Falha ao verificar atualizações"), description: res.error })

      return
    }

    setState("serverPlugins", res.data)
    showToast({ variant: "success", title: tr("Plugin registry checked", "Registro de plugins verificado") })
  }

  const updateTarget = async (target: string) => {
    const ctx = workbench.activeServerCtx()

    if (!ctx || state.busyKey) return
    setState("busyKey", target)
    const loc = workbench.activeLocation() ?? ctx.data.location.default()

    const ok = await ctx.sdk.api.plugin
      .update({ location: loc, targets: [target] })
      .then(() => true)
      .catch((err) => {
        showToast({ variant: "error", title: tr("Update failed", "Falha na atualização"), description: err instanceof Error ? err.message : String(err) })

        return false
      })

    setState("busyKey", undefined)

    if (!ok) return
    showToast({ variant: "success", title: tr("Updated {{target}}", "Atualizado: {{target}}", { target }) })
    void loadAll()
  }

  const toggleGuiPlugin = async (plugin: Installed) => {
    const manager = platform.plugins?.manager

    if (!manager || state.busyKey) return
    setState("busyKey", plugin.id)

    const ok = await (plugin.enabled ? manager.disable(plugin.id) : manager.enable(plugin.id))
      .then(() => true)
      .catch((err) => {
        showToast({ variant: "error", title: tr("Failed to toggle plugin", "Falha ao alternar plugin"), description: err instanceof Error ? err.message : String(err) })

        return false
      })

    setState("busyKey", undefined)
    if (ok) void loadAll()
  }

  const reloadGuiPlugin = async (plugin: Installed) => {
    const manager = platform.plugins?.manager

    if (!manager || state.busyKey) return
    setState("busyKey", plugin.id)
    await manager.reload(plugin.id).catch(() => undefined)
    setState("busyKey", undefined)
    void loadAll()
  }

  const filteredGui = createMemo(() => {
    const q = state.query.trim().toLowerCase()

    if (!q) return state.guiPlugins

    return state.guiPlugins.filter((item) => item.id.toLowerCase().includes(q))
  })

  const filteredServer = createMemo(() => {
    const q = state.query.trim().toLowerCase()

    if (!q) return state.serverPlugins

    return state.serverPlugins.filter((item) => {
      const id = (item.id ?? "").toLowerCase()
      const src =
        item.source.type === "package"
          ? item.source.target.toLowerCase()
          : item.source.type === "local"
            ? item.source.path.toLowerCase()
            : item.source.type

      return id.includes(q) || src.includes(q)
    })
  })

  return (
    <ManagementPageShell
      title={tr("Plugins", "Plugins")}
      subtitle={tr(
        "Manage server runtime plugins and desktop GUI plugins, inspect declared capabilities, and check for updates.",
        "Gerencie plugins de runtime do servidor e plugins GUI desktop, inspecione capacidades e verifique atualizações.",
      )}
      icon={<PluginPuzzleIcon size={18} />}
      badge={`${state.serverPlugins.length + state.guiPlugins.length}`}
      actions={
        <>
          <Button variant="ghost-muted" size="normal" disabled={state.checking} onClick={() => void checkUpdates()}>
            {state.checking ? tr("Checking...", "Verificando...") : tr("Check Updates", "Verificar Atualizações")}
          </Button>
          <Button variant="ghost-muted" size="normal" onClick={() => openSettings()}>
            {tr("Plugin Settings", "Configurações")}
          </Button>
        </>
      }
      toolbar={
        <input
          type="search"
          value={state.query}
          onInput={(e) => setState("query", e.currentTarget.value)}
          placeholder={tr("Filter installed plugins...", "Filtrar plugins instalados...")}
          class="h-8 w-full max-w-[360px] rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 text-[12px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
        />
      }
    >
      <Show when={state.error}>
        {(err) => (
          <div class="rounded-lg border border-v2-state-border-danger bg-v2-state-bg-danger p-3 text-[12px] text-v2-state-fg-danger">
            {err()}
          </div>
        )}
      </Show>

      <Show
        when={!state.loading}
        fallback={
          <div class="flex items-center gap-2 py-8 text-[12.5px] text-v2-text-text-muted">
            <Loader class="size-4" />
            <span>{tr("Loading plugins...", "Carregando plugins...")}</span>
          </div>
        }
      >
        {/* Desktop GUI Plugins */}
        <Show when={filteredGui().length > 0}>
          <section class="flex flex-col gap-2">
            <h2 class="text-[12.5px] font-semibold text-v2-text-text-muted">
              {tr("Desktop GUI Plugins", "Plugins GUI Desktop")} ({filteredGui().length})
            </h2>
            <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              <For each={filteredGui()}>
                {(plugin) => (
                  <div data-slot="agents-mgmt-card" class="flex flex-col gap-2.5 p-3.5">
                    <div class="flex items-start justify-between gap-2">
                      <div class="min-w-0">
                        <div class="flex items-center gap-2">
                          <span class="truncate text-[13px] font-semibold text-v2-text-text-base">{plugin.id}</span>
                          <span data-slot="agents-badge" data-tone={plugin.enabled ? "success" : undefined}>
                            {plugin.enabled ? tr("Active", "Ativo") : tr("Disabled", "Desativado")}
                          </span>
                          <Show when={plugin.builtin}>
                            <span data-slot="agents-badge">builtin</span>
                          </Show>
                        </div>
                        <Show when={plugin.error}>
                          <div class="mt-0.5 text-[11px] text-v2-state-fg-danger">{plugin.error}</div>
                        </Show>
                      </div>
                      <div class="flex shrink-0 items-center gap-1">
                        <Button
                          variant="ghost-muted"
                          size="small"
                          disabled={state.busyKey === plugin.id}
                          onClick={() => void reloadGuiPlugin(plugin)}
                        >
                          {tr("Reload", "Recarregar")}
                        </Button>
                        <Button
                          variant={plugin.enabled ? "ghost-muted" : "contrast"}
                          size="small"
                          disabled={state.busyKey === plugin.id}
                          onClick={() => void toggleGuiPlugin(plugin)}
                        >
                          {plugin.enabled ? tr("Disable", "Desativar") : tr("Enable", "Ativar")}
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </section>
        </Show>

        {/* Server Runtime Plugins */}
        <section class="flex flex-col gap-2">
          <h2 class="text-[12.5px] font-semibold text-v2-text-text-muted">
            {tr("Server Runtime Plugins", "Plugins do Servidor")} ({filteredServer().length})
          </h2>
          <Show
            when={filteredServer().length > 0}
            fallback={
              <div data-slot="agents-mgmt-card" class="p-6 text-center text-[12px] text-v2-text-text-muted">
                {tr("No server plugins reported for this workspace.", "Nenhum plugin de servidor reportado neste workspace.")}
              </div>
            }
          >
            <div class="flex flex-col gap-2">
              <For each={filteredServer()}>
                {(plugin) => {
                  const label = () =>
                    plugin.id ||
                    (plugin.source.type === "package"
                      ? plugin.source.target
                      : plugin.source.type === "local"
                        ? plugin.source.path
                        : plugin.source.type)

                  const pkgTarget = () => (plugin.source.type === "package" ? plugin.source.target : undefined)
                  const outdated = () => plugin.source.type === "package" && Boolean(plugin.source.outdated)

                  return (
                    <div data-slot="agents-mgmt-card" class="flex flex-wrap items-center justify-between gap-3 p-3.5">
                      <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-center gap-2">
                          <span class="truncate text-[13px] font-semibold text-v2-text-text-base">{label()}</span>
                          <span
                            data-slot="agents-badge"
                            data-tone={plugin.state.status === "active" ? "success" : "danger"}
                          >
                            {plugin.state.status}
                          </span>
                          <span data-slot="agents-badge">{plugin.source.type}</span>
                          <Show when={plugin.features.server}>
                            <span data-slot="agents-badge" data-tone="info">server</span>
                          </Show>
                          <Show when={plugin.features.gui}>
                            <span data-slot="agents-badge" data-tone="accent">gui</span>
                          </Show>
                          <Show when={plugin.features.rpc}>
                            <span data-slot="agents-badge">rpc</span>
                          </Show>
                        </div>

                        <Show when={plugin.state.status === "failed"}>
                          <div class="mt-1.5 text-[11.5px] text-v2-state-fg-danger">
                            {plugin.state.status === "failed" ? plugin.state.error : ""}
                          </div>
                        </Show>
                      </div>

                      <Show when={pkgTarget()}>
                        {(target) => (
                          <Button
                            variant={outdated() ? "contrast" : "ghost-muted"}
                            size="small"
                            disabled={state.busyKey === target()}
                            onClick={() => void updateTarget(target())}
                          >
                            {outdated() ? tr("Update Available", "Atualizar") : tr("Reinstall / Update", "Atualizar")}
                          </Button>
                        )}
                      </Show>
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
