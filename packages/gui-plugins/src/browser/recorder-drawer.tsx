import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { createSignal, For, Show } from "solid-js"
import { generatePlaywrightTest, summarizeRecordedFlow, type RecordedStep } from "./flow-recorder"

/** Flow recorder drawer that records user interactions and exports Playwright tests or prompts for the AI. */
export function RecorderDrawer(props: {
  recording: boolean
  steps: readonly RecordedStep[]
  onToggleRecording: () => void
  onClear: () => void
  onCopy: (code: string) => void
  onSendToAI: (summary: string) => void
  onClose: () => void
}) {
  const [view, setView] = createSignal<"steps" | "code">("steps")
  const code = () => generatePlaywrightTest(props.steps)

  return (
    <section
      data-component="browser-recorder-drawer"
      class="h-[220px] shrink-0 flex flex-col border-t border-v2-border-border-muted bg-v2-background-bg-base text-12-regular"
    >
      <div class="h-9 shrink-0 flex items-center gap-1.5 px-2.5 border-b-[0.5px] border-v2-border-border-muted bg-v2-background-bg-layer-01">
        <span
          class="size-2 rounded-full shrink-0"
          classList={{
            "bg-red-500 animate-pulse": props.recording,
            "bg-v2-text-text-muted": !props.recording,
          }}
        />
        <span class="font-medium text-v2-text-text-base">
          {props.recording ? `Recording (${props.steps.length})` : `Flow Recorder (${props.steps.length})`}
        </span>
        <Button size="small" variant={props.recording ? "danger" : "contrast"} onClick={props.onToggleRecording}>
          {props.recording ? "Stop" : "Record"}
        </Button>
        <Button size="small" variant="ghost" disabled={props.steps.length === 0} onClick={props.onClear}>
          Clear
        </Button>
        <div class="ms-2 flex items-center gap-1">
          <Button
            size="small"
            variant={view() === "steps" ? "neutral" : "ghost"}
            onClick={() => setView("steps")}
          >
            Steps
          </Button>
          <Button
            size="small"
            variant={view() === "code" ? "neutral" : "ghost"}
            onClick={() => setView("code")}
          >
            Playwright Test
          </Button>
        </div>
        <div class="ms-auto flex items-center gap-1">
          <Button
            size="small"
            variant="ghost"
            disabled={props.steps.length === 0}
            onClick={() => props.onCopy(code())}
          >
            Copy Test
          </Button>
          <Button
            size="small"
            variant="contrast"
            disabled={props.steps.length === 0}
            onClick={() => props.onSendToAI(summarizeRecordedFlow(props.steps))}
          >
            Send Flow to AI
          </Button>
          <IconButton
            variant="ghost-muted"
            size="small"
            aria-label="Close recorder"
            onClick={props.onClose}
            icon={<Icon name="outline-xmark" />}
          />
        </div>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto p-2 font-mono text-[11px] leading-relaxed">
        <Show
          when={view() === "code"}
          fallback={
            <Show
              when={props.steps.length > 0}
              fallback={
                <div class="p-3 text-v2-text-text-muted">
                  Click Record and interact with the page (click, type, select, check, Enter) to capture a Playwright flow.
                </div>
              }
            >
              <div class="flex flex-col gap-1">
                <For each={props.steps}>
                  {(step, index) => (
                    <div class="flex items-center justify-between gap-2 rounded px-2 py-1 bg-v2-background-bg-layer-01">
                      <div class="min-w-0 flex-1 truncate">
                        <span class="me-2 text-v2-text-text-muted">{`${index() + 1}.`}</span>
                        <span class="text-v2-text-text-base">{step.label}</span>
                      </div>
                      <span class="shrink-0 truncate max-w-[45%] text-[10px] text-v2-text-text-muted">
                        {step.locator ?? step.url ?? ""}
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          }
        >
          <pre class="whitespace-pre-wrap break-words rounded bg-v2-background-bg-layer-01 p-2 text-v2-text-text-base">
            {code()}
          </pre>
        </Show>
      </div>
    </section>
  )
}
