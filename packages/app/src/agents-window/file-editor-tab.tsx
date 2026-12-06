import { batch, createEffect, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { getFilename } from "@opencode/util/path"
import { FileIcon } from "@opencode/ui/file-icon"
import { Loader } from "@opencode/ui/loader"
import { Tooltip } from "@opencode/ui/tooltip"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { usePlatform } from "@/runtime/platform/platform"
import { showToast } from "@/shell/notifications/toast"
import { SaveDiskIcon } from "@/workbench/icons"
import { useWorkbench } from "@/workbench/state"
import { ExternalOpenIcon } from "./icons"

export function AuxFileEditorTab(props: { path: string; line?: number }) {
  const workbench = useWorkbench()
  const platform = usePlatform()
  const { tr } = useOnethyI18n()

  const [state, setState] = createStore<{
    content: string
    savedContent: string
    loading: boolean
    saving: boolean
    error: string | undefined
  }>({
    content: "",
    savedContent: "",
    loading: false,
    saving: false,
    error: undefined,
  })

  let textareaRef: HTMLTextAreaElement | undefined
  let readGen = 0

  const dirty = () => state.content !== state.savedContent

  const loadFile = async () => {
    const ctx = workbench.activeServerCtx()
    const loc = workbench.activeLocation() ?? ctx?.data.location.default()

    if (!ctx || !loc) return
    const gen = ++readGen

    batch(() => {
      setState("loading", true)
      setState("error", undefined)
    })

    const res = await ctx.sdk.api.file
      .read({ path: props.path, location: loc })
      .then((data) => ({
        ok: true as const,
        text: typeof data === "string" ? data : new TextDecoder().decode(data),
      }))
      .catch((err) => ({
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      }))

    if (gen !== readGen) return

    batch(() => {
      setState("loading", false)

      if (!res.ok) {
        setState("error", res.error)

        return
      }

      setState("content", res.text)
      setState("savedContent", res.text)
      setState("error", undefined)
    })
  }

  createEffect(() => {
    void props.path
    void workbench.activeDirectory()
    void loadFile()
  })

  createEffect(() => {
    const line = props.line

    if (!line || state.loading || !textareaRef) return
    const lines = state.content.split("\n")
    const target = Math.max(1, Math.min(line, lines.length))
    const offset = lines.slice(0, target - 1).reduce((sum, item) => sum + item.length + 1, 0)
    textareaRef.focus()
    textareaRef.setSelectionRange(offset, offset)
  })

  const saveFile = async () => {
    const ctx = workbench.activeServerCtx()
    const loc = workbench.activeLocation() ?? ctx?.data.location.default()

    if (!ctx || !loc || state.saving) return
    setState("saving", true)

    const res = await ctx.sdk.api.experimental.file
      .write({
        path: props.path,
        location: loc,
        payload: new TextEncoder().encode(state.content),
      })
      .then(() => ({ ok: true as const }))
      .catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }))

    setState("saving", false)

    if (!res.ok) {
      showToast({
        variant: "error",
        title: tr("Failed to save file", "Falha ao salvar arquivo"),
        description: res.error,
      })

      return
    }

    setState("savedContent", state.content)
    workbench.bumpGitRevision()
    showToast({
      variant: "success",
      title: tr("Saved {{name}}", "Salvo: {{name}}", { name: getFilename(props.path) || props.path }),
    })
  }

  const lineCount = () => state.content.split("\n").length

  const revealInSystem = async () => {
    const dir = workbench.activeDirectory()

    if (!dir || !platform.revealPath) return
    const sep = dir.includes("\\") ? "\\" : "/"
    const full = props.path.startsWith("/") || /^[A-Za-z]:/.test(props.path) ? props.path : `${dir}${sep}${props.path}`
    await platform.revealPath(full)
  }

  return (
    <div class="flex min-h-0 flex-1 flex-col bg-v2-background-bg-base">
      <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-v2-border-border-muted bg-v2-background-bg-deep px-3">
        <div class="flex min-w-0 items-center gap-2">
          <FileIcon node={{ path: props.path, type: "file" }} class="size-3.5 shrink-0" />
          <span class="truncate font-mono text-[11.5px] text-v2-text-text-base" title={props.path}>
            {props.path}
          </span>
          <Show when={dirty()}>
            <span data-slot="agents-dot" data-tone="warning" title={tr("Unsaved changes", "Alterações não salvas")} />
          </Show>
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <span class="font-mono text-[10.5px] text-v2-text-text-faint">
            {lineCount()} {tr("lines", "linhas")}
          </span>
          <Tooltip placement="bottom" value={tr("Save file (Ctrl+S)", "Salvar arquivo (Ctrl+S)")}>
            <button
              type="button"
              data-slot="agents-titlebar-btn"
              disabled={!dirty() || state.saving}
              onClick={() => void saveFile()}
            >
              <SaveDiskIcon size={13} class={dirty() ? "text-v2-text-text-accent" : undefined} />
            </button>
          </Tooltip>
          <Show when={platform.platform === "desktop" && !platform.windowRemote && Boolean(platform.revealPath)}>
            <Tooltip placement="bottom" value={tr("Reveal in File Manager", "Mostrar no Explorador")}>
              <button
                type="button"
                data-slot="agents-titlebar-btn"
                onClick={() => void revealInSystem()}
              >
                <ExternalOpenIcon size={13} />
              </button>
            </Tooltip>
          </Show>
        </div>
      </div>

      <Show
        when={!state.loading}
        fallback={
          <div class="flex flex-1 items-center justify-center gap-2 text-[12px] text-v2-text-text-muted">
            <Loader class="size-4" />
            <span>{tr("Reading file...", "Carregando arquivo...")}</span>
          </div>
        }
      >
        <Show
          when={!state.error}
          fallback={
            <div class="p-4">
              <div class="rounded-lg border border-v2-state-border-danger bg-v2-state-bg-danger p-3 text-[12px] text-v2-state-fg-danger">
                <div>{state.error}</div>
                <button type="button" class="mt-2 underline" onClick={() => void loadFile()}>
                  {tr("Retry", "Tentar novamente")}
                </button>
              </div>
            </div>
          }
        >
          <textarea
            ref={textareaRef}
            data-scrollable
            spellcheck={false}
            value={state.content}
            onInput={(e) => setState("content", e.currentTarget.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault()
                void saveFile()
              }
            }}
            class="min-h-0 flex-1 resize-none overflow-y-auto bg-v2-background-bg-base p-3 font-mono text-[12.5px] leading-[1.6] text-v2-text-text-base focus:outline-none"
          />
        </Show>
      </Show>
    </div>
  )
}
