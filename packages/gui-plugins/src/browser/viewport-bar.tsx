import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Tooltip } from "@opencode/ui/tooltip"
import { createSignal, For } from "solid-js"

export type ViewportPreset = {
  readonly id: "auto" | "desktop" | "tablet" | "mobile"
  readonly label: string
  readonly width?: number
  readonly height?: number
  readonly mobile?: boolean
}

export const VIEWPORT_PRESETS: readonly ViewportPreset[] = [
  { id: "auto", label: "Auto" },
  { id: "desktop", label: "Desktop", width: 1440, height: 900, mobile: false },
  { id: "tablet", label: "Tablet", width: 768, height: 1024, mobile: true },
  { id: "mobile", label: "Mobile", width: 390, height: 844, mobile: true },
]

export type ViewportConfig = {
  readonly width?: number
  readonly height?: number
  readonly mobile?: boolean
  readonly colorScheme?: "light" | "dark"
}

/** Compact responsive device & theme emulation toolbar for the active browser tab. */
export function ViewportBar(props: {
  onApply: (config: ViewportConfig | undefined) => void
  onClose: () => void
}) {
  const [preset, setPreset] = createSignal<ViewportPreset["id"]>("auto")
  const [width, setWidth] = createSignal(1440)
  const [height, setHeight] = createSignal(900)
  const [mobile, setMobile] = createSignal(false)
  const [scheme, setScheme] = createSignal<"auto" | "light" | "dark">("auto")

  const emit = (nextWidth?: number, nextHeight?: number, isMobile = mobile(), nextScheme = scheme()) => {
    if (!nextWidth || !nextHeight) {
      if (nextScheme === "auto") {
        props.onApply(undefined)
        return
      }
      props.onApply({ width: 1280, height: 800, mobile: false, colorScheme: nextScheme })
      return
    }

    props.onApply({
      width: Math.max(240, Math.min(3840, nextWidth)),
      height: Math.max(240, Math.min(2160, nextHeight)),
      mobile: isMobile,
      ...(nextScheme !== "auto" ? { colorScheme: nextScheme } : {}),
    })
  }

  const pickPreset = (item: ViewportPreset) => {
    setPreset(item.id)

    if (item.id === "auto") {
      setMobile(false)
      emit(undefined, undefined, false)
      return
    }

    const nextW = item.width ?? 1440
    const nextH = item.height ?? 900
    const nextMobile = Boolean(item.mobile)
    setWidth(nextW)
    setHeight(nextH)
    setMobile(nextMobile)
    emit(nextW, nextH, nextMobile)
  }

  const rotate = () => {
    const nextW = height()
    const nextH = width()
    setWidth(nextW)
    setHeight(nextH)
    emit(nextW, nextH, mobile())
  }

  const cycleScheme = () => {
    const order = ["auto", "light", "dark"] as const
    const current = scheme()
    const next = order[(order.indexOf(current) + 1) % order.length] ?? "auto"
    setScheme(next)
    if (preset() === "auto" && next === "auto") {
      props.onApply(undefined)
      return
    }
    emit(preset() === "auto" ? 1280 : width(), preset() === "auto" ? 800 : height(), mobile(), next)
  }

  return (
    <div
      data-component="browser-viewport-bar"
      class="shrink-0 flex flex-wrap items-center gap-1.5 px-3 py-1.5 border-b-[0.5px] border-v2-border-border-muted bg-v2-background-bg-layer-01 text-12-regular"
    >
      <div class="flex items-center gap-1">
        <For each={VIEWPORT_PRESETS}>
          {(item) => (
            <Button
              size="small"
              variant={preset() === item.id ? "contrast" : "ghost"}
              onClick={() => pickPreset(item)}
            >
              {item.label}
            </Button>
          )}
        </For>
      </div>
      <div class="mx-1 h-3.5 w-[0.5px] bg-v2-border-border-muted" aria-hidden="true" />
      <label class="flex items-center gap-1 text-v2-text-text-muted">
        <span class="text-[11px]">W</span>
        <input
          type="number"
          min={240}
          max={3840}
          value={width()}
          onInput={(event) => setWidth(Number(event.currentTarget.value) || 390)}
          onBlur={() => {
            if (preset() !== "auto") emit(width(), height())
          }}
          class="w-16 rounded px-1.5 py-0.5 bg-v2-background-bg-base border border-v2-border-border-base text-v2-text-text-base text-[11px] tabular-nums"
        />
      </label>
      <span class="text-v2-text-text-muted">×</span>
      <label class="flex items-center gap-1 text-v2-text-text-muted">
        <span class="text-[11px]">H</span>
        <input
          type="number"
          min={240}
          max={2160}
          value={height()}
          onInput={(event) => setHeight(Number(event.currentTarget.value) || 844)}
          onBlur={() => {
            if (preset() !== "auto") emit(width(), height())
          }}
          class="w-16 rounded px-1.5 py-0.5 bg-v2-background-bg-base border border-v2-border-border-base text-v2-text-text-base text-[11px] tabular-nums"
        />
      </label>
      <Tooltip placement="top" value="Rotate width × height">
        <IconButton
          variant="ghost-muted"
          size="small"
          aria-label="Rotate viewport"
          onClick={rotate}
          icon={<Icon name="outline-rotate-clockwise" />}
        />
      </Tooltip>
      <Button size="small" variant="neutral" onClick={cycleScheme}>
        {`Theme: ${scheme()}`}
      </Button>
      <div class="ms-auto flex items-center">
        <IconButton
          variant="ghost-muted"
          size="small"
          aria-label="Close viewport bar"
          onClick={props.onClose}
          icon={<Icon name="outline-xmark" />}
        />
      </div>
    </div>
  )
}
