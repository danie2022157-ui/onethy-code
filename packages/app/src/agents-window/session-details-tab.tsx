import { batch, createEffect, createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { FileDiffInfo } from "@opencode/client/promise"
import { FileIcon } from "@opencode/ui/file-icon"
import { Loader } from "@opencode/ui/loader"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { sessionTitle } from "@/session/title"
import { useWorkbench } from "@/workbench/state"
import { useAgentsWindow } from "./state"

export function AuxSessionDetailsTab() {
  const workbench = useWorkbench()
  const agentsWindow = useAgentsWindow()
  const { tr, relativeTime } = useOnethyI18n()

  const [state, setState] = createStore<{
    diffs: readonly FileDiffInfo[]
    loading: boolean
    error: string | undefined
  }>({
    diffs: [],
    loading: false,
    error: undefined,
  })

  let gen = 0

  const session = createMemo(() => workbench.activeSession())

  createEffect(() => {
    const ctx = workbench.activeServerCtx()
    const current = session()

    if (!ctx || !current) {
      batch(() => {
        setState("diffs", [])
        setState("loading", false)
        setState("error", undefined)
      })

      return
    }

    const requestGen = ++gen
    setState("loading", true)

    void ctx.sdk.api.session
      .diff({ sessionID: current.id })
      .then((res) => {
        if (requestGen !== gen) return
        batch(() => {
          setState("diffs", res)
          setState("loading", false)
          setState("error", undefined)
        })
      })
      .catch((err) => {
        if (requestGen !== gen) return
        batch(() => {
          setState("diffs", [])
          setState("loading", false)
          setState("error", err instanceof Error ? err.message : String(err))
        })
      })
  })

  const totals = createMemo(() =>
    state.diffs.reduce(
      (acc, entry) => ({
        additions: acc.additions + entry.additions,
        deletions: acc.deletions + entry.deletions,
      }),
      { additions: 0, deletions: 0 },
    ),
  )

  return (
    <div data-scrollable class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-[12px]">
      <Show
        when={session()}
        fallback={
          <div class="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center text-v2-text-text-faint">
            <div class="text-[13px] font-medium text-v2-text-text-muted">
              {tr("No active session selected", "Nenhuma sessão ativa selecionada")}
            </div>
            <p class="max-w-[260px] text-[11.5px]">
              {tr(
                "Open a session from the left sidebar to inspect its metadata, context usage, and modified files.",
                "Abra uma sessão na barra lateral esquerda para ver metadados, uso de contexto e arquivos modificados.",
              )}
            </p>
          </div>
        }
      >
        {(active) => (
          <>
            <section data-slot="agents-mgmt-card" class="flex flex-col gap-2 p-3">
              <div class="flex items-center justify-between gap-2">
                <span class="truncate text-[13px] font-semibold text-v2-text-text-base">
                  {sessionTitle(active().title) || tr("New session", "Nova sessão")}
                </span>
                <span data-slot="agents-badge" data-tone={workbench.activeServerCtx()?.data.session.status(active().id) === "running" ? "accent" : undefined}>
                  {workbench.activeServerCtx()?.data.session.status(active().id) ?? "idle"}
                </span>
              </div>

              <div class="grid grid-cols-2 gap-2 text-[11.5px]">
                <div class="flex flex-col gap-0.5">
                  <span class="text-v2-text-text-faint">{tr("Session ID", "ID da Sessão")}</span>
                  <span class="truncate font-mono text-v2-text-text-muted" title={active().id}>
                    {active().id}
                  </span>
                </div>
                <div class="flex flex-col gap-0.5">
                  <span class="text-v2-text-text-faint">{tr("Updated", "Atualizada")}</span>
                  <span class="text-v2-text-text-muted">
                    {relativeTime(active().time.updated ?? active().time.created)}
                  </span>
                </div>
                <div class="col-span-2 flex flex-col gap-0.5">
                  <span class="text-v2-text-text-faint">{tr("Workspace", "Workspace")}</span>
                  <span class="truncate font-mono text-v2-text-text-muted" title={active().location.directory}>
                    {active().location.directory}
                  </span>
                </div>
                <Show when={workbench.activeModel()}>
                  {(model) => (
                    <div class="col-span-2 flex flex-col gap-0.5">
                      <span class="text-v2-text-text-faint">{tr("Active Model", "Modelo Ativo")}</span>
                      <span class="truncate text-v2-text-text-base">
                        {model().name ?? `${model().providerID}/${model().modelID}`}
                      </span>
                    </div>
                  )}
                </Show>
                <Show when={workbench.contextPercent() !== undefined}>
                  <div class="col-span-2 flex flex-col gap-1">
                    <div class="flex items-center justify-between">
                      <span class="text-v2-text-text-faint">{tr("Context Window", "Janela de Contexto")}</span>
                      <span class="font-mono text-v2-text-text-base">{Math.round(workbench.contextPercent() ?? 0)}%</span>
                    </div>
                    <div class="h-1.5 overflow-hidden rounded-full bg-v2-background-bg-layer-03">
                      <div
                        class="h-full rounded-full bg-v2-background-bg-accent"
                        style={{ width: `${Math.min(100, Math.max(0, workbench.contextPercent() ?? 0))}%` }}
                      />
                    </div>
                  </div>
                </Show>
              </div>
            </section>

            <section data-slot="agents-mgmt-card" class="flex flex-col gap-2 p-3">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[12px] font-semibold text-v2-text-text-base">
                  {tr("Modified Files ({{count}})", "Arquivos Modificados ({{count}})", { count: state.diffs.length })}
                </span>
                <Show when={state.diffs.length > 0}>
                  <span class="font-mono text-[11px]">
                    <span class="text-v2-state-fg-success">+{totals().additions}</span>{" "}
                    <span class="text-v2-state-fg-danger">-{totals().deletions}</span>
                  </span>
                </Show>
              </div>

              <Show when={state.loading}>
                <div class="flex items-center gap-2 py-2 text-v2-text-text-faint">
                  <Loader class="size-3.5" />
                  <span>{tr("Loading diff summary...", "Carregando resumo de alterações...")}</span>
                </div>
              </Show>

              <Show when={state.error}>
                {(err) => <div class="text-[11.5px] text-v2-state-fg-danger">{err()}</div>}
              </Show>

              <Show
                when={!state.loading && state.diffs.length > 0}
                fallback={
                  <Show when={!state.loading}>
                    <div class="py-2 text-[11.5px] text-v2-text-text-faint">
                      {tr("No files modified in this session yet.", "Nenhum arquivo modificado nesta sessão ainda.")}
                    </div>
                  </Show>
                }
              >
                <div class="flex flex-col gap-1">
                  <For each={state.diffs}>
                    {(entry) => (
                      <button
                        type="button"
                        class="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-start hover:bg-v2-overlay-simple-overlay-hover"
                        onClick={() => agentsWindow.openAuxFile(entry.file)}
                      >
                        <span class="flex min-w-0 items-center gap-2">
                          <FileIcon node={{ path: entry.file, type: "file" }} class="size-3.5 shrink-0" />
                          <span class="truncate font-mono text-[11.5px] text-v2-text-text-base" title={entry.file}>
                            {entry.file}
                          </span>
                        </span>
                        <span class="shrink-0 font-mono text-[11px]">
                          <span class="text-v2-state-fg-success">+{entry.additions}</span>{" "}
                          <span class="text-v2-state-fg-danger">-{entry.deletions}</span>
                        </span>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </section>
          </>
        )}
      </Show>
    </div>
  )
}
