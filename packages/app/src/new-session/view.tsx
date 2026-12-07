import { useDialog } from "@opencode/ui/context/dialog"
import { Tooltip } from "@opencode/ui/tooltip"
import { Icon } from "@opencode/ui/icon"
import { Show, createMemo, createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import { getFilename } from "@opencode/util/path"
import { displayName } from "@opencode/ui/project-avatar"
import { Schema } from "effect"
import { createPresence } from "@/runtime/presence"
import { Composer } from "@/composer/composer"
import { ComposerDropzone } from "@/composer/dropzone"
import type { ComposerModel } from "@/composer/model"
import type { PromptProject, PromptProjectController } from "@/new-session/project/selector"
import type { useNewSessionLocationDialog } from "@/new-session/location/dialog"
import { useLanguage } from "@/runtime/i18n/language"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { useWorkspaceLocation } from "@/workspaces/location"
import { useProviders } from "@/providers/catalog/providers"
import { NEW_SESSION_CONTENT_WIDTH } from "@/new-session/layout"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { Persistence } from "@/runtime/persistence/schema"
import { useSettings } from "@/settings/model"
import { ExplorerIcon, GitBranchIcon } from "@/workbench/icons"
import { LaptopDeviceIcon } from "@/agents-window/icons"
import type { NewSessionWorkspaceController } from "./workspace/controller"
import { NewSessionBranch } from "./workspace/selector"
import { NewSessionBrickBreaker } from "./brick-breaker"
import { NewSessionPinBoard, type PinBoardHandle } from "./pin-board"
import { NewSessionWordmark, type LodgerBall } from "./wordmark"

const providerTipDismissalDuration = 30 * 24 * 60 * 60 * 1000

export const WorkspaceOnboardingSchema = Persistence.struct({
  used: Schema.Boolean,
})

export const ProviderTipSchema = Persistence.struct({
  dismissedAt: Schema.Finite,
})

type WordmarkState = {
  box?: HTMLDivElement
  mode: "flat" | "open" | "closing"
  game: boolean
}

type BrickBreakerHandles = {
  board?: PinBoardHandle
  ball?: LodgerBall
}

export function NewSessionView(props: {
  composer: ComposerModel
  project: PromptProjectController
  workspace: NewSessionWorkspaceController
  location: ReturnType<typeof useNewSessionLocationDialog>
}) {
  const [onboarding, setOnboarding, , onboardingReady] = persisted(
    Persist.global("workspace-onboarding"),
    WorkspaceOnboardingSchema,
    { used: false },
  )

  const settings = useSettings()
  const { tr } = useOnethyI18n()

  const [wordmark, setWordmark] = createStore<WordmarkState>({ mode: "flat", game: false })

  const location = (project?: PromptProject) =>
    props.location({
      project,
      onWorkspace: (value) => {
        if (value !== "main") setOnboarding("used", true)
      },
    })

  // Imperative handles for the brick breaker; they are not reactive state.
  const handles: BrickBreakerHandles = {}
  let panel!: HTMLDivElement

  const workspaceModeLabel = () => {
    if (!props.workspace.bar.visible()) return tr("Local", "Local")
    const val = props.workspace.selection.value()

    if (val === "main") return tr("Branch", "Branch")
    if (val === "create") return tr("New Worktree", "Nova Worktree")

    return getFilename(val) || tr("Worktree", "Worktree")
  }

  return (
    <div class="@container relative flex flex-col min-h-0 h-full flex-1">
      <div
        ref={panel}
        data-component="new-session"
        class="relative isolate flex-1 min-h-0 overflow-hidden bg-v2-background-bg-base"
      >
        <ComposerDropzone
          active={props.composer.state.drag === "active"}
          input={props.composer.model.selection.current()?.capabilities.input}
        />
        <div class="absolute inset-x-0 top-[21%] flex justify-center px-6">
          <div class={NEW_SESSION_CONTENT_WIDTH}>
            <div class="mb-6 flex flex-col items-center gap-2.5 text-center">
              <div class="opacity-85">
                <NewSessionWordmark
                  ref={(box) => setWordmark("box", box)}
                  sound={settings.sounds.interfaceEnabled}
                  onOpen={() => setWordmark("mode", "open")}
                  onClose={() => setWordmark("mode", "closing")}
                  onFlat={() => setWordmark("mode", "flat")}
                  onPlay={(ball) => {
                    handles.ball = ball
                    setWordmark("game", true)
                  }}
                />
              </div>
              <h1 class="text-[24px] font-semibold tracking-[-0.025em] text-v2-text-text-base">
                {tr("Let's ship something", "Vamos construir algo incrível")}
              </h1>
            </div>

            <div class="flex flex-col gap-3">
              <div data-slot="new-session-composer" class="flex flex-col">
                {/* Signature Agents Window attached Context Strip atop the Composer */}
                <Show
                  when={props.project.selected()}
                  fallback={
                    <div class="flex items-end ps-2">
                      <div data-slot="agents-context-strip">
                        <span data-slot="agents-context-chip" class="cursor-default">
                          <LaptopDeviceIcon size={13} class="text-v2-icon-icon-muted" />
                          <span>{tr("This Computer", "Este Computador")}</span>
                        </span>

                        <button
                          type="button"
                          data-slot="agents-context-chip"
                          data-action="prompt-project"
                          onClick={() => location()}
                          title={tr("Select or open a project folder", "Selecionar ou abrir uma pasta de projeto")}
                        >
                          <ExplorerIcon size={13} class="text-v2-icon-icon-muted" />
                          <span class="max-w-[200px] truncate text-v2-text-text-muted">
                            {tr("No project (Free chat)", "Sem projeto (Chat livre)")}
                          </span>
                        </button>
                      </div>
                    </div>
                  }
                >
                  {(project) => (
                    <div class="flex items-end ps-2">
                      <div data-slot="agents-context-strip">
                        <span data-slot="agents-context-chip" class="cursor-default">
                          <LaptopDeviceIcon size={13} class="text-v2-icon-icon-muted" />
                          <span>{tr("This Computer", "Este Computador")}</span>
                        </span>

                        <button
                          type="button"
                          data-slot="agents-context-chip"
                          data-action="prompt-project"
                          onClick={() => location()}
                          title={props.workspace.project.root()}
                        >
                          <ExplorerIcon size={13} class="text-v2-icon-icon-muted" />
                          <span class="max-w-[160px] truncate text-v2-text-text-base">{displayName(project())}</span>
                        </button>

                        <button
                          type="button"
                          data-slot="agents-context-chip"
                          onClick={() => location(project())}
                          title={tr("Switch branch or worktree mode", "Alternar modo de branch ou worktree")}
                        >
                          <GitBranchIcon size={13} class="text-v2-icon-icon-muted" />
                          <span>{workspaceModeLabel()}</span>
                          <Show when={onboardingReady() && !onboarding.used && props.workspace.bar.visible()}>
                            <span
                              data-slot="workspace-onboarding-dot"
                              aria-hidden="true"
                              class="size-1.5 shrink-0 rounded-full bg-v2-text-text-accent"
                            />
                          </Show>
                        </button>

                        <div class="flex items-center">
                          <NewSessionBranch
                            workspace={props.workspace}
                            onDone={props.composer.restoreFocus}
                            onWorktree={project().id && project().vcs === "git" ? () => location(project()) : undefined}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </Show>

                <div class="relative z-10">
                  <Composer model={props.composer} />
                </div>
              </div>
            </div>
          </div>
        </div>
        <Show when={wordmark.mode !== "flat" && wordmark.box}>
          {(logo) => (
            <NewSessionPinBoard
              logo={logo()}
              sound={settings.sounds.interfaceEnabled}
              entrance="chain"
              closing={wordmark.mode === "closing"}
              ref={(board) => (handles.board = board)}
            />
          )}
        </Show>
        <Show when={wordmark.game && handles.board && handles.ball && { board: handles.board, ball: handles.ball }}>
          {(game) => (
            <NewSessionBrickBreaker
              panel={panel}
              board={game().board}
              ball={game().ball}
              sound={settings.sounds.interfaceEnabled}
              onDone={() => {
                setWordmark("game", false)
                props.composer.restoreFocus()
              }}
            />
          )}
        </Show>
        <NewSessionTips selection={props.composer.model.selection} onDone={props.composer.restoreFocus} />
      </div>
    </div>
  )
}

function NewSessionTips(props: { selection: ComposerModel["model"]["selection"]; onDone: () => void }) {
  const language = useLanguage()
  const dialog = useDialog()
  const sdk = useWorkspaceLocation()
  const providers = useProviders(() => sdk().directory)

  const [providerState, setProviderState, , providerReady] = persisted(
    Persist.global("new-session.provider-tip"),
    ProviderTipSchema,
    { dismissedAt: 0 },
  )

  const providerVisible = createMemo(
    () =>
      providerReady() &&
      providers.anyConnection() === false &&
      Date.now() - providerState.dismissedAt >= providerTipDismissalDuration,
  )

  const tip = providerVisible
  const [ref, setRef] = createSignal<HTMLDivElement>()

  const presence = createPresence({
    show: tip,
    element: () => ref() ?? null,
  })

  const open = () => {
    if (!tip()) return

    void import("@/providers/connect/dialog").then(({ DialogConnectProvider }) => {
      void dialog.show(() => (
        <DialogConnectProvider directory={sdk().directory} selection={props.selection} onDone={props.onDone} />
      ))
    })
  }

  const dismiss = () => {
    if (!tip()) return

    setProviderState("dismissedAt", Date.now())
  }

  return (
    <Show when={presence.present()}>
      <div class="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-10">
        <div
          ref={setRef}
          data-component="new-session-tip"
          data-visible={tip()}
          class="group/new-session-tip pointer-events-auto relative flex h-6 max-w-full items-center transition-[opacity,transform] duration-[250ms] ease-[cubic-bezier(0.215,0.61,0.355,1)] motion-reduce:transition-none"
          classList={{ "data-[visible=false]:animate-out fade-out slide-out-to-bottom-4": true }}
        >
          <button
            type="button"
            class="flex h-6 min-w-0 items-center rounded-[4px] pl-1.5 text-[13px] leading-text-compact tracking-[-0.04px] text-v2-text-text-faint transition-[background-color,color] duration-150 ease-in-out hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-muted focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:text-v2-text-text-muted focus-visible:outline-none"
            onClick={open}
          >
            <span class="truncate">{language.t("home.providerTip")}</span>
            <span class="flex size-6 shrink-0 items-center justify-center" aria-hidden="true">
              <Icon name="chevron-down" size="small" class="-rotate-90" />
            </span>
          </button>
          <Tooltip
            class="hover-reveal absolute left-full top-0 flex h-6 w-7 items-center justify-end delay-0 duration-0 group-hover/new-session-tip:delay-[250ms] group-hover/new-session-tip:duration-150 group-hover/new-session-tip:opacity-100 focus-within:delay-0 focus-within:duration-0 focus-within:opacity-100"
            placement="top"
            openDelay={800}
            value={language.t("common.dismiss")}
          >
            <button
              type="button"
              class="flex size-6 items-center justify-center rounded-[4px] text-v2-icon-icon-muted transition-[background-color,color] duration-150 ease-in-out hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-icon-icon-base focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:text-v2-icon-icon-base focus-visible:outline-none"
              aria-label={language.t("common.dismiss")}
              onClick={dismiss}
            >
              <Icon name="xmark-small" />
            </button>
          </Tooltip>
        </div>
      </div>
    </Show>
  )
}
