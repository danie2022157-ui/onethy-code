import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Tooltip } from "@opencode/ui/tooltip"
import { For, Show } from "solid-js"
import type { BookmarkInventory } from "./connection"

/** Project-scoped bookmarks and auto-detected running localhost dev servers. */
export function BookmarksBar(props: {
  inventory: BookmarkInventory | undefined
  onNavigate: (url: string) => void
  onRemoveBookmark: (id: string) => void
  onRefresh: () => void
}) {
  const items = () => props.inventory?.items ?? []
  const ports = () => props.inventory?.ports ?? []

  return (
    <Show when={items().length > 0 || ports().length > 0}>
      <div
        data-component="browser-bookmarks-bar"
        class="shrink-0 flex items-center gap-1.5 overflow-x-auto px-3 py-1 border-b-[0.5px] border-v2-border-border-muted bg-v2-background-bg-base text-[11px]"
      >
        <For each={ports()}>
          {(port) => (
            <button
              type="button"
              onClick={() => props.onNavigate(port.url)}
              title={`Open ${port.url}`}
              class="shrink-0 flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-300 hover:bg-emerald-500/20"
            >
              <span class="size-1.5 rounded-full bg-emerald-400" />
              <span>{`${port.label} :${port.port}`}</span>
            </button>
          )}
        </For>
        <For each={items()}>
          {(item) => (
            <div class="group shrink-0 flex items-center gap-1 rounded-full border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-0.5 text-v2-text-text-base hover:bg-v2-background-bg-layer-02">
              <button
                type="button"
                onClick={() => props.onNavigate(item.url)}
                title={item.url}
                class="max-w-36 truncate text-left"
              >
                {item.title}
              </button>
              <button
                type="button"
                aria-label={`Remove bookmark ${item.title}`}
                onClick={() => props.onRemoveBookmark(item.id)}
                class="opacity-50 hover:opacity-100 text-v2-text-text-muted"
              >
                ×
              </button>
            </div>
          )}
        </For>
        <Tooltip placement="top" value="Scan local ports">
          <IconButton
            variant="ghost-muted"
            size="small"
            class="ms-auto shrink-0"
            aria-label="Scan local ports"
            onClick={props.onRefresh}
            icon={<Icon name="outline-rotate-clockwise" />}
          />
        </Tooltip>
      </div>
    </Show>
  )
}
