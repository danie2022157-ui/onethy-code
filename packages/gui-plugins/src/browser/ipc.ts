import { Browser } from "@opencode/plugin-browser/rpc"
import { Schema } from "effect"
import { Ipc } from "@opencode/plugin/gui"
import { RecordedStep } from "./flow-recorder"

const text = (maximum: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum))

const detail = (maximum: number) => Schema.String.check(Schema.isMaxLength(maximum))

const binding = text(128)

/** The longest page icon data URL main reports: a 32px PNG is a few kilobytes; larger icons are dropped. */
export const MAX_ICON_URL = 24_576

/** An element the user picked in the page. The ref stays valid for browser tools until the page navigates. */
export const PaneElement = Schema.Struct({
  ref: Browser.Ref,
  selector: detail(2_048),
  label: detail(512),
  role: Schema.optionalKey(detail(128)),
  name: Schema.optionalKey(detail(512)),
  text: Schema.optionalKey(detail(512)),
  /** Border box in the native view's DIPs. */
  rect: Schema.Struct({ x: Schema.Finite, y: Schema.Finite, width: Schema.Finite, height: Schema.Finite }),
})

export type PaneElement = typeof PaneElement.Type

export const PaneEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("focus"), tabID: Browser.TabID }),
  Schema.Struct({ type: Schema.Literal("preview"), path: text(2_048) }),
  Schema.Struct({
    type: Schema.Literal("state"),
    state: Schema.NullOr(Browser.State),
    error: Schema.optionalKey(Schema.String),
  }),
  // A tab's page exists; the renderer lays it out through this host embed.
  Schema.Struct({ type: Schema.Literal("embed"), tabID: Browser.TabID, embed: text(256) }),
  // The page's element picker started, stopped, or picked an element.
  Schema.Struct({
    type: Schema.Literal("inspect"),
    tabID: Browser.TabID,
    active: Schema.Boolean,
    element: Schema.optionalKey(PaneElement),
  }),
  // Details only this desktop shows, kept out of the server's tab state: the page's icon as a data URL, and its zoom
  // factor, 1 at 100%.
  Schema.Struct({
    type: Schema.Literal("page"),
    tabID: Browser.TabID,
    icon: Schema.optionalKey(detail(MAX_ICON_URL).check(Schema.isStartingWith("data:image/"))),
    zoom: Schema.Finite.check(Schema.isBetween({ minimum: 0.25, maximum: 5 })),
  }),
  // The user put keyboard focus in the page, outside the window's own document.
  Schema.Struct({ type: Schema.Literal("focused"), tabID: Browser.TabID }),
  // The page handed a browser or shell shortcut to the window, which runs it as its own key press.
  Schema.Struct({
    type: Schema.Literal("shortcut"),
    key: text(64),
    code: detail(64),
    ctrl: Schema.Boolean,
    meta: Schema.Boolean,
    shift: Schema.Boolean,
    alt: Schema.Boolean,
  }),
  // Antigravity co-pilot status, inline approval prompts, human handoffs, and recent action timeline.
  Schema.Struct({
    type: Schema.Literal("copilot"),
    tabID: Schema.optionalKey(Browser.TabID),
    controlMode: Schema.Literals(["idle", "agent", "paused", "handoff", "readonly"]),
    action: Schema.optionalKey(
      Schema.Struct({
        id: Schema.String,
        method: Schema.String,
        label: Schema.String,
        status: Schema.Literals(["running", "done", "error"]),
        timestamp: Schema.Finite,
        thumbnail: Schema.optionalKey(Schema.String),
      }),
    ),
    approval: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          id: Schema.String,
          tabID: Browser.TabID,
          origin: Schema.String,
          actionType: Schema.String,
          detail: Schema.String,
          kind: Schema.Literals(["origin", "permission"]),
          permission: Schema.optionalKey(Schema.String),
        }),
      ),
    ),
    handoff: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          id: Schema.String,
          tabID: Browser.TabID,
          reason: Schema.Literals(["login", "captcha", "payment", "manual"]),
          message: Schema.String,
        }),
      ),
    ),
  }),
  // Find-in-page match progress for a tab.
  Schema.Struct({
    type: Schema.Literal("find"),
    tabID: Browser.TabID,
    activeMatchOrdinal: Schema.Int,
    matches: Schema.Int,
  }),
  // Download item updates reported from Electron's session.
  Schema.Struct({
    type: Schema.Literal("download"),
    tabID: Browser.TabID,
    id: Schema.String,
    filename: Schema.String,
    url: Schema.String,
    receivedBytes: Schema.Finite,
    totalBytes: Schema.Finite,
    state: Schema.Literals(["progressing", "completed", "cancelled", "interrupted"]),
    savePath: Schema.optionalKey(Schema.String),
  }),
  // JavaScript alert/confirm/prompt open/close state for inline UI resolution.
  Schema.Struct({
    type: Schema.Literal("dialog"),
    tabID: Browser.TabID,
    dialog: Schema.NullOr(
      Schema.Struct({
        type: Schema.Literals(["alert", "confirm", "prompt", "beforeunload"]),
        message: Schema.String,
        defaultValue: Schema.String,
      }),
    ),
  }),
  // Per-tab page health counters (console/network errors).
  Schema.Struct({
    type: Schema.Literal("health"),
    tabID: Browser.TabID,
    consoleErrors: Schema.Int,
    networkErrors: Schema.Int,
    lastError: Schema.optionalKey(Schema.String),
  }),
  // Flow recorder status and recorded steps.
  Schema.Struct({
    type: Schema.Literal("record"),
    tabID: Browser.TabID,
    recording: Schema.Boolean,
    step: Schema.optionalKey(RecordedStep),
  }),
])

export type PaneEvent = typeof PaneEvent.Type

export const CopilotEvent = Schema.Struct({
  id: Schema.String,
  method: Schema.String,
  label: Schema.String,
  status: Schema.Literals(["running", "done", "error"]),
  timestamp: Schema.Finite,
  thumbnail: Schema.optionalKey(Schema.String),
})

/**
 * The native browser pane in the main process. A binding is one registration of a session's pane
 * by a window; its events go to that window only.
 */
export const BrowserPane = Ipc.define({
  id: "browser.pane",
  methods: {
    register: {
      input: Schema.Struct({
        binding,
        server: text(16_384),
        session: text(256).check(Schema.isStartingWith("ses")),
        restore: Schema.optionalKey(Browser.State),
      }),
    },
    // Creates the page of a restored tab the first time the pane shows it.
    load: { input: Schema.Struct({ binding, tabID: Browser.TabID }) },
    command: { input: Schema.Struct({ binding, command: Browser.Action }) },
    // Starts or stops the page's element picker; the page reports picks and exits as inspect events.
    inspect: { input: Schema.Struct({ binding, tabID: Browser.TabID, enabled: Schema.Boolean }) },
    // Highlights a picked element briefly, or clears any highlight when ref is omitted.
    highlight: { input: Schema.Struct({ binding, tabID: Browser.TabID, ref: Schema.optionalKey(Browser.Ref) }) },
    // Zooms the page one step in or out, or back to 100%; the page reports its new zoom as a page event.
    zoom: {
      input: Schema.Struct({ binding, tabID: Browser.TabID, zoom: Schema.Literals(["in", "out", "reset"]) }),
    },
    // The site data the page's address can read in this desktop's browser: its cookie count. Zero for a page that is
    // not a web page.
    site: {
      input: Schema.Struct({ binding, tabID: Browser.TabID }),
      output: Schema.Struct({ cookies: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
    },
    // Deletes the cookies the page's address can read and its origin's stored data, then reloads the page.
    clearSite: { input: Schema.Struct({ binding, tabID: Browser.TabID }) },
    control: {
      input: Schema.Struct({
        binding,
        tabID: Browser.TabID,
        mode: Schema.Literals(["pause", "resume", "readonly", "writable"]),
      }),
    },
    resolveApproval: {
      input: Schema.Struct({
        binding,
        id: Schema.String,
        decision: Schema.Literals(["once", "always", "deny"]),
      }),
    },
    resolveHandoff: {
      input: Schema.Struct({
        binding,
        id: Schema.String,
        note: Schema.optionalKey(Schema.String),
      }),
    },
    openIncognito: {
      input: Schema.Struct({
        binding,
        url: Schema.optionalKey(Schema.String),
      }),
    },
    profiles: {
      input: Schema.Struct({
        binding,
        action: Schema.Literals(["list", "select", "create", "delete"]),
        id: Schema.optionalKey(Schema.String),
        name: Schema.optionalKey(Schema.String),
      }),
      output: Schema.Struct({
        activeProfileID: Schema.String,
        profiles: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            name: Schema.String,
            partition: Schema.String,
          }),
        ),
      }),
    },
    devtools: {
      input: Schema.Struct({
        binding,
        tabID: Browser.TabID,
        action: Schema.Literals(["toggle", "open", "close"]),
      }),
    },
    inspectData: {
      input: Schema.Struct({
        binding,
        tabID: Browser.TabID,
        kind: Schema.Literals(["console", "network", "storage"]),
      }),
      output: Schema.Struct({ data: Schema.Json }),
    },
    findInPage: {
      input: Schema.Struct({
        binding,
        tabID: Browser.TabID,
        text: Schema.String,
        forward: Schema.optionalKey(Schema.Boolean),
        findNext: Schema.optionalKey(Schema.Boolean),
        stop: Schema.optionalKey(Schema.Boolean),
      }),
    },
    openDownload: {
      input: Schema.Struct({
        binding,
        path: Schema.String,
        action: Schema.Literals(["open", "reveal"]),
      }),
    },
    networkDetail: {
      input: Schema.Struct({
        binding,
        tabID: Browser.TabID,
        requestID: Schema.String,
      }),
      output: Schema.Struct({ data: Schema.Json }),
    },
    errorSnapshot: {
      input: Schema.Struct({
        binding,
        tabID: Browser.TabID,
      }),
      output: Schema.Struct({ summary: Schema.String }),
    },
    throttle: {
      input: Schema.Struct({
        binding,
        tabID: Browser.TabID,
        preset: Schema.Literals(["online", "fast3g", "slow3g", "offline"]),
      }),
    },
    bookmarks: {
      input: Schema.Struct({
        binding,
        action: Schema.Literals(["list", "toggle", "remove"]),
        url: Schema.optionalKey(Schema.String),
        title: Schema.optionalKey(Schema.String),
        id: Schema.optionalKey(Schema.String),
      }),
      output: Schema.Struct({
        items: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            url: Schema.String,
            title: Schema.String,
            scope: Schema.String,
          }),
        ),
        ports: Schema.Array(
          Schema.Struct({
            port: Schema.Int,
            url: Schema.String,
            label: Schema.String,
          }),
        ),
      }),
    },
    record: {
      input: Schema.Struct({
        binding,
        tabID: Browser.TabID,
        action: Schema.Literals(["start", "stop", "clear"]),
      }),
    },
    close: { input: Schema.Struct({ binding }) },
  },
  events: {
    event: Schema.Struct({ binding: Schema.String, event: PaneEvent }),
  },
})
