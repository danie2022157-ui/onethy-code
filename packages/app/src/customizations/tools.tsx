import { batch, createEffect, createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { PermissionSavedInfo, SessionStatsInfo } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { showToast } from "@/shell/notifications/toast"
import { useWorkbench } from "@/workbench/state"
import { ToolsWrenchIcon } from "@/agents-window/icons"
import { ManagementPageShell } from "./page-shell"

const CORE_TOOLS = [
  { name: "read", aliases: ["read"], category: "Filesystem", descEn: "Read workspace files and media", descPt: "Ler arquivos e mídias do workspace" },
  { name: "edit", aliases: ["edit"], category: "Filesystem", descEn: "Apply targeted file edits", descPt: "Aplicar edições cirúrgicas em arquivos" },
  { name: "write", aliases: ["write"], category: "Filesystem", descEn: "Create or overwrite workspace files", descPt: "Criar ou sobrescrever arquivos" },
  { name: "shell", aliases: ["shell", "bash"], category: "Execution", descEn: "Execute shell commands with permissions", descPt: "Executar comandos shell com permissões" },
  { name: "glob", aliases: ["glob"], category: "Search", descEn: "Fast file discovery by pattern", descPt: "Busca rápida de arquivos por padrão" },
  { name: "grep", aliases: ["grep"], category: "Search", descEn: "Regex code search across workspace", descPt: "Pesquisa regex no código" },
  { name: "webfetch", aliases: ["webfetch"], category: "Network", descEn: "Fetch web documentation and URLs", descPt: "Buscar documentação e páginas web" },
  { name: "subagent", aliases: ["subagent", "task"], category: "Agents", descEn: "Delegate work to specialist subagents", descPt: "Delegar tarefas para subagentes especialistas" },
] as const

export function CustomizationsToolsView() {
  const workbench = useWorkbench()
  const { tr } = useOnethyI18n()

  const [state, setState] = createStore<{
    query: string
    stats: SessionStatsInfo | undefined
    savedPermissions: readonly PermissionSavedInfo[]
    loading: boolean
    revokingId: string | undefined
  }>({
    query: "",
    stats: undefined,
    savedPermissions: [],
    loading: false,
    revokingId: undefined,
  })

  const location = createMemo(() => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return undefined

    return workbench.activeLocation() ?? ctx.data.location.default()
  })

  const mcps = createMemo(() => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return []

    return ctx.data.location.mcp.server.list(loc) ?? []
  })

  const loadAll = async () => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return
    setState("loading", true)
    const projectId = ctx.projects.forDirectory(loc.directory)?.id

    const [stats, saved] = await Promise.all([
      ctx.sdk.api.experimental.session
        .stats({ tools: "detail", project: projectId })
        .catch(() => undefined),
      ctx.sdk.api.permission.saved
        .list({ projectID: projectId ?? "global" })
        .catch(() => [] as PermissionSavedInfo[]),
    ])

    batch(() => {
      setState("stats", stats)
      setState("savedPermissions", saved)
      setState("loading", false)
    })
  }

  const revokePermission = async (entry: PermissionSavedInfo) => {
    const ctx = workbench.activeServerCtx()

    if (!ctx || state.revokingId) return
    setState("revokingId", entry.id)

    const ok = await ctx.sdk.api.permission.saved
      .remove({ id: entry.id })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to revoke permission", "Falha ao revogar permissão"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("revokingId", undefined)

    if (!ok) return
    setState("savedPermissions", (prev) => prev.filter((item) => item.id !== entry.id))
    showToast({ variant: "default", title: tr("Permission rule revoked", "Regra de permissão revogada") })
  }

  createEffect(() => {
    void location()
    void loadAll()
  })

  const usageByTool = createMemo(() => {
    const map = new Map<string, { calls: number; succeeded: number; failed: number; durationP50?: number }>()
    const tools = state.stats?.tools

    if (!tools || tools.mode !== "detail") return map

    for (const item of tools.usage) {
      map.set(item.name, item)
    }

    return map
  })

  const allUsageRows = createMemo(() => {
    const tools = state.stats?.tools

    if (!tools || tools.mode !== "detail") return []
    const q = state.query.trim().toLowerCase()

    return [...tools.usage]
      .filter((item) => !q || item.name.toLowerCase().includes(q))
      .sort((a, b) => b.calls - a.calls)
  })

  const filteredCore = createMemo(() => {
    const q = state.query.trim().toLowerCase()

    if (!q) return CORE_TOOLS

    return CORE_TOOLS.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.descEn.toLowerCase().includes(q) ||
        item.descPt.toLowerCase().includes(q),
    )
  })

  return (
    <ManagementPageShell
      title={tr("Tools", "Ferramentas")}
      subtitle={tr(
        "Inspect built-in core tools, MCP server capabilities, real runtime invocation telemetry, and saved permission rules.",
        "Inspecione ferramentas internas, servidores MCP, telemetria real de execuções e regras de permissão salvas.",
      )}
      icon={<ToolsWrenchIcon size={18} />}
      badge={`${CORE_TOOLS.length + mcps().length}`}
      actions={
        <Button variant="ghost-muted" size="normal" onClick={() => void loadAll()}>
          {tr("Refresh Telemetry", "Atualizar Telemetria")}
        </Button>
      }
      toolbar={
        <input
          type="search"
          value={state.query}
          onInput={(e) => setState("query", e.currentTarget.value)}
          placeholder={tr("Filter tools by name or category...", "Filtrar ferramentas por nome ou categoria...")}
          class="h-8 w-full max-w-[360px] rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 text-[12px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
        />
      }
      notice={
        <div class="rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2 text-[11.5px] text-v2-text-text-muted">
          {tr(
            "Tool execution counts and failure rates come from real session stats (/api/experimental/session/stats). Per-server dynamic MCP tool schema enumeration awaits a dedicated /api/tools registry endpoint.",
            "Contagens e taxas de falha vêm da telemetria real (/api/experimental/session/stats). A listagem dinâmica de schemas individuais de ferramentas MCP aguarda endpoint dedicado /api/tools.",
          )}
        </div>
      }
    >
      <Show when={state.loading}>
        <div class="flex items-center gap-2 py-4 text-[12px] text-v2-text-text-muted">
          <Loader class="size-4" />
          <span>{tr("Loading tool telemetry...", "Carregando telemetria de ferramentas...")}</span>
        </div>
      </Show>

      {/* Core Internal Tools */}
      <section class="flex flex-col gap-2">
        <h2 class="text-[12.5px] font-semibold text-v2-text-text-muted">
          {tr("Built-in Core Tools", "Ferramentas Internas")} ({filteredCore().length})
        </h2>
        <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <For each={filteredCore()}>
            {(tool) => {
              const metrics = () =>
                tool.aliases.map((alias) => usageByTool().get(alias)).find((entry) => entry !== undefined)

              return (
                <div data-slot="agents-mgmt-card" class="flex flex-col gap-1.5 p-3.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-mono text-[13px] font-semibold text-v2-text-text-base">{tool.name}</span>
                    <span data-slot="agents-badge" data-tone="success">{tr("Ready", "Pronta")}</span>
                  </div>
                  <div class="text-[11.5px] text-v2-text-text-muted">{tr(tool.descEn, tool.descPt)}</div>
                  <div class="mt-auto flex items-center justify-between pt-1 text-[11px] text-v2-text-text-faint">
                    <span>{tool.category}</span>
                    <Show when={metrics()}>
                      {(m) => <span class="font-mono">{m().calls} {tr("calls", "chamadas")}</span>}
                    </Show>
                  </div>
                </div>
              )
            }}
          </For>
        </div>
      </section>

      {/* Live Tool Execution Telemetry */}
      <Show when={allUsageRows().length > 0}>
        <section data-slot="agents-mgmt-card" class="flex flex-col gap-2.5 p-4">
          <div class="flex items-center justify-between">
            <h2 class="text-[13.5px] font-semibold text-v2-text-text-base">
              {tr("Observed Runtime Tool Usage", "Uso Observado no Runtime")}
            </h2>
            <span class="text-[11px] text-v2-text-text-faint">{allUsageRows().length} {tr("tools", "ferramentas")}</span>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-start text-[12px]">
              <thead class="border-b border-v2-border-border-muted text-v2-text-text-faint">
                <tr>
                  <th class="py-1.5 text-start font-medium">{tr("Tool", "Ferramenta")}</th>
                  <th class="py-1.5 text-end font-medium">{tr("Calls", "Chamadas")}</th>
                  <th class="py-1.5 text-end font-medium">{tr("Succeeded", "Sucesso")}</th>
                  <th class="py-1.5 text-end font-medium">{tr("Failed", "Falhas")}</th>
                  <th class="py-1.5 text-end font-medium">p50</th>
                </tr>
              </thead>
              <tbody>
                <For each={allUsageRows().slice(0, 30)}>
                  {(row) => (
                    <tr class="border-b border-v2-border-border-muted/60 last:border-b-0">
                      <td class="py-1.5 font-mono text-v2-text-text-base">{row.name}</td>
                      <td class="py-1.5 text-end font-mono text-v2-text-text-muted">{row.calls}</td>
                      <td class="py-1.5 text-end font-mono text-v2-state-fg-success">{row.succeeded}</td>
                      <td class="py-1.5 text-end font-mono text-v2-state-fg-danger">{row.failed}</td>
                      <td class="py-1.5 text-end font-mono text-v2-text-text-faint">
                        {row.durationP50 !== undefined ? `${Math.round(row.durationP50)}ms` : "—"}
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </section>
      </Show>

      {/* MCP Tool Providers Availability */}
      <section data-slot="agents-mgmt-card" class="flex flex-col gap-2.5 p-4">
        <div class="flex items-center justify-between">
          <h2 class="text-[13.5px] font-semibold text-v2-text-text-base">
            {tr("MCP Tool Providers", "Provedores de Ferramentas MCP")}
          </h2>
          <span data-slot="agents-badge">{mcps().length}</span>
        </div>
        <Show
          when={mcps().length > 0}
          fallback={
            <div class="text-[12px] text-v2-text-text-faint">
              {tr("No MCP servers configured in this workspace.", "Nenhum servidor MCP configurado neste workspace.")}
            </div>
          }
        >
          <div class="flex flex-wrap gap-2">
            <For each={mcps()}>
              {(mcp) => (
                <div class="flex items-center gap-2 rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-3 py-1.5 text-[12px]">
                  <span
                    data-slot="agents-dot"
                    data-tone={
                      mcp.status.status === "connected"
                        ? "success"
                        : mcp.status.status === "failed"
                          ? "danger"
                          : "warning"
                    }
                  />
                  <span class="font-medium text-v2-text-text-base">{mcp.name}</span>
                  <span class="text-[11px] text-v2-text-text-faint">{mcp.status.status}</span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>

      {/* Saved Permission Rules */}
      <section data-slot="agents-mgmt-card" class="flex flex-col gap-2.5 p-4">
        <div class="flex items-center justify-between">
          <h2 class="text-[13.5px] font-semibold text-v2-text-text-base">
            {tr("Saved Permission Rules", "Regras de Permissão Salvas")}
          </h2>
          <span data-slot="agents-badge">{state.savedPermissions.length}</span>
        </div>
        <Show
          when={state.savedPermissions.length > 0}
          fallback={
            <div class="text-[12px] text-v2-text-text-faint">
              {tr("No persisted permission rules for this workspace.", "Nenhuma regra de permissão salva neste workspace.")}
            </div>
          }
        >
          <div class="flex flex-col gap-1.5">
            <For each={state.savedPermissions}>
              {(perm) => (
                <div class="flex items-center justify-between gap-2 rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-3 py-2 text-[12px]">
                  <div class="min-w-0">
                    <span class="font-mono font-semibold text-v2-text-text-base">{perm.action}</span>
                    <span class="mx-1.5 text-v2-text-text-faint">·</span>
                    <span class="truncate font-mono text-v2-text-text-muted">{perm.resource}</span>
                  </div>
                  <Button
                    variant="ghost-muted"
                    size="small"
                    class="text-v2-state-fg-danger"
                    disabled={state.revokingId === perm.id}
                    onClick={() => void revokePermission(perm)}
                  >
                    {tr("Revoke", "Revogar")}
                  </Button>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>
    </ManagementPageShell>
  )
}
