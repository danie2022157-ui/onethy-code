import { batch, createEffect, createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Option, Schema } from "effect"
import { getFilename } from "@opencode/util/path"
import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { usePlatform } from "@/runtime/platform/platform"
import { showToast } from "@/shell/notifications/toast"
import { useWorkbench } from "@/workbench/state"
import { HookBoltIcon, PlusSmallIcon } from "@/agents-window/icons"
import { useAgentsWindow } from "@/agents-window/state"
import { ManagementPageShell } from "./page-shell"

const HOOKS_DIR = ".opencode/hooks/onethy"

const HookDescriptorSchema = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
    event: Schema.optional(Schema.String),
    command: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    enabled: Schema.optional(Schema.Boolean),
  }),
)

const decodeHookDescriptor = Schema.decodeUnknownOption(HookDescriptorSchema)

type WorkspaceHook = {
  path: string
  id: string
  name: string
  event: string
  command: string
  description: string
  enabled: boolean
  raw: string
}

const KNOWN_EVENTS = [
  "session.created",
  "session.idle",
  "tool.execute.before",
  "tool.execute.after",
  "file.edited",
  "permission.asked",
] as const

export function CustomizationsHooksView() {
  const workbench = useWorkbench()
  const platform = usePlatform()
  const agentsWindow = useAgentsWindow()
  const { tr } = useOnethyI18n()

  const [state, setState] = createStore<{
    hooks: readonly WorkspaceHook[]
    logLines: readonly string[]
    loading: boolean
    saving: boolean
    runningHookId: string | undefined
    showCreate: boolean
    newName: string
    newEvent: string
    newCommand: string
    newDescription: string
  }>({
    hooks: [],
    logLines: [],
    loading: false,
    saving: false,
    runningHookId: undefined,
    showCreate: false,
    newName: "",
    newEvent: "tool.execute.after",
    newCommand: "",
    newDescription: "",
  })

  const location = createMemo(() => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return undefined

    return workbench.activeLocation() ?? ctx.data.location.default()
  })

  const discoveredHookCommands = createMemo(() => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return []

    const skills = (ctx.data.location.skill.list(loc) ?? []).filter((item) =>
      item.name.toLowerCase().includes("hook") || (item.description ?? "").toLowerCase().includes("hook"),
    )
    const commands = (ctx.data.location.command.list(loc) ?? []).filter((item) =>
      item.name.toLowerCase().includes("hook") || (item.description ?? "").toLowerCase().includes("hook"),
    )

    return [
      ...skills.map((item) => ({ id: `skill:${item.id}`, name: item.name, source: "skill", description: item.description ?? "" })),
      ...commands.map((item) => ({ id: `cmd:${item.name}`, name: `/${item.name}`, source: "command", description: item.description ?? "" })),
    ]
  })

  const loadAll = async () => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return
    setState("loading", true)

    const entries = await ctx.sdk.api.file
      .list({ path: HOOKS_DIR, location: loc })
      .then((res) => res.data.filter((item) => item.type === "file" && item.path.endsWith(".json")))
      .catch(() => [])

    const loaded = await Promise.all(
      entries.map(async (entry): Promise<WorkspaceHook> => {
        const raw = await ctx.sdk.api.file
          .read({ path: entry.path, location: loc })
          .then((data) => (typeof data === "string" ? data : new TextDecoder().decode(data)))
          .catch(() => "{}")

        const parsed = decodeHookDescriptor(raw)
        const baseName = (getFilename(entry.path) || entry.path).replace(/\.json$/i, "")

        if (Option.isNone(parsed)) {
          return {
            path: entry.path,
            id: baseName,
            name: baseName,
            event: "custom",
            command: "",
            description: "",
            enabled: true,
            raw,
          }
        }

        return {
          path: entry.path,
          id: parsed.value.id ?? baseName,
          name: parsed.value.name ?? baseName,
          event: parsed.value.event ?? "custom",
          command: parsed.value.command ?? "",
          description: parsed.value.description ?? "",
          enabled: parsed.value.enabled ?? true,
          raw,
        }
      }),
    )

    const logs = platform.readLogs
      ? await platform
          .readLogs({ search: "hook", lines: 25 })
          .then((res) => res.lines)
          .catch(() => [] as string[])
      : []

    batch(() => {
      setState("hooks", loaded)
      setState("logLines", logs)
      setState("loading", false)
    })
  }

  createEffect(() => {
    void location()
    void loadAll()
  })

  const createHook = async (event: SubmitEvent) => {
    event.preventDefault()
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc || state.saving) return
    const slug = state.newName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")

    if (!slug) return
    const payload = JSON.stringify(
      {
        id: slug,
        name: state.newName.trim(),
        event: state.newEvent,
        command: state.newCommand.trim(),
        description: state.newDescription.trim(),
        enabled: true,
      },
      null,
      2,
    )

    setState("saving", true)
    const path = `${HOOKS_DIR}/${slug}.json`

    const ok = await ctx.sdk.api.experimental.file
      .write({
        path,
        location: loc,
        payload: new TextEncoder().encode(`${payload}\n`),
      })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to save hook", "Falha ao salvar hook"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("saving", false)

    if (!ok) return
    batch(() => {
      setState("showCreate", false)
      setState("newName", "")
      setState("newCommand", "")
      setState("newDescription", "")
    })
    showToast({ variant: "success", title: tr("Hook saved", "Hook salvo"), description: path })
    await loadAll()
  }

  const toggleHook = async (hook: WorkspaceHook) => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return
    const updated = JSON.stringify(
      {
        id: hook.id,
        name: hook.name,
        event: hook.event,
        command: hook.command,
        description: hook.description,
        enabled: !hook.enabled,
      },
      null,
      2,
    )

    const ok = await ctx.sdk.api.experimental.file
      .write({
        path: hook.path,
        location: loc,
        payload: new TextEncoder().encode(`${updated}\n`),
      })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to toggle hook", "Falha ao alternar hook"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    if (ok) void loadAll()
  }

  const runHookCommand = async (hook: WorkspaceHook) => {
    const loc = location()
    const command = hook.command.trim()

    if (!loc || !command || state.runningHookId) return
    setState("runningHookId", hook.id)
    const result = await workbench.runShellCommand(command, { cwd: loc.directory })
    setState("runningHookId", undefined)

    if (result.error) {
      showToast({
        variant: "error",
        title: tr("Hook command failed", "Falha ao executar hook"),
        description: result.error,
      })

      return
    }

    workbench.openBottom("output")
    showToast({
      variant: result.exit === 0 ? "success" : "default",
      title:
        result.exit === 0
          ? tr("Hook executed successfully", "Hook executado com sucesso")
          : tr("Hook exited with code {{code}}", "Hook terminou com código {{code}}", { code: String(result.exit ?? 1) }),
      description: hook.name,
    })
  }

  return (
    <ManagementPageShell
      title={tr("Hooks", "Hooks")}
      subtitle={tr(
        "Manage workspace hook descriptors (.opencode/hooks/onethy/*.json), test hook commands on demand, and review runtime hook logs.",
        "Gerencie descritores de hooks (.opencode/hooks/onethy/*.json), teste comandos sob demanda e visualize logs de execução.",
      )}
      icon={<HookBoltIcon size={18} />}
      badge={`${state.hooks.length + discoveredHookCommands().length}`}
      actions={
        <>
          <Button variant="ghost-muted" size="normal" onClick={() => agentsWindow.openAuxTab("logs")}>
            {tr("Full Logs", "Logs Completos")}
          </Button>
          <Button variant="contrast" size="normal" onClick={() => setState("showCreate", !state.showCreate)}>
            <PlusSmallIcon size={14} />
            <span>{tr("New Hook", "Novo Hook")}</span>
          </Button>
        </>
      }
      notice={
        <div class="rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2 text-[11.5px] text-v2-text-text-muted">
          {tr(
            "Workspace descriptors in .opencode/hooks/onethy/*.json can be edited and executed manually here; automatic lifecycle hooks run through installed plugins.",
            "Descritores em .opencode/hooks/onethy/*.json podem ser editados e executados manualmente aqui; hooks automáticos de ciclo de vida executam via plugins instalados.",
          )}
        </div>
      }
    >
      <Show when={state.showCreate}>
        <form data-slot="agents-mgmt-card" class="flex flex-col gap-3 p-4" onSubmit={(e) => void createHook(e)}>
          <div class="text-[13px] font-semibold text-v2-text-text-base">
            {tr("Create Workspace Hook Descriptor", "Criar Descritor de Hook")}
          </div>

          <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Name", "Nome")}</span>
              <input
                type="text"
                required
                value={state.newName}
                placeholder="format-on-edit"
                onInput={(e) => setState("newName", e.currentTarget.value)}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              />
            </label>

            <label class="flex flex-col gap-1 text-[12px]">
              <span class="text-v2-text-text-muted">{tr("Trigger Event", "Evento Gatilho")}</span>
              <select
                value={state.newEvent}
                onChange={(e) => setState("newEvent", e.currentTarget.value)}
                class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 font-mono text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
              >
                <For each={KNOWN_EVENTS}>{(ev) => <option value={ev}>{ev}</option>}</For>
              </select>
            </label>
          </div>

          <label class="flex flex-col gap-1 text-[12px]">
            <span class="text-v2-text-text-muted">{tr("Command / Action", "Comando / Ação")}</span>
            <input
              type="text"
              value={state.newCommand}
              placeholder="bun run check"
              onInput={(e) => setState("newCommand", e.currentTarget.value)}
              class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 font-mono text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
            />
          </label>

          <label class="flex flex-col gap-1 text-[12px]">
            <span class="text-v2-text-text-muted">{tr("Description", "Descrição")}</span>
            <input
              type="text"
              value={state.newDescription}
              placeholder={tr("What this hook enforces or automates", "O que este hook valida ou automatiza")}
              onInput={(e) => setState("newDescription", e.currentTarget.value)}
              class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
            />
          </label>

          <div class="flex justify-end gap-2">
            <Button type="button" variant="ghost-muted" size="small" onClick={() => setState("showCreate", false)}>
              {tr("Cancel", "Cancelar")}
            </Button>
            <Button type="submit" variant="contrast" size="small" disabled={state.saving}>
              {state.saving ? tr("Saving...", "Salvando...") : tr("Save Hook", "Salvar Hook")}
            </Button>
          </div>
        </form>
      </Show>

      <Show when={state.loading}>
        <div class="flex items-center gap-2 py-6 text-[12px] text-v2-text-text-muted">
          <Loader class="size-4" />
          <span>{tr("Loading hooks...", "Carregando hooks...")}</span>
        </div>
      </Show>

      <section class="flex flex-col gap-2">
        <h2 class="text-[12.5px] font-semibold text-v2-text-text-muted">
          {tr("Workspace Hooks", "Hooks do Workspace")} ({state.hooks.length})
        </h2>
        <Show
          when={state.hooks.length > 0}
          fallback={
            <Show when={!state.loading}>
              <div data-slot="agents-mgmt-card" class="p-6 text-center text-[12px] text-v2-text-text-muted">
                {tr("No hook descriptors in .opencode/hooks/onethy yet.", "Nenhum descritor de hook em .opencode/hooks/onethy ainda.")}
              </div>
            </Show>
          }
        >
          <div class="flex flex-col gap-2">
            <For each={state.hooks}>
              {(hook) => (
                <div data-slot="agents-mgmt-card" class="flex flex-wrap items-center justify-between gap-3 p-3.5">
                  <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="text-[13px] font-semibold text-v2-text-text-base">{hook.name}</span>
                      <span data-slot="agents-badge" data-tone={hook.enabled ? "success" : undefined}>
                        {hook.enabled ? tr("Enabled", "Ativo") : tr("Disabled", "Desativado")}
                      </span>
                      <span data-slot="agents-badge" data-tone="info">{hook.event}</span>
                    </div>
                    <Show when={hook.description}>
                      <div class="mt-1 text-[12px] text-v2-text-text-muted">{hook.description}</div>
                    </Show>
                    <Show when={hook.command}>
                      <div class="mt-1 font-mono text-[11px] text-v2-text-text-faint">$ {hook.command}</div>
                    </Show>
                  </div>

                  <div class="flex shrink-0 items-center gap-1.5">
                    <Show when={hook.command.trim()}>
                      <Button
                        variant="ghost-muted"
                        size="small"
                        disabled={state.runningHookId === hook.id}
                        onClick={() => void runHookCommand(hook)}
                      >
                        {state.runningHookId === hook.id ? tr("Running...", "Executando...") : tr("Run", "Testar")}
                      </Button>
                    </Show>
                    <Button variant="ghost-muted" size="small" onClick={() => agentsWindow.openAuxFile(hook.path)}>
                      {tr("Edit JSON", "Editar JSON")}
                    </Button>
                    <Button
                      variant={hook.enabled ? "ghost-muted" : "contrast"}
                      size="small"
                      onClick={() => void toggleHook(hook)}
                    >
                      {hook.enabled ? tr("Disable", "Desativar") : tr("Enable", "Ativar")}
                    </Button>
                  </div>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>

      <Show when={discoveredHookCommands().length > 0}>
        <section class="flex flex-col gap-2">
          <h2 class="text-[12.5px] font-semibold text-v2-text-text-muted">
            {tr("Discovered Hook Commands & Skills", "Comandos e Skills de Hook")} ({discoveredHookCommands().length})
          </h2>
          <div class="grid grid-cols-1 gap-2 md:grid-cols-2">
            <For each={discoveredHookCommands()}>
              {(entry) => (
                <div data-slot="agents-mgmt-card" class="flex flex-col gap-1 p-3">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-mono text-[12.5px] font-semibold text-v2-text-text-base">{entry.name}</span>
                    <span data-slot="agents-badge">{entry.source}</span>
                  </div>
                  <Show when={entry.description}>
                    <span class="text-[11.5px] text-v2-text-text-muted">{entry.description}</span>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </section>
      </Show>

      <Show when={state.logLines.length > 0}>
        <section data-slot="agents-mgmt-card" class="flex flex-col gap-2 p-4">
          <h2 class="text-[13px] font-semibold text-v2-text-text-base">
            {tr("Recent Hook Log Entries", "Logs Recentes de Hooks")}
          </h2>
          <pre
            data-scrollable
            class="max-h-[200px] overflow-y-auto rounded-md border border-v2-border-border-muted bg-v2-background-bg-base p-2.5 font-mono text-[11px] leading-[1.5] text-v2-text-text-muted"
          >
            {state.logLines.join("\n")}
          </pre>
        </section>
      </Show>
    </ManagementPageShell>
  )
}
