import type { Browser } from "@opencode/plugin-browser/rpc"
import type { IpcClient } from "@opencode/plugin/gui"
import type { BrowserPane, PaneEvent } from "./ipc"

type Client = IpcClient<(typeof BrowserPane)["spec"]>

export type InspectEvent = Extract<PaneEvent, { type: "inspect" }>

export type PageEvent = Extract<PaneEvent, { type: "page" }>

export type ShortcutEvent = Extract<PaneEvent, { type: "shortcut" }>

export type CopilotEvent = Extract<PaneEvent, { type: "copilot" }>

export type FindEvent = Extract<PaneEvent, { type: "find" }>

export type DownloadEvent = Extract<PaneEvent, { type: "download" }>

export type DialogEvent = Extract<PaneEvent, { type: "dialog" }>

export type HealthEvent = Extract<PaneEvent, { type: "health" }>

export type RecordEvent = Extract<PaneEvent, { type: "record" }>

export type BookmarkInventory = {
  readonly items: readonly { readonly id: string; readonly url: string; readonly title: string; readonly scope: string }[]
  readonly ports: readonly { readonly port: number; readonly url: string; readonly label: string }[]
}

export type ProfileInventory = {
  readonly activeProfileID: string
  readonly profiles: readonly { readonly id: string; readonly name: string; readonly partition: string }[]
}

export type Zoom = "in" | "out" | "reset"

export type Connection = ReturnType<typeof createConnection>

export type Registration = {
  /** Creates a restored tab's page, which then reports its embed. */
  load(tabID: Browser.TabID): void
  command(command: Browser.Action): Promise<void>
  inspect(tabID: Browser.TabID, enabled: boolean): void
  highlight(tabID: Browser.TabID, ref?: Browser.Ref): void
  zoom(tabID: Browser.TabID, zoom: Zoom): void
  site(tabID: Browser.TabID): Promise<{ cookies: number }>
  clearSite(tabID: Browser.TabID): Promise<void>
  control(tabID: Browser.TabID, mode: "pause" | "resume" | "readonly" | "writable"): Promise<void>
  resolveApproval(id: string, decision: "once" | "always" | "deny"): Promise<void>
  resolveHandoff(id: string, note?: string): Promise<void>
  openIncognito(url?: string): Promise<void>
  profiles(action: "list" | "select" | "create" | "delete", opts?: { id?: string; name?: string }): Promise<ProfileInventory>
  devtools(tabID: Browser.TabID, action: "toggle" | "open" | "close"): Promise<void>
  inspectData(tabID: Browser.TabID, kind: "console" | "network" | "storage"): Promise<unknown>
  findInPage(tabID: Browser.TabID, text: string, opts?: { forward?: boolean; findNext?: boolean; stop?: boolean }): Promise<void>
  openDownload(path: string, action: "open" | "reveal"): Promise<void>
  networkDetail(tabID: Browser.TabID, requestID: string): Promise<unknown>
  errorSnapshot(tabID: Browser.TabID): Promise<{ summary: string }>
  throttle(tabID: Browser.TabID, preset: "online" | "fast3g" | "slow3g" | "offline"): Promise<void>
  bookmarks(action: "list" | "toggle" | "remove", opts?: { url?: string; title?: string; id?: string }): Promise<BookmarkInventory>
  record(tabID: Browser.TabID, action: "start" | "stop" | "clear"): Promise<void>
  close(): void
}

type ConnectionState = {
  registration?: Registration
  browser: Browser.State | null
  /** Host embed per tab page of the current registration. */
  embeds: Readonly<Record<string, string>>
  suspended: boolean
  error?: string
}

// Owns native registration, retry, and suspended tab metadata independently of the mounted session route, and
// mirrors the desktop's tabs into the session's strip.
export function createConnection(input: {
  client: () => Client | undefined
  listen: (binding: string, listener: (event: PaneEvent) => void) => () => void
  target: () => { server: string; session: string }
  /**
   * `mirror` applies the current tabs to the strip; call it right after storing the state, in the same batch, or
   * later once the strip can be written. A mirror that never runs leaves the strip's tabs as they are. `native` is true
   * for an inventory the desktop reported, false for a change made here, such as a new embed or a suspension.
   */
  change: (state: ConnectionState, mirror: () => void, native: boolean) => void
  /** The session's strip: the browser tab IDs it stores, and quietly adding or removing one. */
  strip: {
    stored: () => readonly string[]
    open: (tabID: Browser.TabID) => void
    close: (tabID: string) => void
  }
  focus: (tabID: Browser.TabID) => void
  preview: (path: string) => void
  inspect: (event: InspectEvent) => void
  /** A page's icon or zoom changed. */
  page: (event: PageEvent) => void
  /** A focused page handed a browser or shell shortcut to the window. */
  shortcut: (event: ShortcutEvent) => void
  /** The user put keyboard focus in a page. */
  focused: () => void
  copilot?: (event: CopilotEvent) => void
  find?: (event: FindEvent) => void
  download?: (event: DownloadEvent) => void
  dialog?: (event: DialogEvent) => void
  health?: (event: HealthEvent) => void
  record?: (event: RecordEvent) => void
}) {
  const state: ConnectionState = { browser: null, embeds: {}, suspended: false }
  let disposed = false
  let blocked = false
  let attempts = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  // A registration was wanted while the pane's Ipc was gone; it registers once the Ipc is back.
  let lost = false
  // Tab IDs of the last inventory the strip received, to tell new tabs from ones the user just closed.
  let known: readonly Browser.TabID[] | undefined
  // A native inventory the strip has not received yet; the next mirror that runs prunes with it.
  let pruning = false

  // Mirrors the tabs into the strip, applied after the state so closing a strip tab already finds the desktop's answer.
  // Only tabs new since the last mirrored inventory are added, so a tab the user just closed is not reopened before
  // the desktop confirms. Only a native inventory removes: it closes every stored tab it lacks, so the desktop decides
  // which tabs exist, while suspended, unavailable, and restoring states keep the tabs they will restore.
  const mirror = () => {
    const previous = new Set<string>(known ?? [])
    const ids = state.browser?.tabs.map((tab) => tab.id)
    const prune = pruning
    known = ids
    pruning = false

    if (!ids) return

    if (prune) {
      const listed = new Set<string>(ids)
      input.strip
        .stored()
        .filter((tabID) => !listed.has(tabID))
        .forEach((tabID) => input.strip.close(tabID))
    }

    ids.forEach((tabID) => {
      if (!previous.has(tabID)) input.strip.open(tabID)
    })
  }

  const publish = (native = false) => {
    pruning ||= native
    input.change({ ...state }, mirror, native)
  }

  // The pane itself is unreachable while its main entry restarts or is not active, and main drops every
  // binding without reporting it. Keep the tabs, like an idle eviction, and register again when it returns.
  const suspend = (registration: Registration) => {
    if (disposed || state.registration !== registration) return
    lost = true
    registration.close()
    state.registration = undefined
    state.embeds = {}
    state.suspended = true
    state.error = undefined
    publish()
  }

  // Main closed the binding, or never took it (an SSH server's endpoint is missing while it reconnects).
  // Keep the tabs and register again with backoff; commands sent through it already failed and are not replayed.
  const reopen = (registration: Registration) => {
    if (disposed || state.registration !== registration) return
    registration.close()
    state.registration = undefined
    state.embeds = {}
    state.suspended = false
    state.error = undefined
    publish()
    retry = setTimeout(register, Math.min(30_000, 1_000 * 2 ** attempts++))
  }

  const register = () => {
    if (disposed || blocked || state.registration) return
    const current = input.client()

    if (!current) {
      lost = true

      return
    }

    lost = false
    clearTimeout(retry)

    const registration: Registration = open(
      current,
      input.listen,
      state.browser ? { ...input.target(), restore: state.browser } : input.target(),
      (event) => {
        if (disposed || state.registration !== registration) return

        if (event.type === "focus") return input.focus(event.tabID)

        if (event.type === "preview") return input.preview(event.path)

        if (event.type === "inspect") return input.inspect(event)

        if (event.type === "page") return input.page(event)

        if (event.type === "shortcut") return input.shortcut(event)

        if (event.type === "focused") return input.focused()

        if (event.type === "copilot") return input.copilot?.(event)

        if (event.type === "find") return input.find?.(event)

        if (event.type === "download") return input.download?.(event)

        if (event.type === "dialog") return input.dialog?.(event)

        if (event.type === "health") return input.health?.(event)

        if (event.type === "record") return input.record?.(event)

        if (event.type === "embed") {
          state.embeds = { ...state.embeds, [event.tabID]: event.embed }

          return publish()
        }

        if (event.error === "browser.pane.unsupported" || event.error === "browser.pane.replaced") {
          blocked = true
          registration.close()
          state.registration = undefined
          state.embeds = {}
          state.browser = null
          state.error = event.error
          publish()

          return
        }

        if (event.error === "browser.pane.registration.closed") return reopen(registration)

        if (event.error === "browser.pane.suspended") {
          registration.close()
          state.registration = undefined
          state.embeds = {}
          state.suspended = true

          if (event.state) state.browser = event.state
          state.error = undefined
          publish()

          // Idle eviction has no retry timer. A user or Session execution wakes it on demand.
          return
        }

        if (event.state) attempts = 0
        state.browser = event.state
        state.error = event.error
        publish(true)
      },
      (error) => {
        if (unavailable(error)) return suspend(registration)

        // Main closed a binding it took; its closed-state event decides, whichever of the two arrives first.
        if (error instanceof Error && error.message === "browser.pane.registration.closed") return
        reopen(registration)
      },
    )

    state.registration = registration
    state.embeds = {}
    state.suspended = false
    state.error = undefined
    publish()
  }

  return {
    wake: register,
    /** Follows the pane's Ipc going away and coming back. */
    refresh() {
      if (!input.client()) {
        if (state.registration) suspend(state.registration)

        return
      }

      if (lost) register()
    },
    command(command: Browser.Action) {
      register()
      const registration = state.registration

      if (!registration) {
        const error = new Error("browser.pane.unavailable")

        return Promise.reject(input.client() ? error : Object.assign(error, { code: "unavailable" }))
      }

      return registration.command(command).catch((cause: unknown) => {
        if (unavailable(cause)) suspend(registration)
        throw cause
      })
    },
    inspect(tabID: Browser.TabID, enabled: boolean) {
      state.registration?.inspect(tabID, enabled)
    },
    highlight(tabID: Browser.TabID, ref?: Browser.Ref) {
      state.registration?.highlight(tabID, ref)
    },
    zoom(tabID: Browser.TabID, zoom: Zoom) {
      state.registration?.zoom(tabID, zoom)
    },
    /** The page's site data; undefined while no registration can answer. */
    site: (tabID: Browser.TabID) => state.registration?.site(tabID),
    clearSite: (tabID: Browser.TabID) => state.registration?.clearSite(tabID),
    control: (tabID: Browser.TabID, mode: "pause" | "resume" | "readonly" | "writable") =>
      state.registration?.control(tabID, mode),
    resolveApproval: (id: string, decision: "once" | "always" | "deny") =>
      state.registration?.resolveApproval(id, decision),
    resolveHandoff: (id: string, note?: string) => state.registration?.resolveHandoff(id, note),
    openIncognito: (url?: string) => state.registration?.openIncognito(url),
    profiles: (action: "list" | "select" | "create" | "delete", opts?: { id?: string; name?: string }) =>
      state.registration?.profiles(action, opts),
    devtools: (tabID: Browser.TabID, action: "toggle" | "open" | "close") =>
      state.registration?.devtools(tabID, action),
    inspectData: (tabID: Browser.TabID, kind: "console" | "network" | "storage") =>
      state.registration?.inspectData(tabID, kind),
    findInPage: (
      tabID: Browser.TabID,
      text: string,
      opts?: { forward?: boolean; findNext?: boolean; stop?: boolean },
    ) => state.registration?.findInPage(tabID, text, opts),
    openDownload: (path: string, action: "open" | "reveal") => state.registration?.openDownload(path, action),
    networkDetail: (tabID: Browser.TabID, requestID: string) => state.registration?.networkDetail(tabID, requestID),
    errorSnapshot: (tabID: Browser.TabID) => state.registration?.errorSnapshot(tabID),
    throttle: (tabID: Browser.TabID, preset: "online" | "fast3g" | "slow3g" | "offline") =>
      state.registration?.throttle(tabID, preset),
    bookmarks: (action: "list" | "toggle" | "remove", opts?: { url?: string; title?: string; id?: string }) =>
      state.registration?.bookmarks(action, opts),
    record: (tabID: Browser.TabID, action: "start" | "stop" | "clear") => state.registration?.record(tabID, action),
    dispose() {
      disposed = true
      clearTimeout(retry)
      state.registration?.close()
      state.registration = undefined
    },
  }
}

function open(
  client: Client,
  listen: (binding: string, listener: (event: PaneEvent) => void) => () => void,
  target: { server: string; session: string; restore?: Browser.State },
  listener: (event: PaneEvent) => void,
  failed: (cause: unknown) => void,
): Registration {
  const binding = crypto.randomUUID()
  const status = { closed: false }

  const stop = listen(binding, (event) => {
    if (!status.closed) listener(event)
  })

  const ready = client.register({ binding, ...target })
  // Other failures reach the owner through the closed-state event; keep the bare promise handled.
  void ready.catch(failed)

  return {
    load(tabID) {
      if (status.closed) return
      void ready.then(() => client.load({ binding, tabID })).catch(() => undefined)
    },
    command: (command) => ready.then(() => client.command({ binding, command })),
    inspect(tabID, enabled) {
      if (status.closed) return
      void ready.then(() => client.inspect({ binding, tabID, enabled })).catch(() => undefined)
    },
    highlight(tabID, ref) {
      if (status.closed) return
      void ready
        .then(() => client.highlight(ref === undefined ? { binding, tabID } : { binding, tabID, ref }))
        .catch(() => undefined)
    },
    zoom(tabID, zoom) {
      if (status.closed) return
      void ready.then(() => client.zoom({ binding, tabID, zoom })).catch(() => undefined)
    },
    site: (tabID) => ready.then(() => client.site({ binding, tabID })),
    clearSite: (tabID) => ready.then(() => client.clearSite({ binding, tabID })),
    control: (tabID, mode) => ready.then(() => client.control({ binding, tabID, mode })),
    resolveApproval: (id, decision) => ready.then(() => client.resolveApproval({ binding, id, decision })),
    resolveHandoff: (id, note) =>
      ready.then(() => client.resolveHandoff(note === undefined ? { binding, id } : { binding, id, note })),
    openIncognito: (url) => ready.then(() => client.openIncognito(url === undefined ? { binding } : { binding, url })),
    profiles: (action, opts) =>
      ready.then(() =>
        client.profiles({
          binding,
          action,
          ...(opts?.id !== undefined ? { id: opts.id } : {}),
          ...(opts?.name !== undefined ? { name: opts.name } : {}),
        }),
      ),
    devtools: (tabID, action) => ready.then(() => client.devtools({ binding, tabID, action })),
    inspectData: (tabID, kind) => ready.then(async () => (await client.inspectData({ binding, tabID, kind })).data),
    findInPage: (tabID, text, opts) =>
      ready.then(() =>
        client.findInPage({
          binding,
          tabID,
          text,
          ...(opts?.forward !== undefined ? { forward: opts.forward } : {}),
          ...(opts?.findNext !== undefined ? { findNext: opts.findNext } : {}),
          ...(opts?.stop !== undefined ? { stop: opts.stop } : {}),
        }),
      ),
    openDownload: (path, action) => ready.then(() => client.openDownload({ binding, path, action })),
    networkDetail: (tabID, requestID) =>
      ready.then(async () => (await client.networkDetail({ binding, tabID, requestID })).data),
    errorSnapshot: (tabID) => ready.then(() => client.errorSnapshot({ binding, tabID })),
    throttle: (tabID, preset) => ready.then(() => client.throttle({ binding, tabID, preset })),
    bookmarks: (action, opts) =>
      ready.then(() =>
        client.bookmarks({
          binding,
          action,
          ...(opts?.url !== undefined ? { url: opts.url } : {}),
          ...(opts?.title !== undefined ? { title: opts.title } : {}),
          ...(opts?.id !== undefined ? { id: opts.id } : {}),
        }),
      ),
    record: (tabID, action) => ready.then(() => client.record({ binding, tabID, action })),
    close() {
      if (status.closed) return
      status.closed = true
      stop()
      void ready.then(() => client.close({ binding })).catch(() => undefined)
    },
  }
}

// The bridge rejects with code "unavailable" while the pane's main plugin is not running.
export function unavailable(cause: unknown) {
  return cause instanceof Error && "code" in cause && cause.code === "unavailable"
}
