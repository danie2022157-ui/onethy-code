import { batch, createEffect, createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { McpResource, McpServer } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { usePlatform } from "@/runtime/platform/platform"
import { showToast } from "@/shell/notifications/toast"
import { McpPlugIcon } from "@/workbench/icons"
import { useWorkbench } from "@/workbench/state"
import { PlusSmallIcon } from "@/agents-window/icons"
import { useAgentsWindow } from "@/agents-window/state"
import { ManagementPageShell } from "./page-shell"

const NATIVE_BROWSER_MCP = "onethy-playwright"

const NATIVE_BROWSER_TOOL_COUNT = 22

export function CustomizationsMcpView() {
  const workbench = useWorkbench()
  const agentsWindow = useAgentsWindow()
  const platform = usePlatform()
  const { tr } = useOnethyI18n()

  const [state, setState] = createStore<{
    query: string
    loading: boolean
    busyServer: string | undefined
    resources: readonly McpResource[]
    showAdd: boolean
    addMode: "local" | "remote"
    addName: string
    addCommand: string
    addUrl: string
    adding: boolean
  }>({
    query: "",
    loading: false,
    busyServer: undefined,
    resources: [],
    showAdd: false,
    addMode: "remote",
    addName: "",
    addCommand: "",
    addUrl: "",
    adding: false,
  })

  const location = createMemo(() => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return undefined

    return workbench.activeLocation() ?? ctx.data.location.default()
  })

  const isDesktop = () => platform.platform === "desktop"

  const servers = createMemo<readonly McpServer[]>(() => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return []

    const list = ctx.data.location.mcp.server.list(loc) ?? []

    if (!isDesktop()) return list

    return list.filter((item) => !(item.name === NATIVE_BROWSER_MCP && item.status.status === "disabled"))
  })

  const showNativeBrowserMcp = createMemo(() => {
    if (!isDesktop()) return false
    const q = state.query.trim().toLowerCase()

    if (!q) return true

    return [
      NATIVE_BROWSER_MCP,
      "playwright",
      "browser",
      "navegador",
      "nativo",
      "native",
      "sempre ativo",
      "always active",
      "connected",
    ].some((token) => token.includes(q))
  })

  const refresh = async () => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return
    setState("loading", true)
    ctx.data.location.mcp.server.invalidate(loc)

    await Promise.all([
      ctx.data.location.mcp.server.sync(loc).catch(() => undefined),
      ctx.sdk.api.mcp.resource
        .catalog({ location: loc })
        .then((res) => setState("resources", res.data.resources))
        .catch(() => setState("resources", [])),
    ])

    setState("loading", false)
  }

  createEffect(() => {
    void location()
    void refresh()
  })

  const filteredServers = createMemo(() => {
    const q = state.query.trim().toLowerCase()

    if (!q) return servers()

    return servers().filter((item) => item.name.toLowerCase().includes(q) || item.status.status.toLowerCase().includes(q))
  })

  const connectOrDisconnect = async (server: McpServer) => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc || state.busyServer) return
    setState("busyServer", server.name)

    const enabled = server.status.status === "connected" || server.status.status === "standby"

    const ok = await (async () => {
      if (enabled) {
        await ctx.sdk.api.experimental.mcp.disconnect({ location: loc, server: server.name })

        return true
      }

      if (server.status.status === "needs_auth" && server.integrationID) {
        const integration = await ctx.sdk.api.integration.get({ integrationID: server.integrationID, location: loc })
        const method = integration.data?.methods.find((item) => item.type === "oauth" && !item.form?.length)

        if (!method || method.type !== "oauth") {
          throw new Error(tr("Server requires interactive login in Settings", "Servidor requer login interativo em Configurações"))
        }

        const attempt = await ctx.sdk.api.integration.oauth.connect({
          integrationID: server.integrationID,
          methodID: method.id,
          location: loc,
        })
        platform.openExternal(attempt.data.url)

        return true
      }

      await ctx.sdk.api.experimental.mcp.connect({ location: loc, server: server.name })
      ctx.data.location.mcp.server.invalidate(loc)
      await ctx.data.location.mcp.server.sync(loc)
      const current = ctx.data.location.mcp.server.list(loc)?.find((item) => item.name === server.name)

      if (current?.status.status === "needs_auth" && current.integrationID) {
        const integration = await ctx.sdk.api.integration.get({ integrationID: current.integrationID, location: loc })
        const method = integration.data?.methods.find((item) => item.type === "oauth" && !item.form?.length)

        if (method && method.type === "oauth") {
          const attempt = await ctx.sdk.api.integration.oauth.connect({
            integrationID: current.integrationID,
            methodID: method.id,
            location: loc,
          })
          platform.openExternal(attempt.data.url)
        }
      }

      return true
    })().catch((err) => {
      showToast({
        variant: "error",
        title: tr("MCP operation failed", "Falha na operação MCP"),
        description: err instanceof Error ? err.message : String(err),
      })

      return false
    })

    setState("busyServer", undefined)

    if (!ok) return
    await refresh()
  }

  const removeServer = async (server: McpServer) => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc || state.busyServer) return
    setState("busyServer", server.name)

    const ok = await ctx.sdk.api.experimental.mcp
      .remove({ location: loc, server: server.name })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to remove MCP server", "Falha ao remover servidor MCP"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("busyServer", undefined)

    if (!ok) return
    showToast({ variant: "default", title: tr("MCP server removed", "Servidor MCP removido"), description: server.name })
    await refresh()
  }

  const addServer = async (event: SubmitEvent) => {
    event.preventDefault()
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc || state.adding) return
    const name = state.addName.trim()

    if (!name) return

    const config =
      state.addMode === "remote"
        ? { type: "remote" as const, url: state.addUrl.trim(), enabled: true }
        : {
            type: "local" as const,
            command: state.addCommand
              .trim()
              .split(/\s+/)
              .filter(Boolean),
            enabled: true,
          }

    setState("adding", true)

    const ok = await ctx.sdk.api.experimental.mcp
      .add({ location: loc, server: name, config })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to add MCP server", "Falha ao adicionar servidor MCP"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("adding", false)

    if (!ok) return
    batch(() => {
      setState("showAdd", false)
      setState("addName", "")
      setState("addCommand", "")
      setState("addUrl", "")
    })
    showToast({ variant: "success", title: tr("MCP server added", "Servidor MCP adicionado"), description: name })
    await refresh()
  }

  const statusTone = (status: McpServer["status"]["status"]) => {
    if (status === "connected") return "success"
    if (status === "failed") return "danger"
    if (status === "needs_auth") return "warning"

    return "info"
  }

  return (
    <ManagementPageShell
      title={tr("MCP Servers", "Servidores MCP")}
      subtitle={tr(
        "Connect, disconnect, diagnose, and add Model Context Protocol servers and inspect exposed MCP resources.",
        "Conecte, desconecte, diagnostique e adicione servidores MCP e inspecione os recursos expostos.",
      )}
      icon={<McpPlugIcon size={18} />}
      badge={`${servers().filter((s) => s.status.status === "connected").length + (isDesktop() ? 1 : 0)}/${servers().length + (isDesktop() ? 1 : 0)}`}
      actions={
        <>
          <Button variant="ghost-muted" size="normal" onClick={() => agentsWindow.openAuxTab("logs")}>
            {tr("View Logs", "Ver Logs")}
          </Button>
          <Button variant="ghost-muted" size="normal" onClick={() => void refresh()}>
            {tr("Refresh", "Atualizar")}
          </Button>
          <Button variant="contrast" size="normal" onClick={() => setState("showAdd", !state.showAdd)}>
            <PlusSmallIcon size={14} />
            <span>{tr("Add MCP Server", "Adicionar Servidor MCP")}</span>
          </Button>
        </>
      }
      toolbar={
        <input
          type="search"
          value={state.query}
          onInput={(e) => setState("query", e.currentTarget.value)}
          placeholder={tr("Filter MCP servers by name or status...", "Filtrar servidores MCP...")}
          class="h-8 w-full max-w-[360px] rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 text-[12px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
        />
      }
    >
      <Show when={state.showAdd}>
        <form data-slot="agents-mgmt-card" class="flex flex-col gap-3 p-4" onSubmit={(e) => void addServer(e)}>
          <div class="flex items-center justify-between">
            <span class="text-[13px] font-semibold text-v2-text-text-base">
              {tr("Add Runtime MCP Server", "Adicionar Servidor MCP em Tempo de Execução")}
            </span>
            <span class="text-[11px] text-v2-text-text-faint">
              {tr("For permanent config, also declare in opencode.json", "Para persistir permanentemente, declare em opencode.json")}
            </span>
          </div>

          <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Server Name", "Nome do Servidor")}</span>
              <input
                type="text"
                required
                value={state.addName}
                placeholder="github / postgres / filesystem"
                onInput={(e) => setState("addName", e.currentTarget.value)}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              />
            </label>

            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Transport Type", "Tipo de Transporte")}</span>
              <select
                value={state.addMode}
                onChange={(e) => setState("addMode", e.currentTarget.value as "local" | "remote")}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              >
                <option value="remote">{tr("Remote HTTP / SSE URL", "Remoto HTTP / SSE")}</option>
                <option value="local">{tr("Local stdio Command", "Comando Local stdio")}</option>
              </select>
            </label>
          </div>

          <Show
            when={state.addMode === "remote"}
            fallback={
              <label class="flex flex-col gap-1 text-[12px]">
                <span class="text-v2-text-text-muted">{tr("Command & Arguments", "Comando e Argumentos")}</span>
                <input
                  type="text"
                  required
                  value={state.addCommand}
                  placeholder="npx -y @modelcontextprotocol/server-filesystem ."
                  onInput={(e) => setState("addCommand", e.currentTarget.value)}
                  class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 font-mono text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
                />
              </label>
            }
          >
            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Endpoint URL", "URL do Endpoint")}</span>
              <input
                type="url"
                required
                value={state.addUrl}
                placeholder="https://mcp.example.com/sse"
                onInput={(e) => setState("addUrl", e.currentTarget.value)}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 font-mono text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              />
            </label>
          </Show>

          <div class="flex justify-end gap-2">
            <Button type="button" variant="ghost-muted" size="normal" onClick={() => setState("showAdd", false)}>
              {tr("Cancel", "Cancelar")}
            </Button>
            <Button type="submit" variant="contrast" size="normal" disabled={state.adding}>
              {state.adding ? tr("Connecting...", "Conectando...") : tr("Add & Connect", "Adicionar e Conectar")}
            </Button>
          </div>
        </form>
      </Show>

      <Show when={state.loading && servers().length === 0 && !showNativeBrowserMcp()}>
        <div class="flex items-center gap-2 py-8 text-[12.5px] text-v2-text-text-muted">
          <Loader class="size-4" />
          <span>{tr("Syncing MCP servers...", "Sincronizando servidores MCP...")}</span>
        </div>
      </Show>

      <Show
        when={filteredServers().length > 0 || showNativeBrowserMcp()}
        fallback={
          <Show when={!state.loading}>
            <div data-slot="agents-mgmt-card" class="flex flex-col items-center gap-2 py-10 text-center">
              <McpPlugIcon size={26} class="text-v2-icon-icon-faint" />
              <div class="text-[13px] font-medium text-v2-text-text-base">
                {tr("No MCP servers configured", "Nenhum servidor MCP configurado")}
              </div>
              <p class="max-w-[400px] text-[12px] text-v2-text-text-muted">
                {tr(
                  "Add a remote HTTP/SSE or local stdio MCP server to expose external tools and resources to your agents.",
                  "Adicione um servidor MCP remoto HTTP/SSE ou local stdio para expor ferramentas e recursos externos aos agentes.",
                )}
              </p>
            </div>
          </Show>
        }
      >
        <div class="flex flex-col gap-2.5">
          <Show when={showNativeBrowserMcp()}>
            <div data-slot="agents-mgmt-card" class="flex flex-col gap-2 p-4">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex min-w-0 items-center gap-2.5">
                  <span data-slot="agents-dot" data-tone="success" />
                  <span class="truncate text-[13.5px] font-semibold text-v2-text-text-base">{NATIVE_BROWSER_MCP}</span>
                  <span data-slot="agents-badge" data-tone="success">
                    {tr("Native", "Nativo")}
                  </span>
                  <span data-slot="agents-badge" data-tone="success">
                    {tr("Always active", "Sempre ativo")}
                  </span>
                  <span data-slot="agents-badge">
                    {NATIVE_BROWSER_TOOL_COUNT} {tr("tools", "ferramentas")}
                  </span>
                </div>
                <span class="text-[11.5px] font-medium text-v2-text-text-muted">
                  {tr("Built into OnethyCode Browser", "Integrado ao Navegador OnethyCode")}
                </span>
              </div>
              <p class="text-[12px] text-v2-text-text-muted">
                {tr(
                  "Controls the visible OnethyCode Desktop browser tabs directly over the built-in MCP bridge — no external Chromium or npx process.",
                  "Controla diretamente as abas visíveis do navegador do OnethyCode Desktop pela ponte MCP nativa — sem npx ou Chromium externo.",
                )}
              </p>
            </div>
          </Show>

          <For each={filteredServers()}>
            {(server) => {
              const serverResources = createMemo(() =>
                state.resources.filter((item) => item.server === server.name),
              )

              return (
                <div data-slot="agents-mgmt-card" class="flex flex-col gap-2.5 p-4">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex min-w-0 items-center gap-2.5">
                      <span data-slot="agents-dot" data-tone={statusTone(server.status.status)} />
                      <span class="truncate text-[13.5px] font-semibold text-v2-text-text-base">{server.name}</span>
                      <span data-slot="agents-badge" data-tone={statusTone(server.status.status)}>
                        {server.status.status}
                      </span>
                      <Show when={serverResources().length > 0}>
                        <span data-slot="agents-badge">
                          {serverResources().length} {tr("resources", "recursos")}
                        </span>
                      </Show>
                    </div>

                    <div class="flex shrink-0 items-center gap-1.5">
                      <Button
                        variant={server.status.status === "connected" || server.status.status === "standby" ? "ghost-muted" : "contrast"}
                        size="small"
                        disabled={state.busyServer === server.name}
                        onClick={() => void connectOrDisconnect(server)}
                      >
                        {server.status.status === "connected" || server.status.status === "standby"
                          ? tr("Disconnect", "Desconectar")
                          : server.status.status === "needs_auth"
                            ? tr("Sign in", "Entrar")
                            : server.status.status === "failed"
                              ? tr("Retry Connect", "Reconectar")
                              : tr("Connect", "Conectar")}
                      </Button>
                      <Button
                        variant="ghost-muted"
                        size="small"
                        class="text-v2-state-fg-danger"
                        disabled={state.busyServer === server.name}
                        onClick={() => void removeServer(server)}
                      >
                        {tr("Remove", "Remover")}
                      </Button>
                    </div>
                  </div>

                  <Show when={"error" in server.status && server.status.error}>
                    <div class="rounded-md border border-v2-state-border-danger bg-v2-state-bg-danger px-3 py-2 font-mono text-[11.5px] text-v2-state-fg-danger">
                      {"error" in server.status ? server.status.error : ""}
                    </div>
                  </Show>

                  <Show when={serverResources().length > 0}>
                    <div class="flex flex-wrap gap-1.5 pt-0.5">
                      <For each={serverResources().slice(0, 12)}>
                        {(res) => (
                          <span class="rounded border border-v2-border-border-muted bg-v2-background-bg-base px-2 py-0.5 font-mono text-[11px] text-v2-text-text-muted">
                            {res.name || res.uri}
                          </span>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              )
            }}
          </For>
        </div>
      </Show>
    </ManagementPageShell>
  )
}
