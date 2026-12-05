import { Show, type JSX, type ParentProps } from "solid-js"

export function ManagementPageShell(
  props: ParentProps<{
    title: string
    subtitle: string
    icon?: JSX.Element
    badge?: string
    actions?: JSX.Element
    toolbar?: JSX.Element
    notice?: JSX.Element
  }>,
) {
  return (
    <div
      data-slot="agents-mgmt-page"
      class="flex min-h-0 flex-1 flex-col self-stretch overflow-hidden"
    >
      <div class="shrink-0 border-b border-v2-border-border-muted bg-v2-background-bg-base px-6 pt-5 pb-4">
        <div class="mx-auto flex w-full max-w-[1080px] flex-col gap-3">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="flex min-w-0 items-start gap-3">
              <Show when={props.icon}>
                <div class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border border-v2-border-border-base bg-v2-background-bg-layer-01 text-v2-icon-icon-base">
                  {props.icon}
                </div>
              </Show>
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  <h1 class="text-[18px] font-semibold tracking-[-0.02em] text-v2-text-text-base">
                    {props.title}
                  </h1>
                  <Show when={props.badge}>
                    {(badge) => <span data-slot="agents-badge">{badge()}</span>}
                  </Show>
                </div>
                <p class="mt-0.5 text-[12.5px] text-v2-text-text-muted">{props.subtitle}</p>
              </div>
            </div>

            <Show when={props.actions}>
              <div class="flex shrink-0 flex-wrap items-center gap-2">{props.actions}</div>
            </Show>
          </div>

          <Show when={props.toolbar}>
            <div class="flex flex-wrap items-center gap-2">{props.toolbar}</div>
          </Show>

          <Show when={props.notice}>{props.notice}</Show>
        </div>
      </div>

      <div data-scrollable class="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div class="mx-auto flex w-full max-w-[1080px] flex-col gap-4">{props.children}</div>
      </div>
    </div>
  )
}
