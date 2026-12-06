import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack } from "solid-js"
import type { PersistentPtyInfo, Pty, TerminalProfile } from "@opencode/client/promise"
import type { FitAddon, Terminal } from "ghostty-web"
import { Option, Predicate, Schema } from "effect"
import { getFilename } from "@opencode/util/path"
import { Icon } from "@opencode/ui/icon"
import { Loader } from "@opencode/ui/loader"
import { Menu } from "@opencode/ui/menu"
import { Tooltip } from "@opencode/ui/tooltip"
import { withAlpha } from "@opencode/ui/theme/color"
import { useTheme } from "@opencode/ui/theme/context"
import { resolveThemeVariant } from "@opencode/ui/theme/resolve"
import { resolveThemeVariantV2 } from "@opencode/ui/theme/v2/resolve"
import type { HexColor, ResolvedV2Theme } from "@opencode/ui/theme/types"
import { useOnethyI18n } from "@/runtime/i18n/onethy"
import { usePlatform } from "@/runtime/platform/platform"
import { ServerConnection } from "@/runtime/server/registry"
import type { ServerCtx } from "@/runtime/server/runtime"
import { monoFontFamily, terminalFontFamily, useSettings } from "@/settings/model"
import { showToast } from "@/shell/notifications/toast"
import { useTabs } from "@/shell/tabs/tabs"
import { TerminalPromptIcon } from "../icons"
import { useWorkbench, type ShellRunInfo } from "../state"
import { AgentShellSurface } from "./agent-shell-surface"

type SurfaceError =
  | { kind: "message"; text: string }
  | { kind: "closed"; code: number }
  | { kind: "exited" }

type TerminalColors = {
  background: string
  foreground: string
  cursor: string
  selectionBackground: string
}

type TerminalController = {
  clear: () => void
  focus: () => void
  fit: () => void
}

type PtyEntry = {
  readonly directory: string
  readonly info: Pty
}

type AgentShellEntry = {
  readonly directory: string
  readonly info: ShellRunInfo
  readonly sessionID?: string
}

type SelectionTarget =
  | { readonly kind: "pty"; readonly id: string }
  | { readonly kind: "persistent"; readonly id: string }
  | { readonly kind: "agent"; readonly id: string }

const DEFAULT_TERMINAL_COLORS = {
  light: {
    background: "#fcfcfc",
    foreground: "#211e1e",
    cursor: "#211e1e",
    selectionBackground: withAlpha("#211e1e", 0.2),
  },
  dark: {
    background: "#191515",
    foreground: "#d4d4d4",
    cursor: "#d4d4d4",
    selectionBackground: withAlpha("#d4d4d4", 0.25),
  },
} as const satisfies Record<"light" | "dark", TerminalColors>

const ControlFrame = Schema.fromJsonString(Schema.Struct({ cursor: Schema.optional(Schema.Number) }))
const decodeControlFrame = Schema.decodeUnknownOption(ControlFrame)

const PersistentReplayFrame = Schema.fromJsonString(
  Schema.Struct({ type: Schema.Literal("replay_complete"), endOffset: Schema.optional(Schema.Number) }),
)
const decodePersistentReplay = Schema.decodeUnknownOption(PersistentReplayFrame)

async function importGhostty() {
  const mod = await import("ghostty-web")
  const ghostty = await mod.Ghostty.load()
  return { mod, ghostty }
}

let sharedGhostty: ReturnType<typeof importGhostty> | undefined

function loadGhostty() {
  if (sharedGhostty) return sharedGhostty
  sharedGhostty = importGhostty().catch((err) => {
    sharedGhostty = undefined
    throw err
  })
  return sharedGhostty
}

function isHexColor(value: string): value is HexColor {
  return value.startsWith("#")
}

function resolveV2Token(tokens: ResolvedV2Theme, key: string) {
  let current = tokens[key]
  for (let i = 0; i < 8 && current; i++) {
    const match = /^var\(--([^)]+)\)$/.exec(current.trim())
    if (!match) {
      const hex = current.trim()
      if (/^#[0-9a-fA-F]{8}$/.test(hex)) return hex.slice(0, 7)
      return hex
    }
    current = tokens[match[1]]
  }
  return undefined
}

function setOptionIfSupported(term: Terminal, key: string, value: unknown) {
  const candidate = term as unknown as Record<string, unknown>
  if (typeof candidate.setOption !== "function") return
  ;(candidate.setOption as (k: string, v: unknown) => void)(key, value)
}

function getHoveredLinkText(term: Terminal) {
  const candidate = term as unknown as Record<string, unknown>
  const link = candidate.currentHoveredLink
  if (!link || typeof link !== "object") return undefined
  const text = (link as Record<string, unknown>).text
  return typeof text === "string" ? text : undefined
}

function createBatchedWriter(
  write: (data: string, done?: VoidFunction) => void,
  canWrite: () => boolean,
) {
  let chunks: string[] | undefined
  let waits: VoidFunction[] | undefined
  let scheduled = false
  let writing = false
  let cancelled = false

  const settle = () => {
    if (scheduled || writing || chunks?.length) return
    const list = waits
    if (!list?.length) return
    waits = undefined
    for (const fn of list) fn()
  }

  const run = () => {
    if (cancelled || !canWrite()) {
      chunks = undefined
      scheduled = false
      writing = false
      settle()
      return
    }
    if (writing) return
    scheduled = false
    const items = chunks
    if (!items?.length) {
      settle()
      return
    }
    chunks = undefined
    writing = true
    write(items.join(""), () => {
      writing = false
      if (cancelled || !canWrite()) {
        chunks = undefined
        scheduled = false
        settle()
        return
      }
      if (chunks?.length) {
        if (scheduled) return
        scheduled = true
        queueMicrotask(run)
        return
      }
      settle()
    })
  }

  const push = (data: string) => {
    if (!data || cancelled || !canWrite()) return
    chunks = chunks ? [...chunks, data] : [data]
    if (scheduled || writing) return
    scheduled = true
    queueMicrotask(run)
  }

  const cancel = () => {
    cancelled = true
    chunks = undefined
    scheduled = false
    writing = false
    settle()
  }

  return { push, cancel }
}

async function openPtySocket(ctx: ServerCtx, ptyID: string, directory: string, cursor: number) {
  const tokenRes = await ctx.sdk.api.pty.connect.token({
    ptyID,
    location: { directory },
    "x-opencode-ticket": "1",
  })
  const baseUrl = new URL(ctx.sdk.url)
  if (!baseUrl.pathname.endsWith("/")) baseUrl.pathname += "/"
  const url = new URL(`api/pty/${encodeURIComponent(ptyID)}/connect`, baseUrl)
  url.searchParams.set("location[directory]", directory)
  url.searchParams.set("cursor", String(cursor))
  url.searchParams.set("ticket", tokenRes.data.ticket)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"

  const socket = new WebSocket(url)
  socket.binaryType = "arraybuffer"
  return socket
}

async function openPersistentPtySocket(ctx: ServerCtx, ptyID: string, attachmentID: string, cursor: number) {
  const tokenRes = await ctx.sdk.api.experimental.persistentPty.connectToken({
    ptyID,
    "x-opencode-ticket": "1",
  })
  const baseUrl = new URL(ctx.sdk.url)
  if (!baseUrl.pathname.endsWith("/")) baseUrl.pathname += "/"
  const url = new URL(`api/experimental/persistent-pty/${encodeURIComponent(ptyID)}/connect`, baseUrl)
  url.searchParams.set("cursor", String(cursor))
  url.searchParams.set("takeover", "1")
  url.searchParams.set("attachment_id", attachmentID)
  url.searchParams.set("ticket", tokenRes.ticket)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"

  const socket = new WebSocket(url)
  socket.binaryType = "arraybuffer"
  return socket
}

function shellBadgeLabel(command: string) {
  const lower = command.replaceAll("\\", "/").toLowerCase()
  const base = getFilename(lower).replace(/\.exe$/, "")
  if (base === "pwsh") return "PS 7"
  if (base === "powershell") return "PS"
  if (base === "cmd") return "CMD"
  if (base === "wsl") return "WSL"
  if (base === "bash" && (lower.includes("/git/") || lower.includes("mingw"))) return "Git Bash"
  if (base === "bash") return "Bash"
  if (base === "zsh") return "Zsh"
  return base || "Shell"
}

function nextTerminalTitle(existing: readonly Pty[], label?: string) {
  const prefix = label?.trim() || "Terminal"
  const used = new Set<number>()
  for (const item of existing) {
    const trimmed = item.title.trim()
    if (trimmed === prefix) {
      used.add(1)
      continue
    }
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const match = new RegExp(`^${escaped}\\s+(\\d+)$`, "i").exec(trimmed)
    if (match) used.add(Number(match[1]))
  }
  if (!label) {
    let num = 1
    while (used.has(num)) num += 1
    return `Terminal ${num}`
  }
  if (!used.has(1)) return prefix
  let num = 2
  while (used.has(num)) num += 1
  return `${prefix} ${num}`
}

function metadataSessionID(metadata: unknown): string | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined
  const value = (metadata as Record<string, unknown>).sessionID
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function sameDir(a: string, b: string) {
  return a.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() === b.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()
}

function PtyTerminalSurface(props: {
  pty: Pty | PersistentPtyInfo
  kind: "pty" | "persistent"
  ctx: ServerCtx
  directory: string
  active: boolean
  onRegister: (id: string, ctrl: TerminalController) => void
  onUnregister: (id: string) => void
  onExited: (id: string) => void
}) {
  const theme = useTheme()
  const settings = useSettings()
  const platform = usePlatform()
  const { tr } = useOnethyI18n()

  const [status, setStatus] = createSignal<"connecting" | "connected" | "error">("connecting")
  const [surfaceError, setSurfaceError] = createSignal<SurfaceError | undefined>(undefined)

  const errorMessage = createMemo(() => {
    const err = surfaceError()
    if (!err) return undefined
    if (err.kind === "closed") {
      return tr("Connection closed (code {{code}})", "Conexão encerrada (código {{code}})", { code: err.code })
    }
    if (err.kind === "exited") {
      return tr("Terminal session ended.", "Sessão do terminal encerrada.")
    }
    return err.text
  })

  let container: HTMLDivElement | undefined
  let term: Terminal | undefined
  let fitAddon: FitAddon | undefined
  let ws: WebSocket | undefined
  let fitFrame: number | undefined
  let sizeTimer: ReturnType<typeof setTimeout> | undefined
  let reconnTimer: ReturnType<typeof setTimeout> | undefined
  let pendingSize: { cols: number; rows: number } | undefined
  let lastSize: { cols: number; rows: number } | undefined
  let dropSocket: VoidFunction | undefined
  let disposed = false
  let cursor = 0
  let tries = 0
  const cleanups: VoidFunction[] = []

  const ctx = props.ctx
  const directory = props.directory
  const ptyID = props.pty.id
  const surfaceKind = props.kind
  const attachmentID = surfaceKind === "persistent" ? crypto.randomUUID() : ""

  const fontFamily = createMemo(() => {
    const customTerm = settings.appearance.terminalFont().trim()
    if (customTerm) return terminalFontFamily(customTerm)
    return monoFontFamily(settings.appearance.font())
  })

  const terminalColors = createMemo<TerminalColors>(() => {
    const mode = theme.mode() === "dark" ? "dark" : "light"
    const fallback = DEFAULT_TERMINAL_COLORS[mode]
    const currentTheme = theme.themes()[theme.themeId()]
    if (!currentTheme) return fallback
    const variant = mode === "dark" ? currentTheme.dark : currentTheme.light
    if (!variant?.seeds && !variant?.palette) return fallback

    const resolved = resolveThemeVariant(variant, mode === "dark")
    const foreground = resolved["text-stronger"] ?? fallback.foreground
    const background =
      resolveV2Token(resolveThemeVariantV2(variant, mode === "dark"), "v2-background-bg-base") ?? fallback.background
    const alpha = mode === "dark" ? 0.25 : 0.2
    const selectionBase = isHexColor(foreground) ? foreground : fallback.foreground

    return {
      background,
      foreground,
      cursor: foreground,
      selectionBackground: withAlpha(selectionBase, alpha),
    }
  })

  let focusTimer: ReturnType<typeof setTimeout> | undefined

  const scheduleFit = () => {
    if (disposed || !fitAddon || fitFrame !== undefined) return
    fitFrame = requestAnimationFrame(() => {
      fitFrame = undefined
      if (disposed || !fitAddon || !container || !term) return
      if (container.clientWidth === 0 || container.clientHeight === 0) return
      fitAddon.fit()
    })
  }

  const pushSize = async (cols: number, rows: number) => {
    if (cols <= 0 || rows <= 0) return
    if (surfaceKind === "persistent") {
      await ctx.sdk.api.experimental.persistentPty
        .update({ ptyID, attachmentID, size: { cols, rows } })
        .catch(() => undefined)
      return
    }
    await ctx.sdk.api.pty
      .update({ ptyID, location: { directory }, size: { cols, rows } })
      .catch(() => undefined)
  }

  const scheduleSize = (cols: number, rows: number) => {
    if (disposed) return
    if (lastSize?.cols === cols && lastSize?.rows === rows) {
      pendingSize = undefined
      if (sizeTimer !== undefined) {
        clearTimeout(sizeTimer)
        sizeTimer = undefined
      }
      return
    }
    pendingSize = { cols, rows }
    if (!lastSize) {
      lastSize = pendingSize
      void pushSize(cols, rows)
      return
    }
    if (sizeTimer !== undefined) return
    sizeTimer = setTimeout(() => {
      sizeTimer = undefined
      const next = pendingSize
      if (!next || disposed) return
      pendingSize = undefined
      if (lastSize?.cols === next.cols && lastSize?.rows === next.rows) return
      lastSize = next
      void pushSize(next.cols, next.rows)
    }, 100)
  }

  const focusTerminal = () => {
    const t = term
    if (disposed || !t) return
    const focus = () => {
      if (disposed || term !== t) return
      if (t.textarea) {
        t.textarea.focus({ preventScroll: true })
        return
      }
      t.focus()
    }
    focus()
    if (focusTimer !== undefined) clearTimeout(focusTimer)
    focusTimer = setTimeout(focus, 0)
  }

  createEffect(() => {
    const colors = terminalColors()
    const mode = theme.mode() === "dark" ? "dark" : "light"
    if (disposed || !term) return
    setOptionIfSupported(term, "theme", colors)
    setOptionIfSupported(term, "colorScheme", mode)
  })

  createEffect(() => {
    const font = fontFamily()
    if (disposed || !term) return
    setOptionIfSupported(term, "fontFamily", font)
    scheduleFit()
  })

  createEffect(() => {
    const active = props.active
    if (!active) return
    scheduleFit()
    requestAnimationFrame(() => {
      if (!disposed) focusTerminal()
    })
  })

  onMount(() => {
    const el = container
    if (!el) return

    const runCleanup = () => {
      if (!cleanups.length) return
      for (const fn of cleanups.splice(0).reverse()) fn()
    }

    const run = async () => {
      const loaded = await loadGhostty()
      if (disposed) return

      const t = new loaded.mod.Terminal({
        cursorBlink: true,
        cursorStyle: "bar",
        fontSize: 13,
        fontFamily: fontFamily(),
        allowTransparency: false,
        convertEol: false,
        theme: terminalColors(),
        scrollback: 10_000,
        ghostty: loaded.ghostty,
      })

      cleanups.push(() => t.dispose())

      if (disposed) {
        runCleanup()
        return
      }

      term = t
      setOptionIfSupported(t, "colorScheme", theme.mode() === "dark" ? "dark" : "light")
      const writer = createBatchedWriter(
        (data, done) => {
          if (disposed || term !== t) {
            done?.()
            return
          }
          t.write(data, done)
        },
        () => !disposed && term === t,
      )
      cleanups.push(() => writer.cancel())

      t.attachCustomKeyEventHandler((event) => {
        const key = event.key.toLowerCase()
        if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && key === "backspace") {
          t.input("\x15", true)
          return true
        }
        if (event.ctrlKey && event.shiftKey && !event.metaKey && key === "c" && t.hasSelection()) {
          const text = t.getSelection()
          if (text) void (platform.writeClipboardText?.(text) ?? navigator.clipboard.writeText(text)).catch(() => undefined)
          return true
        }
        if (event.ctrlKey && !event.shiftKey && !event.altKey && key === "`") return true
        return false
      })

      const fit = new loaded.mod.FitAddon()
      cleanups.push(() => fit.dispose())
      t.loadAddon(fit)
      fitAddon = fit

      t.open(el)

      const handleCopy = (event: ClipboardEvent) => {
        const selection = t.getSelection()
        if (!selection || !event.clipboardData) return
        event.preventDefault()
        event.clipboardData.setData("text/plain", selection)
      }
      const handlePaste = (event: ClipboardEvent) => {
        const text = event.clipboardData?.getData("text/plain") ?? event.clipboardData?.getData("text") ?? ""
        if (!text) return
        event.preventDefault()
        event.stopPropagation()
        t.paste(text)
      }
      const handlePointerDown = () => focusTerminal()
      const handleLinkClick = (event: MouseEvent) => {
        if ((!event.ctrlKey && !event.metaKey && !event.shiftKey) || event.altKey || event.button !== 0) return
        const link = getHoveredLinkText(t)
        if (!link) return
        event.preventDefault()
        event.stopImmediatePropagation()
        platform.openExternal(link)
      }

      el.addEventListener("copy", handleCopy, true)
      el.addEventListener("paste", handlePaste, true)
      el.addEventListener("pointerdown", handlePointerDown)
      el.addEventListener("click", handleLinkClick, { capture: true })
      cleanups.push(() => {
        el.removeEventListener("copy", handleCopy, true)
        el.removeEventListener("paste", handlePaste, true)
        el.removeEventListener("pointerdown", handlePointerDown)
        el.removeEventListener("click", handleLinkClick, { capture: true })
      })

      const onResize = t.onResize((size) => scheduleSize(size.cols, size.rows))
      const onData = t.onData((data) => {
        if (ws?.readyState === WebSocket.OPEN) ws.send(data)
      })
      cleanups.push(() => {
        onResize.dispose()
        onData.dispose()
      })

      fit.observeResize()
      window.addEventListener("resize", scheduleFit)
      cleanups.push(() => window.removeEventListener("resize", scheduleFit))

      if (typeof document !== "undefined" && document.fonts) void document.fonts.ready.then(scheduleFit)

      props.onRegister(ptyID, {
        clear: () => {
          if (disposed || term !== t) return
          t.clear()
          focusTerminal()
        },
        focus: focusTerminal,
        fit: scheduleFit,
      })

      scheduleFit()
      if (untrack(() => props.active)) focusTerminal()

      const decoder = new TextDecoder()

      const isGone = async () => {
        if (surfaceKind === "persistent") {
          return ctx.sdk.api.experimental.persistentPty
            .get({ ptyID })
            .then((res) => res.status === "exited")
            .catch(() => true)
        }
        return ctx.sdk.api.pty
          .get({ ptyID, location: { directory } })
          .then((res) => res.data.status === "exited")
          .catch((err) => Predicate.isTagged(err, "PtyNotFoundError"))
      }

      const retry = (err: SurfaceError) => {
        if (disposed || reconnTimer !== undefined) return
        const delay = Math.min(250 * 2 ** Math.min(tries, 4), 4_000)
        reconnTimer = setTimeout(async () => {
          reconnTimer = undefined
          if (disposed) return
          if (await isGone()) {
            if (disposed) return
            setStatus("error")
            setSurfaceError(err)
            props.onExited(ptyID)
            return
          }
          if (disposed) return
          tries += 1
          void connectSocket()
        }, delay)
      }

      const connectSocket = async () => {
        if (disposed) return
        dropSocket?.()
        setStatus("connecting")

        const opener =
          surfaceKind === "persistent"
            ? openPersistentPtySocket(ctx, ptyID, attachmentID, cursor)
            : openPtySocket(ctx, ptyID, directory, cursor)

        const socket = await opener.catch((err) => {
          const message = err instanceof Error ? err.message : String(err)
          retry(message ? { kind: "message", text: message } : { kind: "exited" })
          return undefined
        })
        if (!socket) return
        if (disposed) {
          socket.close(1000)
          return
        }

        ws = socket

        const handleOpen = () => {
          if (disposed || term !== t) return
          tries = 0
          setStatus("connected")
          setSurfaceError(undefined)
          scheduleFit()
          scheduleSize(t.cols, t.rows)
          if (t.getMode(2031)) t.write("\x1b[?996n")
        }

        const handleMessage = (event: MessageEvent) => {
          if (disposed) return
          if (event.data instanceof ArrayBuffer) {
            const bytes = new Uint8Array(event.data)
            if (surfaceKind === "persistent") {
              const text = decoder.decode(bytes)
              if (text) {
                writer.push(text)
                cursor += bytes.byteLength
              }
              return
            }
            if (bytes[0] !== 0) return
            const meta = decodeControlFrame(decoder.decode(bytes.subarray(1)))
            if (Option.isNone(meta)) return
            const next = meta.value.cursor
            if (next !== undefined && Number.isSafeInteger(next) && next >= 0) cursor = next
            return
          }
          const chunk = String(event.data)
          if (!chunk) return
          if (surfaceKind === "persistent") {
            const replay = decodePersistentReplay(chunk)
            if (Option.isSome(replay)) {
              if (replay.value.endOffset !== undefined && Number.isSafeInteger(replay.value.endOffset)) {
                cursor = replay.value.endOffset
              }
              return
            }
          }
          writer.push(chunk)
          cursor += chunk.length
        }

        const handleError = () => {
          if (disposed) return
          setStatus("connecting")
        }

        const stop = () => {
          socket.removeEventListener("open", handleOpen)
          socket.removeEventListener("message", handleMessage)
          socket.removeEventListener("error", handleError)
          socket.removeEventListener("close", handleClose)
          if (ws === socket) ws = undefined
          if (dropSocket === stop) dropSocket = undefined
          if (socket.readyState !== WebSocket.CLOSED && socket.readyState !== WebSocket.CLOSING) socket.close(1000)
        }

        const handleClose = (event: CloseEvent) => {
          if (ws === socket) ws = undefined
          if (dropSocket === stop) dropSocket = undefined
          socket.removeEventListener("open", handleOpen)
          socket.removeEventListener("message", handleMessage)
          socket.removeEventListener("error", handleError)
          socket.removeEventListener("close", handleClose)
          if (disposed || event.code === 1000) return
          retry({ kind: "closed", code: event.code })
        }

        dropSocket = stop
        socket.addEventListener("open", handleOpen)
        socket.addEventListener("message", handleMessage)
        socket.addEventListener("error", handleError)
        socket.addEventListener("close", handleClose)
      }

      void connectSocket()
    }

    void run().catch((err) => {
      if (disposed) return
      setStatus("error")
      setSurfaceError({ kind: "message", text: err instanceof Error ? err.message : String(err) })
    })

    onCleanup(() => {
      disposed = true
      term = undefined
      fitAddon = undefined
      props.onUnregister(ptyID)
      if (fitFrame !== undefined) cancelAnimationFrame(fitFrame)
      if (focusTimer !== undefined) clearTimeout(focusTimer)
      if (sizeTimer !== undefined) clearTimeout(sizeTimer)
      if (reconnTimer !== undefined) clearTimeout(reconnTimer)
      dropSocket?.()
      if (ws && ws.readyState !== WebSocket.CLOSED && ws.readyState !== WebSocket.CLOSING) ws.close(1000)
      runCleanup()
    })
  })

  return (
    <div class="relative size-full overflow-hidden">
      <div
        ref={container}
        data-component="workbench-terminal-surface"
        dir="ltr"
        tabIndex={-1}
        class="size-full select-text overflow-hidden px-3 py-2"
        style={{
          "background-color": terminalColors().background,
          "caret-color": "transparent",
          "font-family": fontFamily(),
        }}
      />

      <Show when={status() === "connecting"}>
        <div class="pointer-events-none absolute end-3 top-2 flex items-center gap-1.5 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01/90 px-2 py-1 text-[11px] text-v2-text-text-muted">
          <Loader width={11} height={11} />
          <span>{tr("Connecting PTY...", "Conectando PTY...")}</span>
        </div>
      </Show>

      <Show when={status() === "error" && errorMessage()}>
        {(msg) => (
          <div class="absolute inset-x-3 bottom-3 flex items-center justify-between gap-2 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2 text-[11.5px] text-v2-state-fg-danger">
            <span class="truncate">{msg()}</span>
          </div>
        )}
      </Show>
    </div>
  )
}

export function TerminalTab(props: { visible?: boolean }) {
  const workbench = useWorkbench()
  const tabs = useTabs()
  const { tr } = useOnethyI18n()

  const [ptys, setPtys] = createSignal<readonly PtyEntry[]>([])
  const [persistentPtys, setPersistentPtys] = createSignal<readonly PersistentPtyInfo[]>([])
  const [serverShells, setServerShells] = createSignal<readonly AgentShellEntry[]>([])
  const [profiles, setProfiles] = createSignal<readonly TerminalProfile[]>([])
  const [selection, setSelection] = createSignal<SelectionTarget | undefined>(undefined)

  const [loading, setLoading] = createSignal(false)
  const [creating, setCreating] = createSignal(false)
  const [filterText, setFilterText] = createSignal("")
  const [onlyRunning, setOnlyRunning] = createSignal(false)
  const [narrowPanel, setNarrowPanel] = createSignal(false)
  const [sidebarOpenOverride, setSidebarOpenOverride] = createSignal<boolean | undefined>(undefined)
  const [showCustomForm, setShowCustomForm] = createSignal(false)
  const [customCmd, setCustomCmd] = createSignal("")
  const [customArgs, setCustomArgs] = createSignal("")
  const [customTitle, setCustomTitle] = createSignal("")

  const controllers = new Map<string, TerminalController>()
  const autoSpawnedServers = new Set<string>()
  let rootRef: HTMLDivElement | undefined
  let serverGen = 0

  const sidebarVisible = createMemo(() => sidebarOpenOverride() ?? !narrowPanel())

  onMount(() => {
    if (!rootRef || typeof ResizeObserver === "undefined") return
    const updateWidth = () => {
      if (rootRef) setNarrowPanel(rootRef.clientWidth < 560)
    }
    updateWidth()
    const observer = new ResizeObserver(updateWidth)
    observer.observe(rootRef)
    onCleanup(() => observer.disconnect())
  })

  // Merge server shells with workbench's retained shellRuns across all directories.
  const agentShells = createMemo<readonly AgentShellEntry[]>(() => {
    const byId = new Map<string, AgentShellEntry>()

    for (const item of serverShells()) {
      byId.set(item.info.id, item)
    }

    const activeDir = workbench.activeDirectory()
    const candidateDirs = new Set<string>(serverShells().map((item) => item.directory))
    if (activeDir) candidateDirs.add(activeDir)
    for (const entry of ptys()) candidateDirs.add(entry.directory)

    for (const dir of candidateDirs) {
      for (const rec of workbench.shellRuns(dir)) {
        const existing = byId.get(rec.info.id)
        if (!existing || (existing.info.status === "running" && rec.info.status !== "running")) {
          byId.set(rec.info.id, {
            directory: dir,
            info: rec.info,
            sessionID: existing?.sessionID,
          })
        }
      }
    }

    return Array.from(byId.values()).toSorted((a, b) => {
      const aRun = a.info.status === "running" ? 0 : 1
      const bRun = b.info.status === "running" ? 0 : 1
      if (aRun !== bRun) return aRun - bRun
      return b.info.time.started - a.info.time.started
    })
  })

  const query = createMemo(() => filterText().trim().toLowerCase())

  const visiblePtys = createMemo(() => {
    const q = query()
    const runningFilter = onlyRunning()
    return ptys().filter((entry) => {
      if (runningFilter && entry.info.status !== "running") return false
      if (!q) return true
      return (
        entry.info.title.toLowerCase().includes(q) ||
        entry.info.command.toLowerCase().includes(q) ||
        entry.directory.toLowerCase().includes(q)
      )
    })
  })

  const visiblePersistent = createMemo(() => {
    const q = query()
    const runningFilter = onlyRunning()
    return persistentPtys().filter((item) => {
      if (runningFilter && item.status !== "running") return false
      if (!q) return true
      return (
        item.title.toLowerCase().includes(q) ||
        item.command.toLowerCase().includes(q) ||
        item.cwd.toLowerCase().includes(q)
      )
    })
  })

  const visibleAgents = createMemo(() => {
    const q = query()
    const runningFilter = onlyRunning()
    const ctx = workbench.activeServerCtx()
    return agentShells().filter((entry) => {
      if (runningFilter && entry.info.status !== "running") return false
      if (!q) return true
      const sessionTitle = entry.sessionID ? ctx?.data.session.get(entry.sessionID)?.title ?? "" : ""
      return (
        entry.info.command.toLowerCase().includes(q) ||
        entry.info.cwd.toLowerCase().includes(q) ||
        sessionTitle.toLowerCase().includes(q)
      )
    })
  })

  const ptyIds = createMemo(
    () => ptys().map((item) => item.info.id),
    [],
    { equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]) },
  )

  const persistentPtyIds = createMemo(
    () => persistentPtys().map((item) => item.id),
    [],
    { equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]) },
  )

  const selectedPty = createMemo(() => {
    const sel = selection()
    if (!sel || sel.kind !== "pty") return undefined
    return ptys().find((entry) => entry.info.id === sel.id)
  })

  const selectedPersistent = createMemo(() => {
    const sel = selection()
    if (!sel || sel.kind !== "persistent") return undefined
    return persistentPtys().find((item) => item.id === sel.id)
  })

  const selectedAgent = createMemo(() => {
    const sel = selection()
    if (!sel || sel.kind !== "agent") return undefined
    return agentShells().find((entry) => entry.info.id === sel.id)
  })

  const activeToolbarPty = createMemo(() => selectedPty()?.info ?? selectedPersistent())

  const ensureValidSelection = (
    nextPtys: readonly PtyEntry[] = ptys(),
    nextPersistent: readonly PersistentPtyInfo[] = persistentPtys(),
    nextAgents: readonly AgentShellEntry[] = agentShells(),
  ) => {
    const cur = selection()
    if (cur?.kind === "pty" && nextPtys.some((item) => item.info.id === cur.id)) return
    if (cur?.kind === "persistent" && nextPersistent.some((item) => item.id === cur.id)) return
    if (cur?.kind === "agent" && nextAgents.some((item) => item.info.id === cur.id)) return

    if (nextPtys.length > 0) {
      setSelection({ kind: "pty", id: nextPtys[0].info.id })
      return
    }
    if (nextPersistent.length > 0) {
      setSelection({ kind: "persistent", id: nextPersistent[0].id })
      return
    }
    if (nextAgents.length > 0) {
      setSelection({ kind: "agent", id: nextAgents[0].info.id })
      return
    }
    setSelection(undefined)
  }

  const refreshInventory = async (ctx: ServerCtx, gen: number) => {
    const [invRes, profilesRes] = await Promise.all([
      ctx.sdk.api.experimental.terminals.list().catch(() => undefined),
      ctx.sdk.api.experimental.terminals.profiles().catch(() => undefined),
    ])

    if (gen !== serverGen) return

    if (profilesRes) setProfiles(profilesRes)

    if (invRes) {
      const nextPtys = invRes.ptys.map((item) => ({ directory: item.location.directory, info: item.info }))
      const nextPersistent = invRes.persistentPtys
      const nextShells = invRes.shells.map((item) => {
        const sid = metadataSessionID(item.info.metadata)
        workbench.recordShellRun(item.location.directory, item.info)
        return {
          directory: item.location.directory,
          info: item.info,
          sessionID: sid,
        }
      })

      setPtys(nextPtys)
      setPersistentPtys(nextPersistent)
      setServerShells(nextShells)
      ensureValidSelection(nextPtys, nextPersistent, nextShells)
      return
    }

    // Fallback when talking to an older server without /api/experimental/terminals.
    const dir = workbench.activeDirectory()
    if (!dir) return
    const ptyRes = await ctx.sdk.api.pty.list({ location: { directory: dir } }).catch(() => undefined)
    if (gen !== serverGen || !ptyRes) return
    const nextPtys = ptyRes.data.map((info) => ({ directory: dir, info }))
    setPtys(nextPtys)
    ensureValidSelection(nextPtys, [], agentShells())
  }

  // Subscribe globally on active server to capture PTYs and shells across all workspaces & sessions.
  createEffect(() => {
    const ctx = workbench.activeServerCtx()
    const gen = ++serverGen

    setPtys([])
    setPersistentPtys([])
    setServerShells([])
    setProfiles([])
    setSelection(undefined)

    if (!ctx) return

    const offPtyCreated = ctx.sdk.event.on("pty.created", (event) => {
      const dir = event.location?.directory ?? workbench.activeDirectory() ?? event.data.info.cwd
      const info = event.data.info
      setPtys((prev) => (prev.some((item) => item.info.id === info.id) ? prev : [...prev, { directory: dir, info }]))
      if (!selection()) setSelection({ kind: "pty", id: info.id })
    })

    const offPtyUpdated = ctx.sdk.event.on("pty.updated", (event) => {
      const info = event.data.info
      setPtys((prev) => prev.map((item) => (item.info.id === info.id ? { ...item, info } : item)))
    })

    const offPtyExited = ctx.sdk.event.on("pty.exited", (event) => {
      setPtys((prev) =>
        prev.map((item) =>
          item.info.id === event.data.id ? { ...item, info: { ...item.info, status: "exited", exitCode: event.data.exitCode } } : item,
        ),
      )
    })

    const offPtyDeleted = ctx.sdk.event.on("pty.deleted", (event) => {
      const removed = event.data.id
      setPtys((prev) => {
        const next = prev.filter((item) => item.info.id !== removed)
        if (selection()?.id === removed) ensureValidSelection(next, persistentPtys(), agentShells())
        return next
      })
    })

    const offPersistentAdded = ctx.sdk.event.on("persistent-pty.added", (event) => {
      const terminal = event.data.terminal
      setPersistentPtys((prev) => (prev.some((item) => item.id === terminal.id) ? prev : [...prev, terminal]))
      if (!selection()) setSelection({ kind: "persistent", id: terminal.id })
    })

    const offPersistentRemoved = ctx.sdk.event.on("persistent-pty.removed", (event) => {
      const removed = event.data.ptyID
      setPersistentPtys((prev) => {
        const next = prev.filter((item) => item.id !== removed)
        if (selection()?.id === removed) ensureValidSelection(ptys(), next, agentShells())
        return next
      })
    })

    const offShellCreated = ctx.sdk.event.on("shell.created", (event) => {
      const dir = event.location?.directory ?? workbench.activeDirectory() ?? event.data.info.cwd
      const entry: AgentShellEntry = {
        directory: dir,
        info: event.data.info,
        sessionID: metadataSessionID(event.data.info.metadata),
      }
      setServerShells((prev) => [entry, ...prev.filter((item) => item.info.id !== entry.info.id)])
    })

    const offShellExited = ctx.sdk.event.on("shell.exited", (event) => {
      const dir = event.location?.directory ?? workbench.activeDirectory()
      setServerShells((prev) =>
        prev.map((item) =>
          item.info.id === event.data.id
            ? {
                ...item,
                info: {
                  ...item.info,
                  status: event.data.status,
                  exit: event.data.exit,
                  time: { ...item.info.time, completed: item.info.time.completed ?? Date.now() },
                },
              }
            : item,
        ),
      )
      if (!dir) return
      void ctx.sdk.api.shell
        .get({ id: event.data.id, location: { directory: dir } })
        .then((res) => {
          setServerShells((prev) =>
            prev.map((item) => (item.info.id === res.data.id ? { ...item, info: res.data } : item)),
          )
        })
        .catch(() => undefined)
    })

    const offShellDeleted = ctx.sdk.event.on("shell.deleted", (event) => {
      const removed = event.data.id
      setServerShells((prev) => {
        const next = prev.filter((item) => item.info.id !== removed)
        if (selection()?.id === removed) ensureValidSelection(ptys(), persistentPtys(), next)
        return next
      })
    })

    onCleanup(() => {
      offPtyCreated()
      offPtyUpdated()
      offPtyExited()
      offPtyDeleted()
      offPersistentAdded()
      offPersistentRemoved()
      offShellCreated()
      offShellExited()
      offShellDeleted()
    })

    setLoading(true)
    void refreshInventory(ctx, gen).finally(() => {
      if (gen === serverGen) setLoading(false)
    })
  })

  // Refresh inventory whenever tab becomes visible to pick up any shells/PTYs started while hidden.
  createEffect(() => {
    const visible = props.visible !== false
    const ctx = workbench.activeServerCtx()
    if (!visible || !ctx) return
    void refreshInventory(ctx, serverGen)
  })

  // Auto-open the first interactive terminal once per server if none are open yet.
  createEffect(() => {
    const visible = props.visible !== false
    const ctx = workbench.activeServerCtx()
    const dir = workbench.activeDirectory()
    if (!visible || !ctx || !dir || loading() || creating()) return
    if (ptys().length > 0 || persistentPtys().length > 0) return
    if (autoSpawnedServers.has(ctx.sdk.url)) return
    autoSpawnedServers.add(ctx.sdk.url)
    void createTerminal()
  })

  const createTerminal = async (opts?: {
    command?: string
    args?: readonly string[]
    title?: string
    cwd?: string
  }) => {
    const ctx = workbench.activeServerCtx()
    const dir = opts?.cwd ?? workbench.activeDirectory()
    if (!ctx || !dir || creating()) return

    setCreating(true)
    const defaultProfile = profiles().find((item) => item.isDefault)
    const chosenCmd = opts?.command ?? defaultProfile?.command
    const chosenArgs = opts?.args ?? (opts?.command ? undefined : defaultProfile?.args)
    const label = opts?.title ?? (chosenCmd ? shellBadgeLabel(chosenCmd) : undefined)
    const title = nextTerminalTitle(
      ptys().map((item) => item.info),
      label,
    )

    const res = await ctx.sdk.api.pty
      .create({
        location: { directory: dir },
        cwd: dir,
        title,
        ...(chosenCmd ? { command: chosenCmd } : {}),
        ...(chosenArgs && chosenArgs.length > 0 ? { args: [...chosenArgs] } : {}),
      })
      .then((out) => ({ ok: true as const, data: out.data }))
      .catch((err) => ({ ok: false as const, message: err instanceof Error ? err.message : String(err) }))
    setCreating(false)

    if (!res.ok) {
      showToast({
        variant: "error",
        title: tr("Failed to create terminal", "Falha ao criar terminal"),
        description: res.message,
      })
      return
    }

    const entry: PtyEntry = { directory: dir, info: res.data }
    setPtys((prev) => (prev.some((item) => item.info.id === entry.info.id) ? prev : [...prev, entry]))
    setSelection({ kind: "pty", id: res.data.id })
  }

  const createFromProfile = async (profile: TerminalProfile) => {
    setShowCustomForm(false)
    await createTerminal({
      command: profile.command,
      args: profile.args,
      title: profile.label,
    })
  }

  const handleCreateCustom = async (event: SubmitEvent) => {
    event.preventDefault()
    const cmd = customCmd().trim()
    if (!cmd) return
    const parsedArgs = customArgs()
      .trim()
      .split(/\s+/)
      .filter((part) => part.length > 0)
    const title = customTitle().trim() || undefined
    setShowCustomForm(false)
    setCustomCmd("")
    setCustomArgs("")
    setCustomTitle("")
    await createTerminal({
      command: cmd,
      args: parsedArgs,
      title,
    })
  }

  const removePty = async (id: string, directory: string) => {
    const ctx = workbench.activeServerCtx()
    if (!ctx) return

    const next = ptys().filter((item) => item.info.id !== id)
    setPtys(next)
    if (selection()?.kind === "pty" && selection()?.id === id) ensureValidSelection(next, persistentPtys(), agentShells())

    const failed = await ctx.sdk.api.pty
      .remove({ ptyID: id, location: { directory } })
      .then(() => undefined)
      .catch((err) => (err instanceof Error ? err.message : String(err)))

    if (failed && !/not found|404/i.test(failed)) {
      showToast({
        variant: "error",
        title: tr("Failed to close terminal", "Falha ao encerrar terminal"),
        description: failed,
      })
    }
  }

  const removePersistent = async (id: string) => {
    const ctx = workbench.activeServerCtx()
    if (!ctx) return

    const next = persistentPtys().filter((item) => item.id !== id)
    setPersistentPtys(next)
    if (selection()?.kind === "persistent" && selection()?.id === id) ensureValidSelection(ptys(), next, agentShells())

    await ctx.sdk.api.experimental.persistentPty.remove({ ptyID: id }).catch(() => undefined)
  }

  const killAgentShell = async (entry: AgentShellEntry) => {
    const ctx = workbench.activeServerCtx()
    if (!ctx) return

    const err = await ctx.sdk.api.shell
      .remove({ id: entry.info.id, location: { directory: entry.directory } })
      .then(() => undefined)
      .catch((cause) => (cause instanceof Error ? cause.message : String(cause)))

    if (err && !/not found|404/i.test(err)) {
      showToast({
        variant: "error",
        title: tr("Failed to terminate command", "Falha ao encerrar comando"),
        description: err,
      })
      return
    }

    workbench.removeShellRun(entry.directory, entry.info.id)
    const next = serverShells().filter((item) => item.info.id !== entry.info.id)
    setServerShells(next)
    if (selection()?.kind === "agent" && selection()?.id === entry.info.id) {
      ensureValidSelection(ptys(), persistentPtys(), next)
    }
  }

  const clearFinished = async () => {
    const ctx = workbench.activeServerCtx()
    if (!ctx) return

    const finishedAgents = agentShells().filter((item) => item.info.status !== "running")
    const finishedPtys = ptys().filter((item) => item.info.status !== "running")

    await Promise.all([
      ...finishedAgents.map((item) =>
        ctx.sdk.api.shell.remove({ id: item.info.id, location: { directory: item.directory } }).catch(() => undefined),
      ),
      ...finishedPtys.map((item) =>
        ctx.sdk.api.pty.remove({ ptyID: item.info.id, location: { directory: item.directory } }).catch(() => undefined),
      ),
    ])

    for (const item of finishedAgents) workbench.removeShellRun(item.directory, item.info.id)

    const runningAgents = serverShells().filter((item) => item.info.status === "running")
    const runningPtys = ptys().filter((item) => item.info.status === "running")
    setServerShells(runningAgents)
    setPtys(runningPtys)
    ensureValidSelection(runningPtys, persistentPtys(), runningAgents)
  }

  const openSession = (sessionID: string) => {
    const conn = workbench.activeServer()
    if (!conn) return
    tabs.select(tabs.addSessionTab({ server: ServerConnection.key(conn), sessionId: sessionID }))
  }

  const clearActive = () => {
    const sel = selection()
    if (!sel || sel.kind === "agent") return
    controllers.get(sel.id)?.clear()
  }

  const closeActive = () => {
    const sel = selection()
    if (!sel) return
    if (sel.kind === "pty") {
      const target = selectedPty()
      if (target) void removePty(target.info.id, target.directory)
      return
    }
    if (sel.kind === "persistent") {
      void removePersistent(sel.id)
      return
    }
    const target = selectedAgent()
    if (target) void killAgentShell(target)
  }

  const handlePtyExited = (id: string) => {
    setPtys((prev) =>
      prev.map((item) => (item.info.id === id ? { ...item, info: { ...item.info, status: "exited" } } : item)),
    )
    setPersistentPtys((prev) => prev.map((item) => (item.id === id ? { ...item, status: "exited" } : item)))
  }

  const totalInteractiveCount = createMemo(() => ptys().length + persistentPtys().length)
  const finishedCount = createMemo(
    () =>
      agentShells().filter((item) => item.info.status !== "running").length +
      ptys().filter((item) => item.info.status !== "running").length,
  )

  const compactSelectionLabel = createMemo(() => {
    const sel = selection()
    if (!sel) return tr("Select terminal...", "Selecionar terminal...")
    if (sel.kind === "pty") {
      const match = selectedPty()
      if (!match) return sel.id
      return `${match.info.title} (${shellBadgeLabel(match.info.command)})`
    }
    if (sel.kind === "persistent") {
      const match = selectedPersistent()
      return match ? `${match.title} (Persistente)` : sel.id
    }
    const match = selectedAgent()
    return match ? `$ ${match.info.command}` : sel.id
  })

  return (
    <Show
      when={workbench.activeServerCtx()}
      fallback={
        <div class="flex size-full flex-col items-center justify-center gap-2 px-4 text-center">
          <TerminalPromptIcon size={18} class="text-v2-icon-icon-muted" />
          <div class="text-[12px] font-medium text-v2-text-text-base">
            {tr("No server connected", "Nenhum servidor conectado")}
          </div>
          <p class="text-[11px] text-v2-text-text-faint">
            {tr(
              "Connect to an Onethy Code server to inspect interactive terminals and agent shells.",
              "Conecte-se a um servidor Onethy Code para inspecionar terminais interativos e shells dos agentes.",
            )}
          </p>
        </div>
      }
    >
      {(ctx) => (
        <div ref={rootRef} class="flex size-full min-h-0 flex-col bg-v2-background-bg-base">
          {/* Top toolbar: active selection / compact dropdown + split +New Terminal ▾ + actions */}
          <div class="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-v2-border-border-muted bg-v2-background-bg-layer-01/50 px-2 select-none">
            <div class="flex min-w-0 flex-1 items-center gap-1.5">
              {/* Compact dropdown selector shown whenever the right sidebar is collapsed or on narrow panels */}
              <Show when={!sidebarVisible()}>
                <Menu gutter={6} placement="bottom-start">
                  <Menu.Trigger
                    type="button"
                    class="flex h-6 max-w-[260px] items-center gap-1.5 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-base px-2 text-[11px] text-v2-text-text-base hover:bg-v2-overlay-simple-overlay-hover"
                  >
                    <TerminalPromptIcon size={12} class="shrink-0 text-v2-text-text-muted" />
                    <span class="truncate">{compactSelectionLabel()}</span>
                    <span class="shrink-0 rounded bg-v2-background-bg-layer-02 px-1 font-mono text-[9.5px] text-v2-text-text-muted">
                      {totalInteractiveCount() + agentShells().length}
                    </span>
                    <Icon name="chevron-down" size="small" class="size-3 shrink-0 text-v2-icon-icon-muted" />
                  </Menu.Trigger>
                  <Menu.Portal>
                    <Menu.Content style={{ "min-width": "270px", "max-height": "340px", "overflow-y": "auto" }}>
                      <Show when={ptys().length > 0 || persistentPtys().length > 0}>
                        <div class="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-v2-text-text-faint">
                          {tr("Terminals", "Terminais")} ({totalInteractiveCount()})
                        </div>
                        <For each={ptys()}>
                          {(entry) => (
                            <Menu.Item onSelect={() => setSelection({ kind: "pty", id: entry.info.id })}>
                              <div class="flex w-full items-center justify-between gap-2">
                                <div class="flex min-w-0 items-center gap-1.5">
                                  <span
                                    class="size-1.5 shrink-0 rounded-full"
                                    classList={{
                                      "bg-v2-state-fg-success": entry.info.status === "running",
                                      "bg-v2-text-text-faint": entry.info.status !== "running",
                                    }}
                                  />
                                  <span class="truncate">{entry.info.title}</span>
                                </div>
                                <span class="shrink-0 font-mono text-[10px] text-v2-text-text-faint">
                                  {shellBadgeLabel(entry.info.command)} · {getFilename(entry.directory) || entry.directory}
                                </span>
                              </div>
                            </Menu.Item>
                          )}
                        </For>
                        <For each={persistentPtys()}>
                          {(p) => (
                            <Menu.Item onSelect={() => setSelection({ kind: "persistent", id: p.id })}>
                              <div class="flex w-full items-center justify-between gap-2">
                                <span class="truncate">{p.title}</span>
                                <span class="shrink-0 font-mono text-[10px] text-v2-text-text-faint">
                                  {tr("Session", "Sessão")} · {getFilename(p.cwd) || p.cwd}
                                </span>
                              </div>
                            </Menu.Item>
                          )}
                        </For>
                      </Show>

                      <Show when={agentShells().length > 0}>
                        <Show when={totalInteractiveCount() > 0}>
                          <Menu.Separator />
                        </Show>
                        <div class="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-v2-text-text-faint">
                          {tr("AI Agents", "Agentes IA")} ({agentShells().length})
                        </div>
                        <For each={agentShells()}>
                          {(entry) => (
                            <Menu.Item onSelect={() => setSelection({ kind: "agent", id: entry.info.id })}>
                              <div class="flex w-full items-center justify-between gap-2">
                                <span class="truncate font-mono text-[11px]">$ {entry.info.command}</span>
                                <span class="shrink-0 text-[10px] text-v2-text-text-faint">
                                  {entry.info.status === "running"
                                    ? tr("running", "rodando")
                                    : entry.info.exit !== undefined
                                      ? `exit ${entry.info.exit}`
                                      : entry.info.status}
                                </span>
                              </div>
                            </Menu.Item>
                          )}
                        </For>
                      </Show>
                    </Menu.Content>
                  </Menu.Portal>
                </Menu>
              </Show>

              <Show when={sidebarVisible()}>
                <div class="flex min-w-0 items-center gap-1.5 px-1 text-[11px] text-v2-text-text-muted">
                  <TerminalPromptIcon size={12} class="shrink-0" />
                  <span class="truncate font-medium text-v2-text-text-base">{compactSelectionLabel()}</span>
                  <Show when={selectedPty()}>
                    {(entry) => (
                      <span class="hidden truncate font-mono text-[10px] text-v2-text-text-faint sm:inline" title={entry().directory}>
                        · {getFilename(entry().directory) || entry().directory} · PID {entry().info.pid}
                      </span>
                    )}
                  </Show>
                </div>
              </Show>

              <Show when={loading() && totalInteractiveCount() === 0 && agentShells().length === 0}>
                <div class="flex items-center gap-1 text-[11px] text-v2-text-text-faint">
                  <Loader width={11} height={11} />
                </div>
              </Show>
            </div>

            <div class="flex shrink-0 items-center gap-1">
              {/* Split +New Terminal with shell profile chooser */}
              <div class="flex items-center">
                <button
                  type="button"
                  disabled={creating() || !workbench.activeDirectory()}
                  class="flex h-6 items-center gap-1 rounded-s-[5px] border border-v2-border-border-muted bg-v2-background-bg-base px-2 text-[11px] font-medium text-v2-text-text-base transition-colors hover:border-v2-border-border-base hover:bg-v2-overlay-simple-overlay-hover disabled:opacity-50"
                  onClick={() => void createTerminal()}
                >
                  <Show when={creating()} fallback={<Icon name="plus" size="small" class="size-3" />}>
                    <Loader width={11} height={11} />
                  </Show>
                  <span>{tr("New Terminal", "Novo Terminal")}</span>
                </button>

                <Menu gutter={6} placement="bottom-end">
                  <Menu.Trigger
                    type="button"
                    disabled={creating() || !workbench.activeDirectory()}
                    aria-label={tr("Choose shell profile", "Escolher perfil de terminal")}
                    class="flex h-6 items-center justify-center rounded-e-[5px] border border-s-0 border-v2-border-border-muted bg-v2-background-bg-base px-1 text-v2-text-text-muted transition-colors hover:border-v2-border-border-base hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base disabled:opacity-50"
                  >
                    <Icon name="chevron-down" size="small" class="size-3" />
                  </Menu.Trigger>
                  <Menu.Portal>
                    <Menu.Content style={{ "min-width": "220px" }}>
                      <For each={profiles()}>
                        {(profile) => (
                          <Menu.Item onSelect={() => void createFromProfile(profile)}>
                            <div class="flex w-full items-center justify-between gap-3">
                              <span>{profile.label}</span>
                              <Show when={profile.isDefault}>
                                <span class="text-[10px] text-v2-text-text-accent">
                                  {tr("default", "padrão")}
                                </span>
                              </Show>
                            </div>
                          </Menu.Item>
                        )}
                      </For>
                      <Show when={profiles().length > 0}>
                        <Menu.Separator />
                      </Show>
                      <Menu.Item onSelect={() => setShowCustomForm((prev) => !prev)}>
                        <span>{tr("Custom shell…", "Shell personalizado…")}</span>
                      </Menu.Item>
                    </Menu.Content>
                  </Menu.Portal>
                </Menu>
              </div>

              <Tooltip placement="top" value={tr("Clear active terminal screen", "Limpar tela do terminal ativo")}>
                <button
                  type="button"
                  disabled={!activeToolbarPty()}
                  class="flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-[11px] text-v2-text-text-muted transition-colors hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base disabled:opacity-40"
                  aria-label={tr("Clear terminal", "Limpar terminal")}
                  onClick={clearActive}
                >
                  <Icon name="outline-reset" size="small" class="size-3.5" />
                </button>
              </Tooltip>

              <Tooltip placement="top" value={tr("Terminate active terminal or process", "Encerrar terminal ou processo ativo")}>
                <button
                  type="button"
                  disabled={!selection()}
                  class="flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-[11px] text-v2-text-text-muted transition-colors hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-state-fg-danger disabled:opacity-40"
                  aria-label={tr("Close terminal", "Encerrar terminal")}
                  onClick={closeActive}
                >
                  <Icon name="trash" size="small" class="size-3.5" />
                </button>
              </Tooltip>

              <Tooltip
                placement="top"
                value={
                  sidebarVisible()
                    ? tr("Hide terminals list", "Ocultar lista de terminais")
                    : tr("Show terminals list", "Mostrar lista de terminais")
                }
              >
                <button
                  type="button"
                  class="flex h-6 items-center justify-center rounded-[5px] px-1.5 text-[11px] transition-colors hover:bg-v2-overlay-simple-overlay-hover"
                  classList={{
                    "bg-v2-overlay-simple-overlay-pressed text-v2-text-text-base": sidebarVisible(),
                    "text-v2-text-text-muted": !sidebarVisible(),
                  }}
                  aria-label={tr("Toggle terminals list", "Alternar lista de terminais")}
                  onClick={() => setSidebarOpenOverride((prev) => !(prev ?? !narrowPanel()))}
                >
                  <Icon name="layout-right" size="small" class="size-3.5" />
                </button>
              </Tooltip>
            </div>
          </div>

          {/* Inline custom shell launcher form */}
          <Show when={showCustomForm()}>
            <form
              class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-v2-border-border-muted bg-v2-background-bg-layer-01 px-2.5 py-1.5 text-[11px]"
              onSubmit={(e) => void handleCreateCustom(e)}
            >
              <input
                type="text"
                value={customCmd()}
                placeholder={tr("Executable (e.g. nu.exe, python, C:\\...\\bash.exe)", "Executável (ex.: cmd.exe, wsl, python)")}
                aria-label={tr("Custom shell executable", "Executável personalizado")}
                class="h-6 min-w-[180px] flex-1 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2 font-mono text-[11px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                onInput={(e) => setCustomCmd(e.currentTarget.value)}
              />
              <input
                type="text"
                value={customArgs()}
                placeholder={tr("Args (optional)", "Argumentos (opcional)")}
                aria-label={tr("Custom shell arguments", "Argumentos do shell")}
                class="h-6 w-[140px] rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2 font-mono text-[11px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                onInput={(e) => setCustomArgs(e.currentTarget.value)}
              />
              <input
                type="text"
                value={customTitle()}
                placeholder={tr("Title (optional)", "Título (opcional)")}
                aria-label={tr("Custom terminal title", "Título do terminal")}
                class="h-6 w-[120px] rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-2 text-[11px] text-v2-text-text-base outline-none focus:border-v2-border-border-focus"
                onInput={(e) => setCustomTitle(e.currentTarget.value)}
              />
              <button
                type="submit"
                disabled={!customCmd().trim() || creating()}
                class="h-6 rounded-[5px] bg-v2-background-bg-accent px-2.5 font-medium text-v2-text-text-inverse disabled:opacity-50"
              >
                {tr("Open", "Abrir")}
              </button>
              <button
                type="button"
                class="h-6 rounded-[5px] px-2 text-v2-text-text-muted hover:text-v2-text-text-base"
                onClick={() => setShowCustomForm(false)}
              >
                {tr("Cancel", "Cancelar")}
              </button>
            </form>
          </Show>

          {/* Main split body: active surface (PTY or Agent Shell) + responsive right sidebar */}
          <div class="flex min-h-0 flex-1 overflow-hidden">
            {/* Viewport */}
            <div class="relative min-w-0 flex-1 overflow-hidden">
              <Show
                when={ptys().length > 0 || persistentPtys().length > 0 || agentShells().length > 0}
                fallback={
                  <Show when={!loading()}>
                    <div class="flex size-full flex-col items-center justify-center gap-2.5 px-4 text-center">
                      <div class="flex size-9 items-center justify-center rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 text-v2-icon-icon-muted">
                        <TerminalPromptIcon size={16} />
                      </div>
                      <div class="text-[12px] font-medium text-v2-text-text-base">
                        {tr("No open terminals or active agent shells", "Nenhum terminal aberto ou shell de agente ativo")}
                      </div>
                      <button
                        type="button"
                        disabled={creating() || !workbench.activeDirectory()}
                        class="flex h-7 items-center gap-1.5 rounded-[6px] bg-v2-background-bg-accent px-3 text-[11.5px] font-medium text-v2-text-text-inverse transition-opacity hover:opacity-90 disabled:opacity-50"
                        onClick={() => void createTerminal()}
                      >
                        <Icon name="plus" size="small" class="size-3.5" />
                        <span>{tr("New Terminal", "Novo Terminal")}</span>
                      </button>
                    </div>
                  </Show>
                }
              >
                {/* Keep all interactive PTY canvases mounted to preserve scrollback and live sessions */}
                <For each={ptyIds()}>
                  {(id) => {
                    const entry = createMemo(() => ptys().find((item) => item.info.id === id))
                    const isSelected = () => selection()?.kind === "pty" && selection()?.id === id
                    const isActive = createMemo(() => props.visible !== false && isSelected())
                    return (
                      <Show when={entry()}>
                        {(current) => (
                          <div class="absolute inset-0" classList={{ hidden: !isSelected() }}>
                            <PtyTerminalSurface
                              pty={current().info}
                              kind="pty"
                              ctx={ctx()}
                              directory={current().directory}
                              active={isActive()}
                              onRegister={(ptyId, ctrl) => controllers.set(ptyId, ctrl)}
                              onUnregister={(ptyId) => controllers.delete(ptyId)}
                              onExited={handlePtyExited}
                            />
                          </div>
                        )}
                      </Show>
                    )
                  }}
                </For>

                <For each={persistentPtyIds()}>
                  {(id) => {
                    const pty = createMemo(() => persistentPtys().find((item) => item.id === id))
                    const isSelected = () => selection()?.kind === "persistent" && selection()?.id === id
                    const isActive = createMemo(() => props.visible !== false && isSelected())
                    return (
                      <Show when={pty()}>
                        {(current) => (
                          <div class="absolute inset-0" classList={{ hidden: !isSelected() }}>
                            <PtyTerminalSurface
                              pty={current()}
                              kind="persistent"
                              ctx={ctx()}
                              directory={current().cwd}
                              active={isActive()}
                              onRegister={(ptyId, ctrl) => controllers.set(ptyId, ctrl)}
                              onUnregister={(ptyId) => controllers.delete(ptyId)}
                              onExited={handlePtyExited}
                            />
                          </div>
                        )}
                      </Show>
                    )
                  }}
                </For>

                <Show when={selectedAgent()}>
                  {(agent) => {
                    const sessionTitle = createMemo(() => {
                      const sid = agent().sessionID
                      if (!sid) return undefined
                      return ctx().data.session.get(sid)?.title
                    })
                    return (
                      <div class="absolute inset-0">
                        <AgentShellSurface
                          shell={agent().info}
                          directory={agent().directory}
                          sessionID={agent().sessionID}
                          sessionTitle={sessionTitle()}
                          ctx={ctx()}
                          active={props.visible !== false}
                          onKill={() => killAgentShell(agent())}
                          onOpenSession={agent().sessionID ? () => openSession(agent().sessionID!) : undefined}
                          onOpenTerminalHere={() => createTerminal({ cwd: agent().directory })}
                        />
                      </div>
                    )
                  }}
                </Show>
              </Show>
            </div>

            {/* VS Code-style unified right sidebar */}
            <Show when={sidebarVisible()}>
              <aside
                aria-label={tr("All terminals and agent shells", "Todos os terminais e shells de agentes")}
                class="flex w-[228px] shrink-0 flex-col border-s border-v2-border-border-muted bg-v2-background-bg-layer-01/35 select-none"
              >
                {/* Search + filters */}
                <div class="flex flex-col gap-1 border-b border-v2-border-border-muted p-1.5">
                  <div class="flex h-6 items-center gap-1 rounded-[5px] border border-v2-border-border-base bg-v2-background-bg-deep px-1.5 focus-within:border-v2-border-border-focus">
                    <Icon name="magnifying-glass" size="small" class="size-3 shrink-0 text-v2-icon-icon-muted" />
                    <input
                      type="text"
                      value={filterText()}
                      placeholder={tr("Filter terminals...", "Filtrar terminais...")}
                      aria-label={tr("Filter terminals and agent processes", "Filtrar terminais e processos")}
                      class="min-w-0 flex-1 bg-transparent text-[11px] text-v2-text-text-base outline-none placeholder:text-v2-text-text-faint"
                      onInput={(e) => setFilterText(e.currentTarget.value)}
                    />
                    <Show when={filterText()}>
                      <button
                        type="button"
                        class="text-v2-icon-icon-muted hover:text-v2-text-text-base"
                        aria-label={tr("Clear filter", "Limpar filtro")}
                        onClick={() => setFilterText("")}
                      >
                        <Icon name="outline-xmark" size="small" class="size-3" />
                      </button>
                    </Show>
                  </div>

                  <div class="flex items-center justify-between gap-1 text-[10px]">
                    <button
                      type="button"
                      class="rounded px-1.5 py-0.5 font-medium transition-colors"
                      classList={{
                        "bg-v2-overlay-simple-overlay-pressed text-v2-text-text-accent": onlyRunning(),
                        "text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base":
                          !onlyRunning(),
                      }}
                      onClick={() => setOnlyRunning((v) => !v)}
                    >
                      {tr("Running only", "Só rodando")}
                    </button>

                    <Show when={finishedCount() > 0}>
                      <button
                        type="button"
                        class="rounded px-1.5 py-0.5 text-v2-text-text-muted transition-colors hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base"
                        onClick={() => void clearFinished()}
                      >
                        {tr("Clear exited", "Limpar finalizados")}
                      </button>
                    </Show>
                  </div>
                </div>

                {/* Grouped items list */}
                <div data-slot="workbench-scroll" class="min-h-0 flex-1 overflow-y-auto p-1">
                  {/* Group 1: Interactive & Persistent Terminals */}
                  <div class="mb-1 flex items-center justify-between px-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-v2-text-text-faint">
                    <span>{tr("Terminals", "Terminais")}</span>
                    <span>{visiblePtys().length + visiblePersistent().length}</span>
                  </div>

                  <Show
                    when={visiblePtys().length + visiblePersistent().length > 0}
                    fallback={
                      <div class="px-2 py-1.5 text-[10.5px] text-v2-text-text-faint">
                        {tr("No open terminals", "Nenhum terminal aberto")}
                      </div>
                    }
                  >
                    <For each={visiblePtys()}>
                      {(entry) => {
                        const isSelected = () => selection()?.kind === "pty" && selection()?.id === entry.info.id
                        const activeDir = workbench.activeDirectory()
                        const isOtherWorkspace = () => activeDir ? !sameDir(activeDir, entry.directory) : false
                        return (
                          <div
                            role="button"
                            tabIndex={0}
                            class="group mb-0.5 flex cursor-pointer items-center justify-between gap-1.5 rounded-[5px] px-1.5 py-1 text-start transition-colors"
                            classList={{
                              "bg-v2-overlay-simple-overlay-pressed text-v2-text-text-base": isSelected(),
                              "text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base":
                                !isSelected(),
                            }}
                            title={`${entry.info.title} · ${entry.info.command} · ${entry.directory}`}
                            onClick={() => setSelection({ kind: "pty", id: entry.info.id })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault()
                                setSelection({ kind: "pty", id: entry.info.id })
                              }
                            }}
                          >
                            <div class="min-w-0 flex-1">
                              <div class="flex items-center gap-1.5">
                                <span
                                  class="size-1.5 shrink-0 rounded-full"
                                  classList={{
                                    "bg-v2-state-fg-success": entry.info.status === "running",
                                    "bg-v2-text-text-faint": entry.info.status !== "running",
                                  }}
                                />
                                <span class="truncate text-[11px] font-medium text-v2-text-text-base">
                                  {entry.info.title}
                                </span>
                              </div>
                              <div class="mt-0.5 flex items-center gap-1 ps-3 text-[9.5px] text-v2-text-text-faint">
                                <span class="rounded bg-v2-background-bg-layer-02 px-1 py-px font-mono text-v2-text-text-muted">
                                  {shellBadgeLabel(entry.info.command)}
                                </span>
                                <span class="truncate" classList={{ "text-v2-text-text-accent": isOtherWorkspace() }}>
                                  {getFilename(entry.directory) || entry.directory}
                                </span>
                              </div>
                            </div>

                            <button
                              type="button"
                              class="flex size-4 shrink-0 items-center justify-center rounded text-v2-icon-icon-muted opacity-0 transition-opacity group-hover:opacity-100 hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-state-fg-danger"
                              aria-label={tr("Close {{title}}", "Encerrar {{title}}", { title: entry.info.title })}
                              onClick={(e) => {
                                e.stopPropagation()
                                void removePty(entry.info.id, entry.directory)
                              }}
                            >
                              <Icon name="outline-xmark" size="small" class="size-3" />
                            </button>
                          </div>
                        )
                      }}
                    </For>

                    <For each={visiblePersistent()}>
                      {(pty) => {
                        const isSelected = () => selection()?.kind === "persistent" && selection()?.id === pty.id
                        return (
                          <div
                            role="button"
                            tabIndex={0}
                            class="group mb-0.5 flex cursor-pointer items-center justify-between gap-1.5 rounded-[5px] px-1.5 py-1 text-start transition-colors"
                            classList={{
                              "bg-v2-overlay-simple-overlay-pressed text-v2-text-text-base": isSelected(),
                              "text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base":
                                !isSelected(),
                            }}
                            title={`${pty.title} · ${pty.cwd}`}
                            onClick={() => setSelection({ kind: "persistent", id: pty.id })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault()
                                setSelection({ kind: "persistent", id: pty.id })
                              }
                            }}
                          >
                            <div class="min-w-0 flex-1">
                              <div class="flex items-center gap-1.5">
                                <span
                                  class="size-1.5 shrink-0 rounded-full"
                                  classList={{
                                    "bg-v2-state-fg-success": pty.status === "running",
                                    "bg-v2-text-text-faint": pty.status !== "running",
                                  }}
                                />
                                <span class="truncate text-[11px] font-medium text-v2-text-text-base">
                                  {pty.title}
                                </span>
                              </div>
                              <div class="mt-0.5 flex items-center gap-1 ps-3 text-[9.5px] text-v2-text-text-faint">
                                <span class="rounded bg-v2-background-bg-layer-02 px-1 py-px font-mono text-v2-text-text-accent">
                                  {shellBadgeLabel(pty.command)}
                                </span>
                                <span class="truncate">{getFilename(pty.cwd) || pty.cwd}</span>
                              </div>
                            </div>

                            <button
                              type="button"
                              class="flex size-4 shrink-0 items-center justify-center rounded text-v2-icon-icon-muted opacity-0 transition-opacity group-hover:opacity-100 hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-state-fg-danger"
                              aria-label={tr("Close {{title}}", "Encerrar {{title}}", { title: pty.title })}
                              onClick={(e) => {
                                e.stopPropagation()
                                void removePersistent(pty.id)
                              }}
                            >
                              <Icon name="outline-xmark" size="small" class="size-3" />
                            </button>
                          </div>
                        )
                      }}
                    </For>
                  </Show>

                  {/* Group 2: AI Agent Shells */}
                  <div class="mt-2 mb-1 flex items-center justify-between border-t border-v2-border-border-muted/60 px-1.5 pt-2 text-[10px] font-semibold uppercase tracking-wider text-v2-text-text-faint">
                    <span>{tr("AI Agents", "Agentes IA")}</span>
                    <span>{visibleAgents().length}</span>
                  </div>

                  <Show
                    when={visibleAgents().length > 0}
                    fallback={
                      <div class="px-2 py-1.5 text-[10.5px] text-v2-text-text-faint">
                        {tr("No agent shell commands yet", "Nenhum comando de agente ainda")}
                      </div>
                    }
                  >
                    <For each={visibleAgents()}>
                      {(entry) => {
                        const isSelected = () => selection()?.kind === "agent" && selection()?.id === entry.info.id
                        const isFailed = () =>
                          entry.info.status === "timeout" ||
                          entry.info.status === "killed" ||
                          (entry.info.status === "exited" && entry.info.exit !== undefined && entry.info.exit !== 0)
                        const sessionTitle = createMemo(() =>
                          entry.sessionID ? ctx().data.session.get(entry.sessionID)?.title : undefined,
                        )
                        return (
                          <div
                            role="button"
                            tabIndex={0}
                            class="group mb-0.5 flex cursor-pointer items-start justify-between gap-1 rounded-[5px] px-1.5 py-1 text-start transition-colors"
                            classList={{
                              "bg-v2-overlay-simple-overlay-pressed text-v2-text-text-base": isSelected(),
                              "text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base":
                                !isSelected(),
                            }}
                            title={`${entry.info.command}\n${entry.directory}`}
                            onClick={() => setSelection({ kind: "agent", id: entry.info.id })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault()
                                setSelection({ kind: "agent", id: entry.info.id })
                              }
                            }}
                          >
                            <div class="min-w-0 flex-1">
                              <div class="flex items-center gap-1.5">
                                <span
                                  class="size-1.5 shrink-0 rounded-full"
                                  classList={{
                                    "onethy-pulse-dot bg-v2-background-bg-accent": entry.info.status === "running",
                                    "bg-v2-state-fg-danger": isFailed(),
                                    "bg-v2-state-fg-success": entry.info.status === "exited" && !isFailed(),
                                  }}
                                />
                                <span class="truncate font-mono text-[10.5px] text-v2-text-text-base">
                                  {entry.info.command}
                                </span>
                              </div>
                              <div class="mt-0.5 flex items-center gap-1 ps-3 text-[9.5px] text-v2-text-text-faint">
                                <Show when={entry.info.exit !== undefined}>
                                  <span
                                    class="font-mono"
                                    classList={{
                                      "text-v2-state-fg-danger": entry.info.exit !== 0,
                                      "text-v2-state-fg-success": entry.info.exit === 0,
                                    }}
                                  >
                                    exit {entry.info.exit}
                                  </span>
                                  <span>·</span>
                                </Show>
                                <span class="truncate">
                                  {sessionTitle() || getFilename(entry.directory) || entry.directory}
                                </span>
                              </div>
                            </div>

                            <Show when={entry.info.status === "running"}>
                              <button
                                type="button"
                                class="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded text-v2-icon-icon-muted opacity-0 transition-opacity group-hover:opacity-100 hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-state-fg-danger"
                                aria-label={tr("Kill command", "Encerrar comando")}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void killAgentShell(entry)
                                }}
                              >
                                <Icon name="stop" size="small" class="size-3" />
                              </button>
                            </Show>
                          </div>
                        )
                      }}
                    </For>
                  </Show>
                </div>
              </aside>
            </Show>
          </div>
        </div>
      )}
    </Show>
  )
}
