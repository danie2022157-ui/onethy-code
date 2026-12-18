import { NodeHttpClient } from "@effect/platform-node"
import { Browser } from "@opencode/plugin-browser/rpc"
import { OpenCode } from "@opencode/client/effect"
import { SessionID } from "@opencode/schema/session-id"
import electron, { type BrowserWindow } from "electron"
import { Deferred, Effect, ManagedRuntime, Queue, Schedule, Schema, Stream } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import type { BuiltinMainStorage } from "@opencode/plugin/gui/builtin"
import type { Embeds, Persisted, ServerEndpoints, Windows } from "@opencode/plugin/gui/main"
import { createAccessGuardStorage } from "./access-guard"
import { createBrowserBookmarkStorage } from "./bookmarks"
import { createBrowserPage, type BrowserPage, type Shared } from "./chromium"
import { browserFailure } from "./errors"
import { createBrowserNetwork, type BrowserNetwork } from "./network"
import { startPlaywrightMcpBridge } from "./playwright-mcp-bridge"
import { destinationOrigin, fileURLWithin, refusal } from "./policy"
import { scanLocalPorts } from "./ports"
import { createBrowserProfileStorage } from "./profiles"
import { createRefs } from "./refs"
import type { PaneEvent } from "./ipc"
import { createBrowserRestoreStore } from "./restore"

type Target = { readonly server: string; readonly session: string; readonly restore?: Browser.State }

type Entry = {
  binding: string
  window: number
  win: BrowserWindow
  abort: AbortController
  registered: ReturnType<typeof Promise.withResolvers<void>>
  requests: Map<string, { abort: AbortController; tabID?: Browser.TabID }>
  report?: (event: PaneEvent) => void
  cleanup?: () => void
  pages: Map<Browser.TabID, BrowserPage>
  tabs: Map<Browser.TabID, Browser.Tab>
  focusedTabID: Browser.TabID | null
  partition: string
  lastState?: string
  network?: BrowserNetwork
  storageKey: string
  /**
   * Workspace directories whose files may load as file:// documents. Set only for the desktop's
   * own sidecar: a forwarded or explicit loopback server does not share this machine's disk.
   */
  fileRoots: string[]
}

type NativeBridge = {
  readonly abort: AbortController
  readonly server: { readonly url: string; headers: Readonly<Record<string, string>> }
  entries: Entry[]
  readonly waiters: Set<() => void>
}

const NATIVE_BRIDGE_WAKE_TIMEOUT = 20_000

export type Pane = ReturnType<typeof createBrowserPane>

export function createBrowserPane(input: {
  readonly windows: Windows
  readonly serverEndpoints: ServerEndpoints
  readonly storage: BuiltinMainStorage
  /** The declared store of reserved element refs. */
  readonly refs: Persisted<number, number>
  readonly embeds: Embeds
  readonly emit: (window: number, value: { readonly binding: string; readonly event: PaneEvent }) => void
}) {
  const entries = new Map<string, Entry>()
  const bridges = new Map<string, NativeBridge>()
  const guardedPartitions = new Set<string>()
  const downloads = new Set<string>()
  const restore = createBrowserRestoreStore(input.storage)
  const profiles = createBrowserProfileStorage(input.storage)
  const bookmarks = createBrowserBookmarkStorage(input.storage)

  const emitCopilot = (
    entry: Entry,
    tabID?: Browser.TabID,
    action?: Extract<PaneEvent, { type: "copilot" }>["action"],
  ) => {
    const controlMode = tabID ? guard.tabMode(tabID) : "idle"
    const approval = guard.pendingApproval()
    const handoff = guard.pendingHandoff()
    const event: PaneEvent = {
      type: "copilot",
      controlMode,
      approval: approval ?? null,
      handoff: handoff ?? null,
    }
    if (tabID) {
      publish(entry, { ...event, tabID, ...(action ? { action } : {}) })
      return
    }
    publish(entry, action ? { ...event, action } : event)
  }

  const ensureFileGuard = (partitionName: string) => {
    if (guardedPartitions.has(partitionName)) return
    guardedPartitions.add(partitionName)
    electron.session
      .fromPartition(partitionName)
      .webRequest.onBeforeRequest({ urls: ["file://*/*"] }, (details, callback) => {
        const roots = Array.from(entries.values())
          .filter((item) => item.partition === partitionName || item.tabs.size > 0)
          .flatMap((item) => item.fileRoots)
        callback({ cancel: !fileURLWithin(details.url, roots) })
      })
  }

  const guard = createAccessGuardStorage(input.storage, {
    onStateChange: (tabID) => {
      for (const item of entries.values()) {
        if (item.tabs.has(tabID) || item.pages.has(tabID)) {
          publishState(item)
          emitCopilot(item, tabID)
        }
      }
    },
    onApprovalChanged: () => {
      for (const item of entries.values()) {
        emitCopilot(item, item.focusedTabID ?? undefined)
      }
    },
    onHandoffChanged: () => {
      for (const item of entries.values()) {
        emitCopilot(item, item.focusedTabID ?? undefined)
      }
    },
  })
  const shared: Shared = { ref: createRefs(input.refs) }
  // Page disposals in flight. Finishing a trace or CPU profile can hold a page open, and the pane's own disposal waits
  // for them so a replacement never starts beside old pages still recording.
  const releasing = new Set<Promise<void>>()
  // Keep long-lived RPC requests off Chromium's shared HTTP connection pool.
  const runtime = ManagedRuntime.make(NodeHttpClient.layerNodeHttp)
  let disposed = false

  return {
    async register(window: number, binding: string, target: Target) {
      const server = input.serverEndpoints.get(target.server)

      if (disposed || !server || !destinationOrigin(server.url)) throw new Error("browser.pane.registration.invalid")

      const win = input.windows.get(window)

      if (!win || entries.has(binding)) throw new Error("browser.pane.owner.invalid")

      if (win.isDestroyed() || win.webContents.isDestroyed()) throw new Error("browser.pane.owner.unavailable")
      const sessionID = SessionID.make(target.session)
      const storageKey = `${target.server}\n${sessionID}`
      const saved = restore.load(storageKey)

      const previous = target.restore ?? {
        tabs: saved.tabs.map((tab) => ({
          ...tab,
          title: "",
          generation: 0,
        })),
        focusedTabID: saved.focusedTabID,
      }

      const activeProfile = profiles.active()
      const entry: Entry = {
        binding,
        window,
        win,
        abort: new AbortController(),
        registered: Promise.withResolvers(),
        requests: new Map(),
        pages: new Map(),
        tabs: new Map(
          previous.tabs.map((tab) => [
            tab.id,
            {
              ...tab,
              loading: false,
              canGoBack: false,
              canGoForward: false,
              generation: tab.generation + 1,
            },
          ]),
        ),
        focusedTabID: previous.focusedTabID,
        partition: activeProfile.partition,
        storageKey,
        fileRoots: [],
      }

      // Navigation guards cover documents; subresources (img, script, fetch) also must not read
      // file: URLs outside the roots. Registered once per partition.
      ensureFileGuard(entry.partition)
      // "unsupported" means the server has no browser plugin; the renderer stops retrying.
      let reason: "browser.pane.unsupported" | "browser.pane.replaced" | "browser.pane.suspended" | undefined
      let attached = false
      const stop = () => close(entry, reason)

      const navigate = (event: Electron.Event<{ isMainFrame: boolean; isSameDocument: boolean }>) => {
        if (event.isMainFrame && !event.isSameDocument) stop()
      }

      win.webContents.once("destroyed", stop)
      win.webContents.on("did-start-navigation", navigate)
      entry.cleanup = () => {
        if (win.isDestroyed()) return
        win.webContents.off("destroyed", stop)
        win.webContents.off("did-start-navigation", navigate)
      }

      entries.set(binding, entry)
      void runtime
        .runPromise(
          Effect.gen(function* () {
            const http = yield* HttpClient.HttpClient

            // The renderer never holds the managed sidecar's password; Node requests bypass
            // the webRequest header injection, so the host resolves the credential here in main.
            const client = yield* OpenCode.make({ baseUrl: server.url }).pipe(
              Effect.provideService(
                HttpClient.HttpClient,
                Object.keys(server.headers).length
                  ? HttpClient.mapRequest(http, HttpClientRequest.setHeaders(server.headers))
                  : http,
              ),
            )

            const session = yield* client.session.get({ sessionID })

            // The agent can already read this workspace, so showing its files adds no access.
            if (server.sameMachine) entry.fileRoots = [session.location.directory]

            const options = {
              location: { directory: session.location.directory, workspace: session.location.workspaceID },
            }

            const attachment = { sessionID, connectionID: crypto.randomUUID() }
            const rpc = client.rpc(Browser.Definition)
            entry.network = yield* createBrowserNetwork({
              rpc,
              attachment,
              location: options.location,
              partition: entry.partition,
            })
            const connected = yield* Deferred.make<void>()
            const outbound = yield* Queue.unbounded<Effect.Effect<void>>()

            // A send that fails because the server already replaced or closed this attachment must
            // not decide the close reason; only the attach call's outcome does.
            const send = (effect: Effect.Effect<unknown, unknown>) =>
              Queue.offerUnsafe(
                outbound,
                effect.pipe(Effect.catchCause((cause) => Effect.logWarning("Browser send failed", cause))),
              )

            const reply = (requestID: string, outcome: Browser.Outcome) =>
              send(
                rpc.result({ ...attachment, requestID, outcome: Schema.encodeSync(Browser.Outcome)(outcome) }, options),
              )

            // The window hears every event at once; it never waits on the server, which can stall for
            // hundreds of milliseconds while it serves the page's own traffic. The server's copy of the
            // inventory resolves every tab ID, so a state is retried until it arrives or the attachment
            // ends; the results queued behind it then never name a tab the server lacks. "unavailable"
            // means the server already dropped this attachment, which attach reports.
            entry.report = (event) => {
              publish(entry, event)

              if (event.type !== "state") return
              send(
                rpc.state({ ...attachment, state: event.state ?? { tabs: [], focusedTabID: null } }, options).pipe(
                  Effect.retry({
                    while: (error) => !("type" in error && error.type === "unavailable"),
                    schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("10 seconds")]),
                  }),
                ),
              )
            }

            const receive = client.event.subscribe().pipe(
              Stream.runForEach((event) =>
                Effect.gen(function* () {
                  if (event.type === "server.connected") {
                    yield* Deferred.succeed(connected, undefined)

                    return
                  }

                  if (
                    event.type !== "rpc.experimental.browser.control" ||
                    event.data.connectionID !== attachment.connectionID
                  )
                    return

                  const message = yield* Schema.decodeUnknownEffect(Browser.Control)(event.data).pipe(
                    Effect.tapError(() =>
                      Effect.sync(() => {
                        reason = "browser.pane.unsupported"
                      }),
                    ),
                  )

                  if (message.type === "attached") {
                    attached = true
                    attachNativeBridge(entry, server, options.location)

                    return entry.registered.resolve()
                  }

                  if (message.type === "cancel") return entry.requests.get(message.requestID)?.abort.abort()
                  const abort = new AbortController()
                  entry.requests.set(message.requestID, { abort })
                  yield* rpc.command({ ...attachment, requestID: message.requestID }, options).pipe(
                    Effect.flatMap((command) =>
                      Effect.promise(async () => {
                        entry.requests.set(
                          message.requestID,
                          "tabID" in command.action ? { abort, tabID: command.action.tabID } : { abort },
                        )
                        reply(
                          message.requestID,
                          await execute(entry, command, abort.signal).then(
                            (result) => ({ type: "success" as const, result }),
                            (cause: unknown) => browserFailure(command.action, cause),
                          ),
                        )
                      }),
                    ),
                    Effect.ensuring(Effect.sync(() => entry.requests.delete(message.requestID))),
                    // An operation this desktop cannot decode comes from a newer plugin; answer it so
                    // the agent does not wait out the server's timeout.
                    Effect.tapError((error) =>
                      Effect.sync(() => {
                        if (!Schema.isSchemaError(error)) return
                        reply(message.requestID, {
                          type: "failure",
                          code: "unsupported",
                          message:
                            "This desktop app does not support the requested browser operation. Ask the user to update the desktop app, or use another operation.",
                        })
                      }),
                    ),
                    // A request that vanished (cancelled before retrieval) fails only that request.
                    // Transport loss surfaces through the event stream and attach call instead.
                    Effect.catchCause((cause) =>
                      abort.signal.aborted ? Effect.void : Effect.logWarning("Browser command failed", cause),
                    ),
                    Effect.forkScoped,
                  )
                }),
              ),
            )

            yield* Effect.raceAllFirst([
              receive,
              Stream.fromQueue(outbound).pipe(Stream.runForEach((send) => send)),
              Deferred.await(connected).pipe(
                Effect.andThen(
                  rpc.attach({ ...attachment, version: 5 }, options).pipe(
                    Effect.catchIf(
                      (error) => error instanceof Object && "type" in error && error.type === "rpc.invalid_input",
                      () => rpc.attach({ ...attachment, version: 4 }, options),
                    ),
                  ),
                ),
                Effect.tap((result) =>
                  Effect.sync(() => {
                    if (result === "replaced") reason = "browser.pane.replaced"
                  }),
                ),
              ),
            ])
          }).pipe(
            Effect.scoped,
            Effect.tapError((error) =>
              Effect.sync(() => {
                const type = error instanceof Object && "type" in error ? error.type : undefined

                if (type === "rpc.unavailable" && attached) {
                  reason = "browser.pane.suspended"

                  return
                }

                if (type === "rpc.unavailable" || type === "rpc.method_not_found" || type === "rpc.invalid_input")
                  reason = "browser.pane.unsupported"
              }),
            ),
            Effect.ensuring(Effect.sync(stop)),
          ),
          { signal: entry.abort.signal },
        )
        .catch(stop)
      const timeout = setTimeout(stop, 15_000)
      await entry.registered.promise.finally(() => clearTimeout(timeout))

      if (entries.get(binding) !== entry) throw new Error("browser.pane.registration.closed")
      publishState(entry)
    },
    load(window: number, binding: string, tabID: Browser.TabID) {
      load(owned(window, binding), tabID)
    },
    async inspect(window: number, binding: string, tabID: Browser.TabID, enabled: boolean) {
      await owned(window, binding).pages.get(tabID)?.inspect(enabled)
    },
    async highlight(window: number, binding: string, tabID: Browser.TabID, ref?: Browser.Ref) {
      await owned(window, binding).pages.get(tabID)?.highlight(ref)
    },
    zoom(window: number, binding: string, tabID: Browser.TabID, direction: "in" | "out" | "reset") {
      owned(window, binding).pages.get(tabID)?.zoom(direction)
    },
    async site(window: number, binding: string, tabID: Browser.TabID) {
      return (await owned(window, binding).pages.get(tabID)?.site()) ?? { cookies: 0 }
    },
    async clearSite(window: number, binding: string, tabID: Browser.TabID) {
      await owned(window, binding).pages.get(tabID)?.clearSite()
    },
    control(window: number, binding: string, tabID: Browser.TabID, mode: "pause" | "resume" | "readonly" | "writable") {
      const entry = owned(window, binding)
      if (mode === "pause") {
        guard.pauseTab(tabID)
        entry.pages.get(tabID)?.showAgentOverlay({ kind: "clear" })
      }
      if (mode === "resume") guard.resumeTab(tabID)
      if (mode === "readonly") guard.setReadOnly(tabID, true)
      if (mode === "writable") guard.setReadOnly(tabID, false)
      emitCopilot(entry, tabID)
    },
    resolveApproval(window: number, binding: string, id: string, decision: "once" | "always" | "deny") {
      const entry = owned(window, binding)
      guard.resolveApproval(id, decision)
      emitCopilot(entry, entry.focusedTabID ?? undefined)
    },
    resolveHandoff(window: number, binding: string, id: string, note?: string) {
      const entry = owned(window, binding)
      guard.resolveHandoffById(id, true, note)
      emitCopilot(entry, entry.focusedTabID ?? undefined)
    },
    async openIncognito(window: number, binding: string, url?: string) {
      const entry = owned(window, binding)
      await entry.registered.promise
      if (entries.get(binding) !== entry) throw new Error("browser.pane.unavailable")
      const partition = profiles.incognitoPartition()
      ensureFileGuard(partition)
      const page = create(entry, true, undefined, undefined, { partition, incognito: true, profile: "incognito" })
      focus(entry, page.state().id)
      await page.ready
      if (url) {
        await page.execute({ action: { type: "navigate", tabID: page.state().id, url }, files: [] }, new AbortController().signal)
      }
      publishState(entry)
    },
    profiles(
      window: number,
      binding: string,
      opts: { action: "list" | "select" | "create" | "delete"; id?: string; name?: string },
    ) {
      const entry = owned(window, binding)
      if (opts.action === "select" && opts.id) {
        profiles.setActive(opts.id)
      }
      if (opts.action === "create" && opts.name) {
        profiles.create(opts.name)
      }
      if (opts.action === "delete" && opts.id) {
        profiles.remove(opts.id)
      }
      const active = profiles.active()
      entry.partition = active.partition
      ensureFileGuard(entry.partition)
      return {
        activeProfileID: active.id,
        profiles: profiles.list().map((item) => ({ id: item.id, name: item.name, partition: item.partition })),
      }
    },
    devtools(window: number, binding: string, tabID: Browser.TabID, action: "toggle" | "open" | "close") {
      owned(window, binding).pages.get(tabID)?.openDevTools(action)
    },
    async inspectData(window: number, binding: string, tabID: Browser.TabID, kind: "console" | "network" | "storage") {
      const page = owned(window, binding).pages.get(tabID)
      const data = page ? await page.inspectData(kind) : null
      return { data }
    },
    findInPage(
      window: number,
      binding: string,
      tabID: Browser.TabID,
      text: string,
      opts?: { forward?: boolean; findNext?: boolean; stop?: boolean },
    ) {
      owned(window, binding).pages.get(tabID)?.findInPage(text, opts)
    },
    async openDownload(window: number, binding: string, filePath: string, action: "open" | "reveal") {
      owned(window, binding)
      if (!downloads.has(filePath)) throw new Error("Download file is unavailable.")
      if (action === "open") {
        await electron.shell.openPath(filePath)
        return
      }
      electron.shell.showItemInFolder(filePath)
    },
    async networkDetail(window: number, binding: string, tabID: Browser.TabID, requestID: string) {
      const page = owned(window, binding).pages.get(tabID)
      const data = page ? await page.inspectNetworkRequest(requestID) : null

      return { data }
    },
    errorSnapshot(window: number, binding: string, tabID: Browser.TabID) {
      const page = owned(window, binding).pages.get(tabID)

      return { summary: page ? page.errorSnapshot() : "No page loaded." }
    },
    async throttle(
      window: number,
      binding: string,
      tabID: Browser.TabID,
      preset: "online" | "fast3g" | "slow3g" | "offline",
    ) {
      await owned(window, binding).pages.get(tabID)?.setNetworkThrottle(preset)
    },
    async bookmarks(
      window: number,
      binding: string,
      opts: { action: "list" | "toggle" | "remove"; url?: string; title?: string; id?: string },
    ) {
      const entry = owned(window, binding)
      const scope = entry.fileRoots[0] ?? "global"

      if (opts.action === "toggle" && opts.url) {
        bookmarks.toggle({ url: opts.url, title: opts.title ?? opts.url, scope })
      }

      if (opts.action === "remove" && opts.id) {
        bookmarks.remove(opts.id)
      }

      const ports = await scanLocalPorts().catch(() => [])

      return {
        items: bookmarks.list(scope).map((item) => ({
          id: item.id,
          url: item.url,
          title: item.title,
          scope: item.scope,
        })),
        ports: [...ports],
      }
    },
    async record(window: number, binding: string, tabID: Browser.TabID, action: "start" | "stop" | "clear") {
      const entry = owned(window, binding)
      const page = entry.pages.get(tabID)

      if (action === "start") {
        await page?.setRecording(true)
        publish(entry, { type: "record", tabID, recording: true })

        return
      }

      if (action === "stop") {
        await page?.setRecording(false)
        publish(entry, { type: "record", tabID, recording: false })

        return
      }

      publish(entry, { type: "record", tabID, recording: false })
    },
    async command(window: number, binding: string, command: Browser.Action) {
      const entry = owned(window, binding)
      await entry.registered.promise
      if (entries.get(binding) !== entry) throw new Error("browser.pane.unavailable")
      const url = command.type === "navigate" || command.type === "tabs.open" ? command.url : undefined
      // The window explains a refused address by its code; the agent's commands get main's own message instead.
      const reason = url === undefined ? undefined : refusal(url, { fileRoots: entry.fileRoots })

      if (reason) throw new Error(reason)
      // A navigation that the next one replaced, such as a second submit or a redirect, rejects with ERR_ABORTED while
      // the tab goes on loading. It is not a failed request; a page that fails to load reports its own error.
      await execute(entry, { action: command, files: [] }, new AbortController().signal, false).catch((error: Error) => {
        if (!("code" in error) || error.code !== "ERR_ABORTED") throw error
      })
    },
    async close(window: number, binding: string) {
      const entry = owned(window, binding)
      restore.remove(entry.storageKey)
      close(entry)
    },
    /**
     * The plugin is going away (reload, disable, or quit). Windows keep each pane's tabs as a
     * suspended attachment, like an idle server eviction, and register again once the pane is back.
     */
    async dispose() {
      disposed = true
      bridges.forEach((bridge) => bridge.abort.abort())
      bridges.clear()
      entries.forEach((entry) => close(entry, "browser.pane.suspended"))
      await Promise.all(releasing)
      await runtime.dispose()
    },
  }

  // The native `onethy-playwright` MCP stays attached per workspace location for the pane plugin's whole lifetime.
  // Session attachments come and go (idle eviction, route changes); tool calls go to the newest live one, and a call
  // that arrives while every attachment is suspended waits for the next one (a Session execution wakes it).
  function attachNativeBridge(
    entry: Entry,
    server: { readonly url: string; readonly headers: Readonly<Record<string, string>> },
    location: { readonly directory: string; readonly workspace?: string },
  ) {
    const key = `${server.url}\n${location.directory}\n${location.workspace ?? ""}`
    const existing = bridges.get(key)
    const bridge: NativeBridge = existing ?? {
      abort: new AbortController(),
      server: { url: server.url, headers: server.headers },
      entries: [],
      waiters: new Set<() => void>(),
    }
    bridge.server.headers = server.headers
    bridge.entries = [...bridge.entries.filter((item) => item !== entry && isLive(item)), entry]
    bridge.waiters.forEach((wake) => wake())
    bridge.waiters.clear()

    if (existing) return
    bridges.set(key, bridge)
    startPlaywrightMcpBridge({
      server: bridge.server,
      location,
      execute: async (action, files = []) => {
        const live = await liveEntry(bridge)
        return execute(live, { action, files }, live.abort.signal, true)
      },
      signal: bridge.abort.signal,
    })
  }

  function isLive(entry: Entry) {
    return entries.get(entry.binding) === entry && !entry.abort.signal.aborted
  }

  async function liveEntry(bridge: NativeBridge) {
    const current = bridge.entries.findLast(isLive)
    if (current) return current

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        bridge.waiters.delete(done)
        reject(
          new Error(
            "O navegador do OnethyCode está suspenso. Abra a sessão no OnethyCode Desktop e tente novamente.",
          ),
        )
      }, NATIVE_BRIDGE_WAKE_TIMEOUT)
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      bridge.waiters.add(done)
    })

    const next = bridge.entries.findLast(isLive)
    if (!next) throw new Error("browser.pane.unavailable")
    return next
  }

  function owned(window: number, binding: string) {
    const entry = entries.get(binding)

    if (!entry || entry.window !== window) throw new Error("browser.pane.unavailable")

    return entry
  }

  function publish(entry: Entry, event: PaneEvent) {
    if (!entries.has(entry.binding) || entry.win.isDestroyed() || entry.win.webContents.isDestroyed()) return
    input.emit(entry.window, { binding: entry.binding, event })
  }

  function close(entry: Entry, reason = "browser.pane.registration.closed") {
    if (entries.get(entry.binding) !== entry) return
    entry.report = undefined
    entry.requests.forEach((request) => request.abort.abort())
    entry.requests.clear()
    const suspended = reason === "browser.pane.suspended"

    if (suspended) publishState(entry, reason)
    entry.pages.forEach((page) => void release(page).catch(() => undefined))
    entry.pages.clear()
    entry.tabs.clear()
    entry.focusedTabID = null

    if (!suspended) publishState(entry, reason)
    entries.delete(entry.binding)
    entry.registered.reject(new Error("browser.pane.registration.closed"))
    entry.cleanup?.()
    entry.abort.abort()
  }

  async function closePage(entry: Entry, tabID: Browser.TabID, error?: string) {
    const page = entry.pages.get(tabID)

    if (!entry.tabs.has(tabID))
      throw new Error(
        "This tab is no longer available. Call browser.tabs.list({}) and use an existing tabID from this session.",
      )
    const focused = entry.focusedTabID === tabID
    entry.requests.forEach((request) => {
      if (request.tabID === tabID) request.abort.abort()
    })
    entry.pages.delete(tabID)
    entry.tabs.delete(tabID)
    guard.clearTab(tabID)

    if (focused) entry.focusedTabID = entry.tabs.keys().next().value ?? null

    if (page) await release(page)
    publishState(entry, error)
  }

  function release(page: BrowserPage) {
    const done = page.dispose()
    const settled = done.catch(() => undefined)
    releasing.add(settled)
    void settled.finally(() => releasing.delete(settled))

    return done
  }

  function publishState(entry: Entry, error?: string) {
    const current = { type: "state" as const, state: inventory(entry) }
    const event = error === undefined ? current : { ...current, error }

    // Teardown publishes an empty inventory to the renderer, but the saved URLs survive app exit.
    if (entry.report)
      restore.save(entry.storageKey, {
        tabs: event.state.tabs.map((tab) => ({
          id: tab.id,
          // A restored page can publish before Chromium assigns its URL.
          url: tab.url || entry.tabs.get(tab.id)?.url || "about:blank",
        })),
        focusedTabID: entry.focusedTabID,
      })
    const next = JSON.stringify(event)

    if (entry.lastState === next) return
    entry.lastState = next
    report(entry, event)
  }

  function report(entry: Entry, event: PaneEvent) {
    if (entry.report) return entry.report(event)
    publish(entry, event)
  }

  function inventory(entry: Entry): Browser.State {
    return {
      tabs: Array.from(entry.tabs, ([id, tab]) => entry.pages.get(id)?.state() ?? tab),
      focusedTabID: entry.focusedTabID,
    }
  }

  function load(entry: Entry, tabID: Browser.TabID) {
    const page = entry.pages.get(tabID)

    if (page) return page
    const tab = entry.tabs.get(tabID)

    if (!tab) return undefined

    if (!entry.network) {
      void entry.registered.promise
        .then(() => {
          if (entries.get(entry.binding) !== entry || entry.pages.has(tabID)) return
          const restored = entry.tabs.get(tabID)
          if (restored) create(entry, true, undefined, restored)
        })
        .catch(() => undefined)

      return undefined
    }

    return create(entry, true, undefined, tab)
  }

  function create(
    entry: Entry,
    initialize = true,
    popupOptions?: Electron.BrowserWindowConstructorOptions,
    restore?: Browser.Tab,
    overrides?: { partition?: string; incognito?: boolean; profile?: string },
  ) {
    if (!entry.network) throw new Error("Browser network is not ready; no tab was opened.")
    const id = restore?.id ?? Browser.TabID.make(`tab_${crypto.randomUUID()}`)
    const partition = overrides?.partition ?? (restore?.incognito ? profiles.incognitoPartition() : entry.partition)
    const incognito = overrides?.incognito ?? restore?.incognito ?? false
    const profile = overrides?.profile ?? restore?.profile ?? profiles.active().id
    ensureFileGuard(partition)

    const fail = () => {
      if (entry.pages.has(id)) void closePage(entry, id, "page_crashed").catch(() => undefined)
    }

    const page = createBrowserPage(entry.win, {
      id,
      partition,
      network: entry.network,
      incognito,
      profile,
      controlMode: () => guard.tabMode(id),
      checkPermission: (url, permission) => guard.checkSitePermission(id, url, permission),
      onSitePermission: (origin, permission, grant) => guard.setSitePermission(origin, permission, grant),
      onDownload: (info) => {
        if (info.savePath) downloads.add(info.savePath)
        publish(entry, { type: "download", tabID: id, ...info })
      },
      onFindResult: (result) => publish(entry, { type: "find", tabID: id, ...result }),
      onDialog: (dialog) => publish(entry, { type: "dialog", tabID: id, dialog }),
      onHealth: (health) => publish(entry, { type: "health", tabID: id, ...health }),
      onRecordedStep: (step) => publish(entry, { type: "record", tabID: id, recording: true, step }),
      onOpenLink: (url) => {
        void execute(entry, { action: { type: "tabs.open", url }, files: [] }, new AbortController().signal, false).catch(
          () => undefined,
        )
      },
      initialize,
      restore,
      popupOptions,
      fileRoots: () => entry.fileRoots,
      shared,
      embeds: input.embeds,
      fail,
      publish: (error) => {
        if (entry.pages.has(id)) publishState(entry, error)
      },
      inspect: (event) => {
        if (entry.pages.has(id)) report(entry, { type: "inspect", tabID: id, ...event })
      },
      // Icons and zoom are local to this desktop, and follow the states reported before them, so the window files a new
      // page's icon under that page's URL.
      detail: (value) => {
        if (entry.pages.has(id)) report(entry, { type: "page", tabID: id, ...value })
      },
      zoomed: () => entry.pages.forEach((page) => page.detail()),
      shortcut: (shortcut) => {
        if (!entry.pages.has(id) || entry.focusedTabID !== id || entry.win.isDestroyed()) return

        // The page held keyboard focus; the command runs in the app, which may move focus there, as ⌘L does.
        if (entry.win.isFocused()) entry.win.webContents.focus()
        publish(entry, { type: "shortcut", ...shortcut })
      },
      focused: () => {
        if (entry.pages.has(id) && entry.focusedTabID === id) publish(entry, { type: "focused", tabID: id })
      },
      popup: (popupOptions, background) => {
        const popup = create(entry, false, popupOptions)

        if (!background) focus(entry, popup.state().id)

        return popup.contents
      },
    })

    entry.pages.set(id, page)
    entry.tabs.set(id, restore ?? page.state())
    // Straight to the window, not through the server report: the embed is local to this desktop.
    publish(entry, { type: "embed", tabID: id, embed: page.embed })
    void page.ready
      .then(() => {
        if (entry.pages.get(id) === page) publishState(entry)
      })
      .catch(fail)

    return page
  }

  function jsonResult(value: unknown, files: readonly Browser.File[] = []): Browser.Result {
    return {
      value: Schema.decodeUnknownSync(Schema.Json)(value),
      files: [...files],
    }
  }

  async function execute(
    entry: Entry,
    command: Browser.Command,
    signal: AbortSignal,
    enforceGuard = true,
  ): Promise<Browser.Result> {
    const action = command.action

    if (signal.aborted)
      throw new Error(
        "Browser request was cancelled. Do not repeat a mutating action until you have inspected its outcome.",
      )

    if (action.type === "tabs.list") return jsonResult(inventory(entry))

    if (action.type === "preview") {
      // The renderer owns file tabs; it resolves the path against the session's workspace.
      report(entry, { type: "preview", path: action.path })

      return jsonResult({ path: action.path })
    }

    if (action.type === "tabs.open") {
      const page = create(entry)
      const tabID = page.state().id

      if (action.focus !== false) focus(entry, tabID)
      await page.ready

      // A new page already loads about:blank, so only another address needs a navigation.
      if (action.url !== undefined) {
        if (enforceGuard) {
          await guard.guardCommand({ tabID, action, signal }).catch(async (error: unknown) => {
            if (page.state().url === "about:blank") await closePage(entry, tabID).catch(() => undefined)
            throw error
          })
        }
        await page.execute({ action: { type: "navigate", tabID, url: action.url }, files: [] }, signal)
      }
      publishState(entry)

      return jsonResult(page.state())
    }

    const tab = inventory(entry).tabs.find((tab) => tab.id === action.tabID)

    if (!tab)
      throw new Error(
        "Browser tab is unavailable. Call browser.tabs.list({}) and use an existing tabID from this session; a closed tab is not replaced automatically.",
      )

    if (action.type === "tabs.focus") {
      focus(entry, action.tabID)

      return jsonResult(tab)
    }

    if (action.type === "tabs.close") {
      await closePage(entry, action.tabID)

      return jsonResult(inventory(entry))
    }

    if (action.type === "handoff.request") {
      const outcome = await guard.requestHandoff(action.tabID, action.reason, action.message, signal)
      const current = inventory(entry).tabs.find((item) => item.id === action.tabID) ?? tab
      return jsonResult({
        tab: current,
        resumed: outcome.resumed,
        ...(outcome.note !== undefined ? { note: outcome.note } : {}),
      })
    }

    const actionID = crypto.randomUUID()
    if (enforceGuard) {
      if (action.type === "navigate") focus(entry, action.tabID)
      await guard.guardCommand({ tabID: action.tabID, currentUrl: tab.url, action, signal })
      guard.setAgentActive(action.tabID, true)
      emitCopilot(entry, action.tabID, {
        id: actionID,
        method: action.type,
        label: describeAction(action),
        status: "running",
        timestamp: Date.now(),
      })
    }

    try {
      const page = entry.pages.get(action.tabID) ?? create(entry, true, undefined, tab)
      await page.ready
      const result = await page.execute(command, signal)
      publishState(entry)
      if (enforceGuard) {
        const shouldCaptureThumb =
          action.type === "click" ||
          action.type === "fill" ||
          action.type === "fill_form" ||
          action.type === "navigate" ||
          action.type === "select" ||
          action.type === "check" ||
          action.type === "scroll"
        const thumbnail = shouldCaptureThumb ? await page.captureThumbnail().catch(() => undefined) : undefined
        const doneAction: Extract<PaneEvent, { type: "copilot" }>["action"] = {
          id: actionID,
          method: action.type,
          label: describeAction(action),
          status: "done",
          timestamp: Date.now(),
        }
        emitCopilot(
          entry,
          action.tabID,
          thumbnail ? { ...doneAction, thumbnail } : doneAction,
        )
      }

      return result
    } catch (cause) {
      if (enforceGuard) {
        emitCopilot(entry, action.tabID, {
          id: actionID,
          method: action.type,
          label: describeAction(action),
          status: "error",
          timestamp: Date.now(),
        })
      }
      throw cause
    } finally {
      if (enforceGuard) {
        guard.setAgentActive(action.tabID, false)
      }
    }
  }

  function describeAction(action: Browser.Action) {
    if ("url" in action && action.url) return `${action.type} ${action.url.slice(0, 64)}`
    if ("ref" in action && action.ref) return `${action.type} ${action.ref}`
    return action.type
  }

  function focus(entry: Entry, tabID: Browser.TabID) {
    entry.focusedTabID = tabID
    publishState(entry)
    report(entry, { type: "focus", tabID })
  }
}
