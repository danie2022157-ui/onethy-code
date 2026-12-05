import { createMemo, createSignal, For, Show } from "solid-js"
import { Icon } from "@opencode/ui/icon"
import { Tooltip } from "@opencode/ui/tooltip"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { showToast } from "@/shell/notifications/toast"
import { parseUnifiedDiff } from "./git-utils"

export interface GitDiffViewerProps {
  readonly file: string
  readonly patch: string
  readonly additions?: number
  readonly deletions?: number
  readonly binary?: boolean
  readonly truncated?: boolean
  readonly staged?: boolean
  readonly loading?: boolean
  readonly onOpenFile?: () => void
  readonly onToggleStaged?: () => void
  readonly toggleLabel?: string
}

export function GitDiffViewer(props: GitDiffViewerProps) {
  const { tr } = useOnethyI18n()
  const [copied, setCopied] = createSignal(false)

  const lines = createMemo(() => parseUnifiedDiff(props.patch))

  const handleCopy = async () => {
    if (!props.patch) return
    await navigator.clipboard.writeText(props.patch).catch(() => undefined)
    setCopied(true)
    showToast({ variant: "success", title: tr("Patch copied", "Patch copiado") })
    setTimeout(() => setCopied(false), 1800)
  }

  return (
    <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-layer-01">
      <div class="flex shrink-0 items-center justify-between gap-2 border-b border-v2-border-border-muted bg-v2-background-bg-base px-3 py-2">
        <div class="flex min-w-0 items-center gap-2">
          <span class="truncate font-mono text-[12px] font-medium text-v2-text-text-base">{props.file}</span>
          <Show when={props.staged !== undefined}>
            <span class="shrink-0 rounded bg-v2-background-bg-layer-02 px-1.5 py-0.5 text-[10px] font-medium text-v2-text-text-muted">
              {props.staged ? "Staged" : tr("Working Tree", "Local")}
            </span>
          </Show>
          <Show when={(props.additions ?? 0) > 0 || (props.deletions ?? 0) > 0}>
            <span class="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
              <Show when={(props.additions ?? 0) > 0}>
                <span class="text-v2-state-fg-success">+{props.additions}</span>
              </Show>
              <Show when={(props.deletions ?? 0) > 0}>
                <span class="text-v2-state-fg-danger">-{props.deletions}</span>
              </Show>
            </span>
          </Show>
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <Show when={props.onToggleStaged && props.toggleLabel}>
            <button
              type="button"
              class="h-6.5 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 text-[11px] font-medium text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
              onClick={() => props.onToggleStaged?.()}
            >
              {props.toggleLabel}
            </button>
          </Show>
          <Show when={props.onOpenFile}>
            <Tooltip placement="bottom" value={tr("Open file in editor", "Abrir arquivo no editor")}>
              <button
                type="button"
                class="flex size-6.5 items-center justify-center rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-layer-01 text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                aria-label={tr("Open file", "Abrir arquivo")}
                onClick={() => props.onOpenFile?.()}
              >
                <Icon name="open-file" size="small" class="size-3.5" />
              </button>
            </Tooltip>
          </Show>
          <Show when={props.patch}>
            <Tooltip placement="bottom" value={tr("Copy unified patch", "Copiar patch unificado")}>
              <button
                type="button"
                class="flex h-6.5 items-center gap-1 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 text-[11px] text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                onClick={() => void handleCopy()}
              >
                <Icon name={copied() ? "check" : "copy"} size="small" class="size-3" />
                <span>{copied() ? tr("Copied", "Copiado") : tr("Copy", "Copiar")}</span>
              </button>
            </Tooltip>
          </Show>
        </div>
      </div>

      <Show when={props.truncated}>
        <div class="shrink-0 border-b border-v2-border-border-muted bg-v2-state-bg-warning px-3 py-1.5 text-[11px] text-v2-state-fg-warning">
          {tr("Diff output truncated (file exceeds 512 KB preview limit).", "Diff truncado (excede limite de 512 KB).")}
        </div>
      </Show>

      <div class="min-h-0 flex-1 overflow-auto bg-v2-background-bg-deep font-mono text-[12px] leading-[18px]">
        <Show
          when={!props.loading}
          fallback={
            <div class="flex h-full items-center justify-center p-6 text-[12px] font-sans text-v2-text-text-faint">
              {tr("Loading diff...", "Carregando diff...")}
            </div>
          }
        >
          <Show
            when={!props.binary}
            fallback={
              <div class="flex h-full items-center justify-center p-6 text-[12px] font-sans text-v2-text-text-faint">
                {tr("Binary file changed (no text diff preview).", "Arquivo binário alterado (sem visualização de texto).")}
              </div>
            }
          >
            <Show
              when={lines().length > 0}
              fallback={
                <div class="flex h-full items-center justify-center p-6 text-[12px] font-sans text-v2-text-text-faint">
                  {tr("No textual changes to display.", "Nenhuma alteração textual para exibir.")}
                </div>
              }
            >
              <div class="min-w-fit py-1">
                <For each={lines()}>
                  {(line) => {
                    const rowClass = () => {
                      if (line.kind === "add") return "bg-v2-state-bg-success/35 text-v2-text-text-base"
                      if (line.kind === "del") return "bg-v2-state-bg-danger/35 text-v2-text-text-base"
                      if (line.kind === "hunk") return "bg-v2-background-bg-layer-02 text-v2-state-fg-info"
                      if (line.kind === "meta") return "text-v2-text-text-faint"
                      return "text-v2-text-text-muted"
                    }

                    const sign = () => {
                      if (line.kind === "add") return "+"
                      if (line.kind === "del") return "-"
                      if (line.kind === "ctx") return " "
                      return ""
                    }

                    return (
                      <div class={`flex items-stretch px-2 whitespace-pre ${rowClass()}`}>
                        <span class="w-10 shrink-0 select-none pe-2 text-right text-[10.5px] text-v2-text-text-faint tabular-nums">
                          {line.oldLine ?? ""}
                        </span>
                        <span class="w-10 shrink-0 select-none pe-2 text-right text-[10.5px] text-v2-text-text-faint tabular-nums">
                          {line.newLine ?? ""}
                        </span>
                        <span
                          class="w-4 shrink-0 select-none text-center"
                          classList={{
                            "text-v2-state-fg-success font-semibold": line.kind === "add",
                            "text-v2-state-fg-danger font-semibold": line.kind === "del",
                          }}
                        >
                          {sign()}
                        </span>
                        <span class="min-w-0 flex-1 pe-3">{line.text}</span>
                      </div>
                    )
                  }}
                </For>
              </div>
            </Show>
          </Show>
        </Show>
      </div>
    </div>
  )
}
