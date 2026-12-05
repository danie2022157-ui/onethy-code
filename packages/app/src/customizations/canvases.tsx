import { batch, createEffect, createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { FileSystemEntry } from "@opencode/client/promise"
import { getFilename } from "@opencode/util/path"
import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { showToast } from "@/shell/notifications/toast"
import { useWorkbench } from "@/workbench/state"
import { CanvasBoardIcon, PlusSmallIcon } from "@/agents-window/icons"
import { ManagementPageShell } from "./page-shell"

const CANVASES_DIR = ".omnicode/canvases"

const DEFAULT_CANVAS_TEMPLATE = `# Architecture Canvas

## Goals
- Define components and interfaces
- Track open architectural decisions

## Workstreams
- [ ] Core domain model
- [ ] API contracts
- [ ] UI integration

## Notes
Use this visual workspace board to organize specs and reference it from any OnethyCode session.
`

export function CustomizationsCanvasesView() {
  const workbench = useWorkbench()
  const { tr } = useOnethyI18n()

  const [state, setState] = createStore<{
    files: readonly FileSystemEntry[]
    selectedPath: string | undefined
    content: string
    savedContent: string
    loadingList: boolean
    loadingFile: boolean
    saving: boolean
    mode: "split" | "edit" | "preview"
    showCreate: boolean
    newName: string
  }>({
    files: [],
    selectedPath: undefined,
    content: "",
    savedContent: "",
    loadingList: false,
    loadingFile: false,
    saving: false,
    mode: "split",
    showCreate: false,
    newName: "",
  })

  const location = createMemo(() => {
    const ctx = workbench.activeServerCtx()

    if (!ctx) return undefined

    return workbench.activeLocation() ?? ctx.data.location.default()
  })

  const loadList = async () => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return
    setState("loadingList", true)

    const entries = await ctx.sdk.api.file
      .list({ path: CANVASES_DIR, location: loc })
      .then((res) => res.data.filter((item) => item.type === "file" && item.path.endsWith(".md")))
      .catch(() => [] as FileSystemEntry[])

    batch(() => {
      setState("files", entries)
      setState("loadingList", false)
      if (!state.selectedPath && entries[0]) {
        setState("selectedPath", entries[0].path)
      }
    })
  }

  const loadCanvas = async (path: string) => {
    const ctx = workbench.activeServerCtx()
    const loc = location()

    if (!ctx || !loc) return
    setState("loadingFile", true)

    const text = await ctx.sdk.api.file
      .read({ path, location: loc })
      .then((data) => (typeof data === "string" ? data : new TextDecoder().decode(data)))
      .catch(() => "")

    batch(() => {
      setState("content", text)
      setState("savedContent", text)
      setState("loadingFile", false)
    })
  }

  createEffect(() => {
    void location()
    void loadList()
  })

  createEffect(() => {
    const path = state.selectedPath

    if (!path) return
    void loadCanvas(path)
  })

  const createCanvas = async (event: SubmitEvent) => {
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
    const path = `${CANVASES_DIR}/${slug}.canvas.md`
    const initial = `# ${state.newName.trim()}\n\n${DEFAULT_CANVAS_TEMPLATE.replace(/^# .*\n+/, "")}`

    setState("saving", true)
    const ok = await ctx.sdk.api.experimental.file
      .write({
        path,
        location: loc,
        payload: new TextEncoder().encode(initial),
      })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to create canvas", "Falha ao criar canvas"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("saving", false)

    if (!ok) return
    batch(() => {
      setState("showCreate", false)
      setState("newName", "")
      setState("selectedPath", path)
    })
    showToast({ variant: "success", title: tr("Canvas created", "Canvas criado"), description: path })
    await loadList()
    await loadCanvas(path)
  }

  const saveCanvas = async () => {
    const ctx = workbench.activeServerCtx()
    const loc = location()
    const path = state.selectedPath

    if (!ctx || !loc || !path || state.saving) return
    setState("saving", true)

    const ok = await ctx.sdk.api.experimental.file
      .write({
        path,
        location: loc,
        payload: new TextEncoder().encode(state.content),
      })
      .then(() => true)
      .catch((err) => {
        showToast({
          variant: "error",
          title: tr("Failed to save canvas", "Falha ao salvar canvas"),
          description: err instanceof Error ? err.message : String(err),
        })

        return false
      })

    setState("saving", false)

    if (!ok) return
    setState("savedContent", state.content)
    showToast({ variant: "success", title: tr("Canvas saved", "Canvas salvo") })
  }

  const sections = createMemo(() => {
    const raw = state.content
    const blocks = raw.split(/\n(?=##\s+)/g).filter((b) => b.trim().length > 0)

    return blocks.map((block) => {
      const lines = block.split("\n")
      const heading = lines[0]?.replace(/^#+\s*/, "") || tr("Untitled Card", "Card sem título")
      const body = lines.slice(1).join("\n").trim()

      return { heading, body }
    })
  })

  const dirty = () => state.content !== state.savedContent

  return (
    <ManagementPageShell
      title={tr("Canvases", "Canvases")}
      subtitle={tr(
        "Create and organize visual architecture boards and spec cards persisted inside your workspace (.omnicode/canvases).",
        "Crie e organize quadros visuais de arquitetura e especificações salvos no workspace (.omnicode/canvases).",
      )}
      icon={<CanvasBoardIcon size={18} />}
      badge={`${state.files.length}`}
      actions={
        <>
          <Show when={state.selectedPath}>
            {(path) => (
              <Button
                variant="ghost-muted"
                size="normal"
                onClick={() => {
                  workbench.insertComposerText(`@${path()} `)
                  showToast({ variant: "default", title: tr("Canvas linked in composer", "Canvas referenciado no composer") })
                }}
              >
                {tr("Link to Session", "Vincular à Sessão")}
              </Button>
            )}
          </Show>
          <Show when={dirty()}>
            <Button variant="contrast" size="normal" disabled={state.saving} onClick={() => void saveCanvas()}>
              {state.saving ? tr("Saving...", "Salvando...") : tr("Save Canvas", "Salvar Canvas")}
            </Button>
          </Show>
          <Button variant="contrast" size="normal" onClick={() => setState("showCreate", !state.showCreate)}>
            <PlusSmallIcon size={14} />
            <span>{tr("New Canvas", "Novo Canvas")}</span>
          </Button>
        </>
      }
      notice={
        <div class="rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2 text-[11.5px] text-v2-text-text-muted">
          {tr(
            "Canvases are stored as real workspace files under .omnicode/canvases/*.canvas.md so agents can read and update them. Realtime multi-user canvas sync is prepared for a future backend endpoint.",
            "Canvases são salvos como arquivos reais em .omnicode/canvases/*.canvas.md para que os agentes possam lê-los. Sincronização em tempo real aguarda endpoint futuro de Canvas no backend.",
          )}
        </div>
      }
    >
      <Show when={state.showCreate}>
        <form data-slot="agents-mgmt-card" class="flex flex-wrap items-end gap-3 p-4" onSubmit={(e) => void createCanvas(e)}>
          <label class="flex min-w-[240px] flex-1 flex-col gap-1 text-[12px]">
            <span class="text-v2-text-text-muted">{tr("Canvas Name", "Nome do Canvas")}</span>
            <input
              type="text"
              required
              value={state.newName}
              placeholder={tr("e.g. System Architecture", "ex: Arquitetura do Sistema")}
              onInput={(e) => setState("newName", e.currentTarget.value)}
              class="h-8 rounded-md border border-v2-border-border-base bg-v2-background-bg-base px-2.5 text-[12px] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
            />
          </label>
          <Button type="button" variant="ghost-muted" size="small" onClick={() => setState("showCreate", false)}>
            {tr("Cancel", "Cancelar")}
          </Button>
          <Button type="submit" variant="contrast" size="small" disabled={state.saving}>
            {tr("Create", "Criar")}
          </Button>
        </form>
      </Show>

      <Show when={state.loadingList}>
        <div class="flex items-center gap-2 py-6 text-[12px] text-v2-text-text-muted">
          <Loader class="size-4" />
          <span>{tr("Loading canvases...", "Carregando canvases...")}</span>
        </div>
      </Show>

      <Show
        when={state.files.length > 0}
        fallback={
          <Show when={!state.loadingList}>
            <div data-slot="agents-mgmt-card" class="flex flex-col items-center gap-2 py-12 text-center">
              <CanvasBoardIcon size={28} class="text-v2-icon-icon-faint" />
              <div class="text-[13.5px] font-medium text-v2-text-text-base">
                {tr("No canvases in this workspace yet", "Nenhum canvas neste workspace ainda")}
              </div>
              <p class="max-w-[400px] text-[12px] text-v2-text-text-muted">
                {tr(
                  "Create a canvas board to visually organize project specs, checklists, and design notes shared with your sessions.",
                  "Crie um canvas para organizar especificações, checklists e notas de arquitetura compartilhadas com suas sessões.",
                )}
              </p>
            </div>
          </Show>
        }
      >
        <div class="grid grid-cols-1 gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
          <div class="flex flex-col gap-1.5">
            <For each={state.files}>
              {(file) => (
                <button
                  type="button"
                  data-slot="agents-mgmt-card"
                  class="flex flex-col gap-0.5 px-3 py-2.5 text-start"
                  classList={{
                    "border-v2-border-border-focus bg-v2-background-bg-layer-02": state.selectedPath === file.path,
                  }}
                  onClick={() => setState("selectedPath", file.path)}
                >
                  <span class="truncate text-[12.5px] font-medium text-v2-text-text-base">
                    {(getFilename(file.path) || file.path).replace(/\.canvas\.md$|\.md$/i, "")}
                  </span>
                  <span class="truncate font-mono text-[10.5px] text-v2-text-text-faint">{file.path}</span>
                </button>
              )}
            </For>
          </div>

          <div data-slot="agents-mgmt-card" class="flex flex-col gap-3 p-4">
            <div class="flex items-center justify-between gap-2">
              <span class="truncate font-mono text-[12px] text-v2-text-text-muted">{state.selectedPath}</span>
              <div class="flex items-center gap-1 rounded-md border border-v2-border-border-base bg-v2-background-bg-base p-0.5 text-[11px]">
                <For each={["split", "edit", "preview"] as const}>
                  {(m) => (
                    <button
                      type="button"
                      class="rounded px-2 py-0.5 capitalize"
                      classList={{
                        "bg-v2-background-bg-layer-02 text-v2-text-text-base font-medium": state.mode === m,
                        "text-v2-text-text-faint hover:text-v2-text-text-base": state.mode !== m,
                      }}
                      onClick={() => setState("mode", m)}
                    >
                      {m}
                    </button>
                  )}
                </For>
              </div>
            </div>

            <div
              class="grid gap-3"
              classList={{
                "grid-cols-1 xl:grid-cols-2": state.mode === "split",
                "grid-cols-1": state.mode !== "split",
              }}
            >
              <Show when={state.mode !== "preview"}>
                <textarea
                  data-scrollable
                  rows={16}
                  value={state.content}
                  onInput={(e) => setState("content", e.currentTarget.value)}
                  class="min-h-[340px] w-full resize-y rounded-md border border-v2-border-border-base bg-v2-background-bg-base p-3 font-mono text-[12px] leading-[1.6] text-v2-text-text-base focus:border-v2-border-border-focus focus:outline-none"
                />
              </Show>

              <Show when={state.mode !== "edit"}>
                <div class="grid auto-rows-min grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <For each={sections()}>
                    {(card) => (
                      <div class="rounded-lg border border-v2-border-border-base bg-v2-background-bg-base p-3">
                        <div class="text-[12.5px] font-semibold text-v2-text-text-base">{card.heading}</div>
                        <pre class="mt-1.5 font-sans text-[12px] leading-[1.55] whitespace-pre-wrap text-v2-text-text-muted">
                          {card.body}
                        </pre>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          </div>
        </div>
      </Show>
    </ManagementPageShell>
  )
}
