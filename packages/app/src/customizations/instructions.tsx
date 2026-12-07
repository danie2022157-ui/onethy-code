import { batch, createEffect, createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { InstructionEntryInfo } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { showToast } from "@/shell/notifications/toast"
import { useWorkbench } from "@/workbench/state"
import { InstructionsBookIcon, PlusSmallIcon } from "@/agents-window/icons"
import { ManagementPageShell } from "./page-shell"

type InstructionTarget = {
  id: string
  label: string
  path: string
  scope: "project" | "memory"
}

const WORKSPACE_INSTRUCTION_FILES: readonly InstructionTarget[] = [
  { id: "agents-md", label: "AGENTS.md", path: "AGENTS.md", scope: "project" },
  { id: "claude-md", label: "CLAUDE.md", path: "CLAUDE.md", scope: "project" },
  { id: "opencode-instructions", label: ".opencode/instructions.md", path: ".opencode/instructions.md", scope: "project" },
  { id: "mb-brief", label: "Memory Bank · project-brief.md", path: ".omnicode/memory-bank/project-brief.md", scope: "memory" },
  { id: "mb-active", label: "Memory Bank · active-context.md", path: ".omnicode/memory-bank/active-context.md", scope: "memory" },
  { id: "mb-patterns", label: "Memory Bank · system-patterns.md", path: ".omnicode/memory-bank/system-patterns.md", scope: "memory" },
  { id: "mb-tech", label: "Memory Bank · tech-context.md", path: ".omnicode/memory-bank/tech-context.md", scope: "memory" },
]

export function CustomizationsInstructionsView() {
  const workbench = useWorkbench()
  const { tr } = useOnethyI18n()

  const [state, setState] = createStore<{
    selectedPath: string
    content: string
    savedContent: string
    exists: boolean
    loadingFile: boolean
    savingFile: boolean
    sessionEntries: readonly InstructionEntryInfo[]
    loadingEntries: boolean
    newKey: string
    newValue: string
    savingEntry: boolean
  }>({
    selectedPath: WORKSPACE_INSTRUCTION_FILES[0].path,
    content: "",
    savedContent: "",
    exists: false,
    loadingFile: false,
    savingFile: false,
    sessionEntries: [],
    loadingEntries: false,
    newKey: "",
    newValue: "",
    savingEntry: false,
  })

  const location = createMemo(() => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return undefined

    return workbench.activeLocation() ?? ctx.data.location.default()
  })

  let fileGen = 0

  const loadFile = async (relativePath: string) => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return
    const gen = ++fileGen
    setState("loadingFile", true)

    const res = await ctx.sdk.api.file
      .read({ path: relativePath, location: loc })
      .then((data) => ({
        exists: true as const,
        text: typeof data === "string" ? data : new TextDecoder().decode(data),
      }))
      .catch(() => ({ exists: false as const, text: "" }))

    if (gen !== fileGen) return

    batch(() => {
      setState("loadingFile", false)
      setState("exists", res.exists)
      setState("content", res.text)
      setState("savedContent", res.text)
    })
  }

  const loadSessionEntries = async () => {
    const ctx = workbench.activeServerCtx()
    const sessionID = workbench.targetSessionID()

    if (!ctx || !sessionID) {
      setState("sessionEntries", [])

      return
    }

    setState("loadingEntries", true)
    const entries = await ctx.sdk.api.experimental.session.instructions.entry
      .list({ sessionID })
      .catch(() => [] as InstructionEntryInfo[])
    batch(() => {
      setState("sessionEntries", entries)
      setState("loadingEntries", false)
    })
  }

  createEffect(() => {
    const path = state.selectedPath
    void location()
    void loadFile(path)
  })

  createEffect(() => {
    void workbench.targetSessionID()
    void loadSessionEntries()
  })

  const saveFile = async () => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc || state.savingFile) return
    setState("savingFile", true)

    const ok = await ctx.sdk.api.experimental.file
      .write({
        path: state.selectedPath,
        location: loc,
        payload: new TextEncoder().encode(state.content),
      })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to save instructions", "Falha ao salvar instruções"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("savingFile", false)

    if (!ok) return
    batch(() => {
      setState("savedContent", state.content)
      setState("exists", true)
    })
    showToast({ variant: "success", title: tr("Instructions saved", "Instruções salvas"), description: state.selectedPath })
  }

  const addSessionEntry = async (event: SubmitEvent) => {
    event.preventDefault()
    const ctx = workbench.activeServerCtx()
    const sessionID = workbench.targetSessionID()
    const key = state.newKey.trim()
    const value = state.newValue.trim()

    if (!ctx || !sessionID || !key || !value || state.savingEntry) return
    setState("savingEntry", true)

    const ok = await ctx.sdk.api.experimental.session.instructions.entry
      .put({ sessionID, key, value })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to add session instruction", "Falha ao adicionar instrução na sessão"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("savingEntry", false)

    if (!ok) return
    batch(() => {
      setState("newKey", "")
      setState("newValue", "")
    })
    void loadSessionEntries()
  }

  const removeSessionEntry = async (key: string) => {
    const ctx = workbench.activeServerCtx()
    const sessionID = workbench.targetSessionID()

    if (!ctx || !sessionID) return
    await ctx.sdk.api.experimental.session.instructions.entry.remove({ sessionID, key }).catch(() => undefined)
    void loadSessionEntries()
  }

  const dirty = () => state.content !== state.savedContent

  return (
    <ManagementPageShell
      title={tr("Instructions", "Instruções")}
      subtitle={tr(
        "Manage workspace rule files (AGENTS.md, CLAUDE.md, Memory Bank) and live session instruction entries.",
        "Gerencie arquivos de regras do projeto (AGENTS.md, CLAUDE.md, Memory Bank) e entradas de instrução da sessão ativa.",
      )}
      icon={<InstructionsBookIcon size={18} />}
      actions={
        <Button variant="contrast" size="normal" disabled={!dirty() || state.savingFile} onClick={() => void saveFile()}>
          {state.savingFile ? tr("Saving...", "Salvando...") : tr("Save File", "Salvar Arquivo")}
        </Button>
      }
      notice={
        <div class="rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2 text-[11.5px] text-v2-text-text-muted">
          {tr(
            "Workspace instructions and active session entries are persisted directly via OnethyCode file & session APIs. Global user-level instruction discovery awaits a dedicated server endpoint.",
            "Instruções do projeto e da sessão ativa são persistidas diretamente via APIs de arquivos e sessão. A descoberta de instruções globais do usuário aguarda endpoint dedicado no backend.",
          )}
        </div>
      }
    >
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-[270px_minmax(0,1fr)]">
        <div class="flex flex-col gap-1.5">
          <For each={WORKSPACE_INSTRUCTION_FILES}>
            {(file) => (
              <button
                type="button"
                data-slot="agents-mgmt-card"
                class="flex items-center justify-between gap-2 px-3 py-2.5 text-start"
                classList={{
                  "border-v2-border-border-focus bg-v2-background-bg-layer-02": state.selectedPath === file.path,
                }}
                onClick={() => setState("selectedPath", file.path)}
              >
                <div class="min-w-0">
                  <div class="truncate text-[12.5px] font-medium text-v2-text-text-base">{file.label}</div>
                  <div class="truncate font-mono text-[10.5px] text-v2-text-text-faint">{file.path}</div>
                </div>
                <span data-slot="agents-badge">{file.scope}</span>
              </button>
            )}
          </For>
        </div>

        <div data-slot="agents-mgmt-card" class="flex flex-col gap-2.5 p-4">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-mono text-[12.5px] font-semibold text-v2-text-text-base">{state.selectedPath}</span>
              <span data-slot="agents-badge" data-tone={state.exists ? "success" : "warning"}>
                {state.exists ? tr("Exists", "Existe") : tr("Not created yet", "Ainda não criado")}
              </span>
            </div>
            <Show when={dirty()}>
              <span class="text-[11px] text-v2-state-fg-warning">{tr("Unsaved changes", "Alterações não salvas")}</span>
            </Show>
          </div>

          <Show
            when={!state.loadingFile}
            fallback={
              <div class="flex items-center gap-2 py-8 text-[12px] text-v2-text-text-muted">
                <Loader class="size-4" />
                <span>{tr("Reading file...", "Carregando arquivo...")}</span>
              </div>
            }
          >
            <textarea
              data-scrollable
              rows={14}
              value={state.content}
              placeholder={tr("Write markdown instructions for agents working in this repository...", "Escreva instruções em markdown para os agentes neste repositório...")}
              onInput={(e) => setState("content", e.currentTarget.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault()
                  void saveFile()
                }
              }}
              class="min-h-[280px] w-full resize-y rounded-md border border-v2-border-border-base bg-v2-background-bg-base p-3 font-mono text-[12px] leading-[1.6] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
            />
          </Show>
        </div>
      </div>

      {/* Active Session Instruction Entries */}
      <section data-slot="agents-mgmt-card" class="flex flex-col gap-3 p-4">
        <div class="flex items-center justify-between">
          <div>
            <h2 class="text-[13.5px] font-semibold text-v2-text-text-base">
              {tr("Active Session Instruction Entries", "Entradas de Instrução da Sessão Ativa")}
            </h2>
            <p class="text-[11.5px] text-v2-text-text-muted">
              {workbench.targetSessionID()
                ? tr("Injected dynamically into the currently open session.", "Injetadas dinamicamente na sessão aberta atual.")
                : tr("Open an active session to view and attach per-session instruction entries.", "Abra uma sessão ativa para gerenciar instruções por sessão.")}
            </p>
          </div>
          <span data-slot="agents-badge">{state.sessionEntries.length}</span>
        </div>

        <Show when={workbench.targetSessionID()}>
          <form class="flex flex-wrap gap-2" onSubmit={(e) => void addSessionEntry(e)}>
            <input
              type="text"
              value={state.newKey}
              onInput={(e) => setState("newKey", e.currentTarget.value)}
              placeholder={tr("Key (e.g. coding-style)", "Chave (ex: estilo)")}
              class="h-8 w-[180px] rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 font-mono text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
            />
            <input
              type="text"
              value={state.newValue}
              onInput={(e) => setState("newValue", e.currentTarget.value)}
              placeholder={tr("Instruction value...", "Conteúdo da instrução...")}
              class="h-8 min-w-[200px] flex-1 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
            />
            <Button type="submit" variant="contrast" size="small" disabled={state.savingEntry}>
              <PlusSmallIcon size={13} />
              <span>{tr("Add Entry", "Adicionar")}</span>
            </Button>
          </form>

          <Show when={state.sessionEntries.length > 0}>
            <div class="flex flex-col gap-1.5">
              <For each={state.sessionEntries}>
                {(entry) => (
                  <div class="flex items-start justify-between gap-2 rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-3 py-2">
                    <div class="min-w-0">
                      <div class="font-mono text-[12px] font-semibold text-v2-text-text-base">{entry.key}</div>
                      <div class="mt-0.5 text-[12px] text-v2-text-text-muted">
                        {typeof entry.value === "string" ? entry.value : JSON.stringify(entry.value)}
                      </div>
                    </div>
                    <Button
                      variant="ghost-muted"
                      size="small"
                      class="text-v2-state-fg-danger"
                      onClick={() => void removeSessionEntry(entry.key)}
                    >
                      {tr("Remove", "Remover")}
                    </Button>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </section>
    </ManagementPageShell>
  )
}
