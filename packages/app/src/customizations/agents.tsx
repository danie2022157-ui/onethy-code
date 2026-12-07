import { batch, createEffect, createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { AgentInfo, PermissionSavedInfo } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { showToast } from "@/shell/notifications/toast"
import { AgentsIcon } from "@/workbench/icons"
import { useWorkbench } from "@/workbench/state"
import { PlusSmallIcon } from "@/agents-window/icons"
import { ManagementPageShell } from "./page-shell"

export function CustomizationsAgentsView() {
  const workbench = useWorkbench()
  const { tr } = useOnethyI18n()

  const [state, setState] = createStore<{
    agents: readonly AgentInfo[]
    savedPermissions: readonly PermissionSavedInfo[]
    selectedId: string | undefined
    query: string
    loading: boolean
    showCreate: boolean
    createId: string
    createDescription: string
    createMode: "primary" | "subagent" | "all"
    createSystem: string
    saving: boolean
    revokingId: string | undefined
  }>({
    agents: [],
    savedPermissions: [],
    selectedId: undefined,
    query: "",
    loading: false,
    showCreate: false,
    createId: "",
    createDescription: "",
    createMode: "subagent",
    createSystem: "",
    saving: false,
    revokingId: undefined,
  })

  const location = createMemo(() => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return undefined

    return workbench.activeLocation() ?? ctx.data.location.default()
  })

  const loadAll = async () => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return
    setState("loading", true)

    const projectId = ctx.projects.forDirectory(loc.directory)?.id

    const [agentList, savedList] = await Promise.all([
      ctx.sdk.api.agent.list({ location: loc }).then((res) => res.data).catch(() => [] as AgentInfo[]),
      ctx.sdk.api.permission.saved
        .list({ projectID: projectId ?? "global" })
        .catch(() => [] as PermissionSavedInfo[]),
    ])

    batch(() => {
      setState("agents", agentList)
      setState("savedPermissions", savedList)
      setState("loading", false)
      if (!state.selectedId && agentList[0]) {
        setState("selectedId", agentList[0].id)
      }
    })
  }

  createEffect(() => {
    void location()
    void loadAll()
  })

  const filtered = createMemo(() => {
    const q = state.query.trim().toLowerCase()

    if (!q) return state.agents

    return state.agents.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.description ?? "").toLowerCase().includes(q),
    )
  })

  const selected = createMemo(() => filtered().find((item) => item.id === state.selectedId) ?? filtered()[0])

  const createCustomAgent = async (event: SubmitEvent) => {
    event.preventDefault()
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc || state.saving) return
    const slug = state.createId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")

    if (!slug) return
    const markdown = `---\ndescription: ${state.createDescription.trim() || slug}\nmode: ${state.createMode}\n---\n\n${state.createSystem.trim() || `You are ${slug}, a specialist agent in OnethyCode.`}\n`
    const relativePath = `.opencode/agents/${slug}.md`

    setState("saving", true)
    const ok = await ctx.sdk.api.experimental.file
      .write({
        path: relativePath,
        location: loc,
        payload: new TextEncoder().encode(markdown),
      })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to create agent file", "Falha ao criar arquivo do agente"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("saving", false)

    if (!ok) return
    batch(() => {
      setState("showCreate", false)
      setState("createId", "")
      setState("createDescription", "")
      setState("createSystem", "")
    })
    showToast({ variant: "success", title: tr("Custom agent saved", "Agente customizado salvo"), description: relativePath })
    await ctx.sdk.api.location.reload().catch(() => undefined)
    await loadAll()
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
    if (ok) void loadAll()
  }

  return (
    <ManagementPageShell
      title={tr("Agents", "Agentes")}
      subtitle={tr(
        "Inspect primary orchestrators and specialists, author custom .opencode/agents definitions, and manage saved permission rules.",
        "Inspecione agentes principais e especialistas, crie definições em .opencode/agents e gerencie permissões salvas.",
      )}
      icon={<AgentsIcon size={18} />}
      badge={`${state.agents.length}`}
      actions={
        <>
          <Button variant="ghost-muted" size="normal" onClick={() => void loadAll()}>
            {tr("Refresh", "Atualizar")}
          </Button>
          <Button variant="contrast" size="normal" onClick={() => setState("showCreate", !state.showCreate)}>
            <PlusSmallIcon size={14} />
            <span>{tr("New Custom Agent", "Novo Agente")}</span>
          </Button>
        </>
      }
      toolbar={
        <input
          type="search"
          value={state.query}
          onInput={(e) => setState("query", e.currentTarget.value)}
          placeholder={tr("Filter agents by name, mode, or description...", "Filtrar agentes por nome ou modo...")}
          class="h-8 w-full max-w-[360px] rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 text-[12px] text-v2-text-text-base placeholder:text-v2-text-text-faint focus:border-v2-border-border-focus focus:outline-none"
        />
      }
    >
      <Show when={state.showCreate}>
        <form data-slot="agents-mgmt-card" class="flex flex-col gap-3 p-4" onSubmit={(e) => void createCustomAgent(e)}>
          <div class="text-[13px] font-semibold text-v2-text-text-base">
            {tr("Create Workspace Agent (.opencode/agents/<id>.md)", "Criar Agente no Workspace (.opencode/agents/<id>.md)")}
          </div>

          <div class="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Agent ID", "ID do Agente")}</span>
              <input
                type="text"
                required
                value={state.createId}
                placeholder="security-auditor"
                onInput={(e) => setState("createId", e.currentTarget.value)}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 font-mono text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              />
            </label>
            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Mode", "Modo")}</span>
              <select
                value={state.createMode}
                onChange={(e) => setState("createMode", e.currentTarget.value as "primary" | "subagent" | "all")}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              >
                <option value="subagent">subagent</option>
                <option value="primary">primary</option>
                <option value="all">all</option>
              </select>
            </label>
            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Description", "Descrição")}</span>
              <input
                type="text"
                value={state.createDescription}
                placeholder={tr("Role summary", "Resumo do papel")}
                onInput={(e) => setState("createDescription", e.currentTarget.value)}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              />
            </label>
          </div>

          <label class="flex flex-col gap-1 text-[12px]">
            <span class="text-v2-text-text-muted">{tr("System Prompt / Instructions", "Prompt de Sistema / Instruções")}</span>
            <textarea
              rows={5}
              value={state.createSystem}
              placeholder={tr("Define the agent's expertise, workflow, and constraints...", "Defina a especialidade, fluxo e restrições do agente...")}
              onInput={(e) => setState("createSystem", e.currentTarget.value)}
              class="rounded-md border border-v2-border-border-base bg-v2-background-bg-base p-2.5 font-mono text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
            />
          </label>

          <div class="flex justify-end gap-2">
            <Button type="button" variant="ghost-muted" size="small" onClick={() => setState("showCreate", false)}>
              {tr("Cancel", "Cancelar")}
            </Button>
            <Button type="submit" variant="contrast" size="small" disabled={state.saving}>
              {state.saving ? tr("Saving...", "Salvando...") : tr("Save Agent", "Salvar Agente")}
            </Button>
          </div>
        </form>
      </Show>

      <Show when={state.loading && state.agents.length === 0}>
        <div class="flex items-center gap-2 py-8 text-[12.5px] text-v2-text-text-muted">
          <Loader class="size-4" />
          <span>{tr("Loading agents...", "Carregando agentes...")}</span>
        </div>
      </Show>

      <Show when={filtered().length > 0}>
        <div class="grid grid-cols-1 gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
          <div class="flex flex-col gap-1.5">
            <For each={filtered()}>
              {(agent) => (
                <button
                  type="button"
                  data-slot="agents-mgmt-card"
                  class="flex flex-col gap-1 p-3 text-start"
                  classList={{
                    "border-v2-border-border-focus bg-v2-background-bg-layer-02": selected()?.id === agent.id,
                  }}
                  onClick={() => setState("selectedId", agent.id)}
                >
                  <div class="flex items-center justify-between gap-2">
                    <span class="truncate text-[13px] font-semibold text-v2-text-text-base">{agent.name}</span>
                    <span data-slot="agents-badge" data-tone={agent.mode === "primary" ? "accent" : undefined}>
                      {agent.mode}
                    </span>
                  </div>
                  <Show when={agent.description}>
                    <span class="line-clamp-2 text-[11.5px] text-v2-text-text-muted">{agent.description}</span>
                  </Show>
                </button>
              )}
            </For>
          </div>

          <Show when={selected()}>
            {(agent) => (
              <div data-slot="agents-mgmt-card" class="flex flex-col gap-3 p-4">
                <div class="flex flex-wrap items-start justify-between gap-2 border-b border-v2-border-border-muted pb-3">
                  <div>
                    <div class="flex items-center gap-2">
                      <span class="text-[15px] font-semibold text-v2-text-text-base">{agent().name}</span>
                      <span class="font-mono text-[11.5px] text-v2-text-text-faint">@{agent().id}</span>
                      <span data-slot="agents-badge" data-tone={agent().mode === "primary" ? "accent" : undefined}>
                        {agent().mode}
                      </span>
                    </div>
                    <Show when={agent().description}>
                      <p class="mt-1 text-[12px] text-v2-text-text-muted">{agent().description}</p>
                    </Show>
                  </div>

                  <Button
                    variant="contrast"
                    size="small"
                    onClick={() => {
                      workbench.setAgent(agent().id)
                      showToast({
                        variant: "success",
                        title: tr("Selected @{{id}}", "Agente @{{id}} selecionado", { id: agent().id }),
                      })
                    }}
                  >
                    {tr("Use in Session", "Usar na Sessão")}
                  </Button>
                </div>

                <div class="grid grid-cols-2 gap-3 text-[12px] sm:grid-cols-3">
                  <div class="rounded-md border border-v2-border-border-muted bg-v2-background-bg-base p-2.5">
                    <div class="text-[10.5px] uppercase text-v2-text-text-faint">{tr("Model Override", "Modelo")}</div>
                    <div class="mt-0.5 truncate font-mono text-[11.5px] text-v2-text-text-base">
                      {agent().model ? `${agent().model?.providerID}/${agent().model?.id}` : tr("Default", "Padrão")}
                    </div>
                  </div>
                  <div class="rounded-md border border-v2-border-border-muted bg-v2-background-bg-base p-2.5">
                    <div class="text-[10.5px] uppercase text-v2-text-text-faint">{tr("Step Allowance", "Passos")}</div>
                    <div class="mt-0.5 font-mono text-[11.5px] text-v2-text-text-base">
                      {agent().steps ?? tr("Default", "Padrão")}
                    </div>
                  </div>
                  <div class="rounded-md border border-v2-border-border-muted bg-v2-background-bg-base p-2.5">
                    <div class="text-[10.5px] uppercase text-v2-text-text-faint">{tr("Visibility", "Visibilidade")}</div>
                    <div class="mt-0.5 text-[11.5px] text-v2-text-text-base">
                      {agent().hidden ? tr("Hidden", "Oculto") : tr("Visible", "Visível")}
                    </div>
                  </div>
                </div>

                <Show when={agent().system}>
                  <div>
                    <div class="mb-1 text-[11.5px] font-medium text-v2-text-text-muted">
                      {tr("System Instructions", "Instruções de Sistema")}
                    </div>
                    <pre
                      data-scrollable
                      class="max-h-[260px] overflow-y-auto rounded-md border border-v2-border-border-muted bg-v2-background-bg-base p-3 font-mono text-[11.5px] leading-[1.55] whitespace-pre-wrap text-v2-text-text-muted"
                    >
                      {agent().system}
                    </pre>
                  </div>
                </Show>
              </div>
            )}
          </Show>
        </div>
      </Show>

      {/* Saved Project Permissions */}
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
              {tr("No persisted permission rules for this project.", "Nenhuma regra de permissão salva neste projeto.")}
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
