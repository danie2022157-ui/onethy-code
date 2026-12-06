import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { getFilename } from "@opencode/util/path"
import { Icon } from "@opencode/ui/icon"
import { Loader } from "@opencode/ui/loader"
import { Tooltip } from "@opencode/ui/tooltip"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { usePlatform } from "@/runtime/platform/platform"
import type { ServerCtx } from "@/runtime/server/runtime"
import { showToast } from "@/shell/notifications/toast"
import { useWorkbench, type ShellRunInfo } from "../state"
import { parseAnsiSegments } from "./ansi-text"

function formatDuration(started: number, completed?: number) {
  const end = completed ?? Date.now()
  const ms = Math.max(0, end - started)
  if (ms < 1000) return `${ms} ms`
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(1)} s`
  const min = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return `${min}m ${rem}s`
}

export function AgentShellSurface(props: {
  shell: ShellRunInfo
  directory: string
  sessionID?: string
  sessionTitle?: string
  ctx: ServerCtx
  active: boolean
  onKill: () => Promise<void>
  onOpenSession?: () => void
  onOpenTerminalHere: () => Promise<void>
}) {
  const workbench = useWorkbench()
  const platform = usePlatform()
  const { tr } = useOnethyI18n()

  const [output, setOutput] = createSignal("")
  const [truncated, setTruncated] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [killing, setKilling] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>(undefined)

  let scrollBox: HTMLDivElement | undefined
  let cursor = 0
  let fetchGen = 0
  let disposed = false

  onCleanup(() => {
    disposed = true
  })

  const statusLabel = createMemo(() => {
    const s = props.shell.status
    if (s === "running") return tr("Running", "Executando")
    if (s === "exited") return tr("Completed", "Concluído")
    if (s === "timeout") return tr("Timeout", "Timeout")
    return tr("Terminated", "Encerrado")
  })

  const isFailed = createMemo(() => {
    const s = props.shell
    return s.status === "timeout" || s.status === "killed" || (s.status === "exited" && s.exit !== undefined && s.exit !== 0)
  })

  const segments = createMemo(() => parseAnsiSegments(output()))

  const loadDelta = async (reset = false) => {
    const id = props.shell.id
    const dir = props.directory
    const ctx = props.ctx
    const gen = reset ? ++fetchGen : fetchGen

    if (reset) {
      cursor = 0
      setOutput("")
      setTruncated(false)
      setError(undefined)
      setLoading(true)
    }

    const res = await ctx.sdk.api.shell
      .output({ id, location: { directory: dir }, cursor, limit: 256_000 })
      .then((out) => ({ ok: true as const, data: out.data }))
      .catch((err) => ({ ok: false as const, message: err instanceof Error ? err.message : String(err) }))

    if (disposed || gen !== fetchGen) return
    setLoading(false)

    if (!res.ok) {
      const cached = workbench.shellRuns(dir).find((item) => item.info.id === id)?.cachedOutput
      if (cached) {
        setOutput(cached.output)
        setTruncated(cached.truncated)
        setError(undefined)
        return
      }
      if (!output()) setError(res.message)
      return
    }

    const wasNearBottom =
      !scrollBox || scrollBox.scrollHeight - scrollBox.scrollTop - scrollBox.clientHeight < 40

    if (res.data.cursor > cursor && res.data.output) {
      const combined = cursor === 0 ? res.data.output : output() + res.data.output
      cursor = res.data.cursor
      setOutput(combined)
      setTruncated(res.data.truncated)
      workbench.recordShellRun(dir, props.shell, {
        output: combined,
        size: res.data.size,
        truncated: res.data.truncated,
      })
    } else if (cursor === 0 && res.data.size === 0) {
      cursor = res.data.cursor
      setTruncated(res.data.truncated)
    }

    if (wasNearBottom) {
      requestAnimationFrame(() => {
        if (scrollBox) scrollBox.scrollTop = scrollBox.scrollHeight
      })
    }
  }

  createEffect(() => {
    const id = props.shell.id
    const status = props.shell.status
    const active = props.active
    void id

    if (!active) return

    const cached = workbench.shellRuns(props.directory).find((item) => item.info.id === id)?.cachedOutput
    if (cached && cursor === 0) {
      setOutput(cached.output)
      setTruncated(cached.truncated)
    }

    void loadDelta(cursor === 0)

    if (status !== "running") return
    const timer = setInterval(() => {
      void loadDelta(false)
    }, 800)
    onCleanup(() => clearInterval(timer))
  })

  const handleKill = async () => {
    if (killing()) return
    setKilling(true)
    await props.onKill().finally(() => setKilling(false))
  }

  const handleCopy = async () => {
    const text = output()
    if (!text) {
      showToast({ variant: "default", title: tr("No output to copy", "Nenhuma saída para copiar") })
      return
    }
    const err = await (platform.writeClipboardText?.(text) ?? navigator.clipboard.writeText(text))
      .then(() => undefined)
      .catch((cause) => (cause instanceof Error ? cause.message : String(cause)))

    if (err) {
      showToast({ variant: "error", title: tr("Failed to copy", "Falha ao copiar"), description: err })
      return
    }
    showToast({ variant: "success", title: tr("Output copied", "Saída copiada") })
  }

  return (
    <div class="flex size-full min-h-0 flex-col bg-v2-background-bg-base text-v2-text-text-base">
      {/* Compact agent shell header */}
      <div class="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-v2-border-border-muted bg-v2-background-bg-layer-01/40 px-3 py-1 select-none">
        <div class="flex min-w-0 flex-1 items-center gap-2">
          <span
            class="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold"
            classList={{
              "bg-v2-background-bg-accent/15 text-v2-text-text-accent": props.shell.status === "running",
              "bg-v2-state-fg-danger/15 text-v2-state-fg-danger": isFailed(),
              "bg-v2-state-fg-success/15 text-v2-state-fg-success": props.shell.status === "exited" && !isFailed(),
            }}
          >
            <Show when={props.shell.status === "running"}>
              <span class="onethy-pulse-dot size-1.5 rounded-full bg-v2-background-bg-accent" />
            </Show>
            <span>
              {statusLabel()}
              <Show when={props.shell.exit !== undefined}>{` · exit ${props.shell.exit}`}</Show>
            </span>
          </span>

          <span class="truncate font-mono text-[11.5px] font-medium text-v2-text-text-base" title={props.shell.command}>
            $ {props.shell.command}
          </span>

          <span class="hidden shrink-0 rounded bg-v2-background-bg-layer-02 px-1.5 py-0.5 text-[10px] text-v2-text-text-muted md:inline" title={props.shell.cwd}>
            {getFilename(props.shell.cwd) || props.shell.cwd}
          </span>

          <Show when={props.sessionTitle}>
            {(title) => (
              <span class="hidden max-w-[160px] shrink-0 truncate rounded bg-v2-background-bg-layer-02 px-1.5 py-0.5 text-[10px] text-v2-text-text-accent lg:inline" title={title()}>
                {title()}
              </span>
            )}
          </Show>

          <span class="hidden shrink-0 font-mono text-[10px] text-v2-text-text-faint xl:inline">
            {formatDuration(props.shell.time.started, props.shell.time.completed)}
          </span>
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <Show when={props.shell.status === "running"}>
            <button
              type="button"
              disabled={killing()}
              class="flex h-6 items-center gap-1 rounded-[5px] border border-v2-state-fg-danger/35 bg-v2-state-fg-danger/10 px-2 text-[11px] font-medium text-v2-state-fg-danger transition-colors hover:bg-v2-state-fg-danger/20 disabled:opacity-50"
              onClick={() => void handleKill()}
            >
              <Show when={killing()} fallback={<Icon name="stop" size="small" class="size-3" />}>
                <Loader width={11} height={11} />
              </Show>
              <span>{tr("Kill", "Encerrar")}</span>
            </button>
          </Show>

          <Show when={props.sessionID && props.onOpenSession}>
            <Tooltip placement="top" value={tr("Go to AI session", "Ir para a sessão da IA")}>
              <button
                type="button"
                class="flex h-6 items-center gap-1 rounded-[5px] border border-v2-border-border-muted bg-v2-background-bg-base px-2 text-[11px] text-v2-text-text-base hover:border-v2-border-border-base hover:bg-v2-overlay-simple-overlay-hover"
                onClick={() => props.onOpenSession?.()}
              >
                <Icon name="bubble-5" size="small" class="size-3" />
                <span class="hidden sm:inline">{tr("Go to Session", "Ir para Sessão")}</span>
              </button>
            </Tooltip>
          </Show>

          <Tooltip placement="top" value={tr("Open an interactive terminal in this folder", "Abrir terminal interativo nesta pasta")}>
            <button
              type="button"
              class="flex h-6 items-center gap-1 rounded-[5px] border border-v2-border-border-muted bg-v2-background-bg-base px-2 text-[11px] text-v2-text-text-base hover:border-v2-border-border-base hover:bg-v2-overlay-simple-overlay-hover"
              onClick={() => void props.onOpenTerminalHere()}
            >
              <Icon name="plus" size="small" class="size-3" />
              <span class="hidden md:inline">{tr("Terminal Here", "Terminal Aqui")}</span>
            </button>
          </Tooltip>

          <Tooltip placement="top" value={tr("Copy output", "Copiar saída")}>
            <button
              type="button"
              class="flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-[11px] text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
              aria-label={tr("Copy output", "Copiar saída")}
              onClick={() => void handleCopy()}
            >
              <Icon name="outline-copy" size="small" class="size-3.5" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Live ANSI stream */}
      <div
        ref={scrollBox}
        data-slot="workbench-scroll"
        class="min-h-0 flex-1 overflow-auto bg-v2-background-bg-deep/70 p-3 font-mono text-[11.5px] leading-[1.55] select-text"
      >
        <Show when={error()}>
          {(msg) => <div class="mb-2 text-[11.5px] text-v2-state-fg-danger">{msg()}</div>}
        </Show>

        <Show when={truncated()}>
          <div class="mb-2 rounded border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-2.5 py-1 text-[11px] text-v2-state-fg-warning">
            {tr("Output truncated (showing up to 256 KB).", "Saída truncada (exibindo até 256 KB).")}
          </div>
        </Show>

        <Show
          when={output().length > 0}
          fallback={
            <div class="text-v2-text-text-faint">
              {loading()
                ? tr("Loading process output...", "Carregando saída do processo...")
                : props.shell.status === "running"
                  ? tr("Waiting for live output from agent command...", "Aguardando saída ao vivo do comando do agente...")
                  : tr("(no output)", "(sem saída)")}
            </div>
          }
        >
          <pre class="whitespace-pre-wrap break-words font-mono text-[11.5px] leading-[1.55]">
            <For each={segments()}>
              {(seg) => (
                <span
                  style={{
                    color: seg.color,
                    "font-weight": seg.bold ? "600" : undefined,
                    opacity: seg.dim ? "0.7" : undefined,
                  }}
                >
                  {seg.text}
                </span>
              )}
            </For>
          </pre>
        </Show>
      </div>
    </div>
  )
}
