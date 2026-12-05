import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { createKeyed } from "@opencode/plugin/gui"
import { createSignal, For, Show } from "solid-js"

type DrawerTab = "console" | "network" | "storage"
type ThrottlePreset = "online" | "fast3g" | "slow3g" | "offline"

type ConsoleEntryRow = {
  readonly id?: string
  readonly level?: string
  readonly text?: string
  readonly timestampMs?: number
}

type NetworkRequestRow = {
  readonly id?: string
  readonly method?: string
  readonly url?: string
  readonly statusCode?: number
  readonly resourceType?: string
  readonly state?: string
  readonly failure?: string
}

type HeaderRow = { readonly name?: string; readonly value?: string }

type BodyState = {
  readonly state?: string
  readonly text?: string
  readonly truncated?: boolean
  readonly reason?: string
}

type NetworkDetail = {
  readonly request?: NetworkRequestRow
  readonly requestHeaders?: readonly HeaderRow[]
  readonly responseHeaders?: readonly HeaderRow[]
  readonly requestBody?: BodyState
  readonly responseBody?: BodyState
}

type StorageItemRow = {
  readonly name?: string
  readonly value?: string
  readonly domain?: string
  readonly path?: string
}

type StorageSnapshot = {
  readonly cookies?: readonly StorageItemRow[]
  readonly localStorage?: readonly StorageItemRow[]
  readonly sessionStorage?: readonly StorageItemRow[]
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

function prettyBody(body?: BodyState): string {
  if (!body || body.state === "empty") return "(empty)"

  if (body.state !== "text") return `(${body.state ?? "unavailable"}${body.reason ? `: ${body.reason}` : ""})`

  const raw = body.text ?? ""

  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
}

function buildCurl(detail: NetworkDetail): string {
  const req = detail.request
  const parts = [`curl -X ${JSON.stringify(req?.method ?? "GET")} ${JSON.stringify(req?.url ?? "")}`]

  for (const header of (detail.requestHeaders ?? []).slice(0, 16)) {
    if (!header.name || header.value === "<redacted>") continue
    parts.push(`-H ${JSON.stringify(`${header.name}: ${header.value ?? ""}`)}`)
  }

  if (detail.requestBody?.state === "text" && detail.requestBody.text) {
    parts.push(`--data-raw ${JSON.stringify(detail.requestBody.text)}`)
  }

  return parts.join(" \\\n  ")
}

/** Collapsible Console / Network / Storage inspector drawer with advanced network inspection, throttling, mocking, and Send-to-AI. */
export function DevToolsDrawer(props: {
  tabKey: string
  fetchData: (kind: DrawerTab) => Promise<unknown> | undefined
  fetchNetworkDetail: (requestID: string) => Promise<unknown> | undefined
  onThrottle: (preset: ThrottlePreset) => void
  onCreateMock: (mock: { urlPattern: string; status: number; contentType: string; body: string }) => void
  onCopy: (text: string) => void
  onOpenExternalDevTools: () => void
  onClearSite: () => void
  onSendToAI: (summary: string) => void
  onClose: () => void
}) {
  const [activeTab, setActiveTab] = createSignal<DrawerTab>("console")
  const [levelFilter, setLevelFilter] = createSignal<"all" | "error" | "warning">("all")
  const [throttle, setThrottle] = createSignal<ThrottlePreset>("online")
  const [loading, setLoading] = createSignal(false)
  const [consoleRows, setConsoleRows] = createSignal<readonly ConsoleEntryRow[]>([])
  const [networkRows, setNetworkRows] = createSignal<readonly NetworkRequestRow[]>([])
  const [selectedRequestID, setSelectedRequestID] = createSignal<string | undefined>(undefined)
  const [networkDetail, setNetworkDetail] = createSignal<NetworkDetail | undefined>(undefined)
  const [storageData, setStorageData] = createSignal<StorageSnapshot>({})

  const refresh = async (kind = activeTab()) => {
    setLoading(true)

    try {
      const payload = await props.fetchData(kind)

      if (!isRecord(payload)) return

      if (kind === "console") {
        setConsoleRows(asArray(payload.entries).filter(isRecord))

        return
      }

      if (kind === "network") {
        setNetworkRows(asArray(payload.requests).filter(isRecord))

        return
      }

      setStorageData({
        cookies: asArray(payload.cookies).filter(isRecord),
        localStorage: asArray(payload.localStorage).filter(isRecord),
        sessionStorage: asArray(payload.sessionStorage).filter(isRecord),
      })
    } finally {
      setLoading(false)
    }
  }

  createKeyed(
    () => `${props.tabKey}:${activeTab()}`,
    () => {
      setSelectedRequestID(undefined)
      setNetworkDetail(undefined)
      void refresh(activeTab())
    },
  )

  const openRequestDetail = async (req: NetworkRequestRow) => {
    if (!req.id) return
    setSelectedRequestID(req.id)
    const raw = await props.fetchNetworkDetail(req.id)

    if (isRecord(raw)) {
      setNetworkDetail(raw as NetworkDetail)
    }
  }

  const filteredConsole = () => {
    const filter = levelFilter()
    const rows = consoleRows()

    if (filter === "all") return rows

    return rows.filter((entry) => entry.level === filter)
  }

  return (
    <section
      data-component="browser-devtools-drawer"
      class="h-[260px] shrink-0 flex flex-col border-t border-v2-border-border-muted bg-v2-background-bg-base text-12-regular"
    >
      <div class="h-9 shrink-0 flex items-center gap-1 px-2 border-b-[0.5px] border-v2-border-border-muted bg-v2-background-bg-layer-01">
        <For
          each={[
            { id: "console" as const, label: "Console" },
            { id: "network" as const, label: "Network" },
            { id: "storage" as const, label: "Storage" },
          ]}
        >
          {(item) => (
            <Button
              size="small"
              variant={activeTab() === item.id ? "contrast" : "ghost"}
              onClick={() => setActiveTab(item.id)}
            >
              {item.label}
            </Button>
          )}
        </For>
        <Show when={activeTab() === "console"}>
          <div class="ms-2 flex items-center gap-1">
            <For each={["all", "error", "warning"] as const}>
              {(lvl) => (
                <button
                  type="button"
                  onClick={() => setLevelFilter(lvl)}
                  class="px-1.5 py-0.5 rounded text-[11px] capitalize border border-v2-border-border-muted"
                  classList={{
                    "bg-v2-background-bg-layer-02 text-v2-text-text-base": levelFilter() === lvl,
                    "text-v2-text-text-muted": levelFilter() !== lvl,
                  }}
                >
                  {lvl}
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={activeTab() === "network"}>
          <div class="ms-2 flex items-center gap-1">
            <For
              each={[
                { id: "online" as const, label: "Online" },
                { id: "fast3g" as const, label: "Fast 3G" },
                { id: "slow3g" as const, label: "Slow 3G" },
                { id: "offline" as const, label: "Offline" },
              ]}
            >
              {(preset) => (
                <button
                  type="button"
                  onClick={() => {
                    setThrottle(preset.id)
                    props.onThrottle(preset.id)
                  }}
                  class="px-1.5 py-0.5 rounded text-[11px] border border-v2-border-border-muted"
                  classList={{
                    "bg-v2-background-bg-layer-02 text-v2-text-text-base": throttle() === preset.id,
                    "text-v2-text-text-muted": throttle() !== preset.id,
                  }}
                >
                  {preset.label}
                </button>
              )}
            </For>
          </div>
        </Show>
        <div class="ms-auto flex items-center gap-1">
          <Button size="small" variant="ghost" disabled={loading()} onClick={() => void refresh()}>
            {loading() ? "Refreshing..." : "Refresh"}
          </Button>
          <Button size="small" variant="neutral" onClick={props.onOpenExternalDevTools}>
            Full DevTools
          </Button>
          <IconButton
            variant="ghost-muted"
            size="small"
            aria-label="Close inspector"
            onClick={props.onClose}
            icon={<Icon name="outline-xmark" />}
          />
        </div>
      </div>

      <div class="min-h-0 flex-1 overflow-y-auto p-2 font-mono text-[11px] leading-relaxed">
        <Show when={activeTab() === "console"}>
          <Show
            when={filteredConsole().length > 0}
            fallback={<div class="p-3 text-v2-text-text-muted">No console entries captured.</div>}
          >
            <div class="flex flex-col gap-1">
              <For each={filteredConsole()}>
                {(entry) => (
                  <div class="group flex items-start justify-between gap-2 rounded px-2 py-1 hover:bg-v2-background-bg-layer-01">
                    <div class="min-w-0 flex-1 break-words">
                      <span
                        class="me-2 inline-block rounded px-1 py-0.2 uppercase text-[10px]"
                        classList={{
                          "bg-red-500/15 text-red-400": entry.level === "error",
                          "bg-amber-500/15 text-amber-400": entry.level === "warning",
                          "bg-v2-background-bg-layer-02 text-v2-text-text-muted":
                            entry.level !== "error" && entry.level !== "warning",
                        }}
                      >
                        {entry.level ?? "info"}
                      </span>
                      <span class="text-v2-text-text-base">{entry.text ?? ""}</span>
                    </div>
                    <Button
                      size="small"
                      variant="ghost"
                      class="shrink-0 opacity-80 group-hover:opacity-100"
                      onClick={() =>
                        props.onSendToAI(
                          `Console ${entry.level ?? "info"}: ${String(entry.text ?? "").slice(0, 600)}`,
                        )
                      }
                    >
                      Send to AI
                    </Button>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>

        <Show when={activeTab() === "network"}>
          <Show
            when={networkRows().length > 0}
            fallback={<div class="p-3 text-v2-text-text-muted">No network requests recorded.</div>}
          >
            <div class="flex flex-col gap-1">
              <For each={networkRows()}>
                {(req) => (
                  <div
                    class="group flex items-center justify-between gap-2 rounded px-2 py-1 hover:bg-v2-background-bg-layer-01"
                    classList={{
                      "bg-v2-background-bg-layer-01": selectedRequestID() === req.id,
                    }}
                  >
                    <button
                      type="button"
                      class="min-w-0 flex flex-1 items-center gap-2 text-left"
                      onClick={() => void openRequestDetail(req)}
                    >
                      <span class="shrink-0 rounded px-1 py-0.2 bg-v2-background-bg-layer-02 text-v2-text-text-muted">
                        {req.method ?? "GET"}
                      </span>
                      <span
                        class="shrink-0 tabular-nums"
                        classList={{
                          "text-red-400":
                            req.state === "failed" ||
                            (typeof req.statusCode === "number" && req.statusCode >= 400),
                          "text-emerald-400": typeof req.statusCode === "number" && req.statusCode < 400,
                          "text-v2-text-text-muted": req.statusCode === undefined && req.state !== "failed",
                        }}
                      >
                        {req.statusCode ?? (req.state === "failed" ? "ERR" : "...")}
                      </span>
                      <span class="min-w-0 truncate text-v2-text-text-base">{req.url ?? ""}</span>
                    </button>
                    <Button
                      size="small"
                      variant="ghost"
                      class="shrink-0 opacity-80 group-hover:opacity-100"
                      onClick={() =>
                        props.onSendToAI(
                          `Network ${req.method ?? "GET"} ${req.statusCode ?? "ERR"} ${req.url ?? ""}${req.failure ? ` (${req.failure})` : ""}`,
                        )
                      }
                    >
                      Send to AI
                    </Button>
                  </div>
                )}
              </For>
            </div>
            <Show when={networkDetail()}>
              {(detail) => (
                <div class="mt-2 rounded border border-v2-border-border-base bg-v2-background-bg-layer-01 p-2">
                  <div class="mb-2 flex flex-wrap items-center justify-between gap-1.5 border-b border-v2-border-border-muted pb-1.5">
                    <span class="truncate font-medium text-v2-text-text-base">
                      {`${detail().request?.method ?? "GET"} ${detail().request?.statusCode ?? "ERR"} — ${detail().request?.url ?? ""}`}
                    </span>
                    <div class="flex shrink-0 items-center gap-1">
                      <Button size="small" variant="ghost" onClick={() => props.onCopy(buildCurl(detail()))}>
                        Copy cURL
                      </Button>
                      <Button
                        size="small"
                        variant="neutral"
                        onClick={() => {
                          const rawUrl = detail().request?.url ?? ""
                          const pattern = URL.canParse(rawUrl) ? new URL(rawUrl).pathname : rawUrl
                          const contentType =
                            detail().responseHeaders?.find((h) => h.name?.toLowerCase() === "content-type")?.value ??
                            "application/json"
                          props.onCreateMock({
                            urlPattern: pattern || rawUrl,
                            status: detail().request?.statusCode ?? 200,
                            contentType,
                            body:
                              detail().responseBody?.state === "text" ? (detail().responseBody?.text ?? "{}") : "{}",
                          })
                        }}
                      >
                        Create Mock
                      </Button>
                      <Button
                        size="small"
                        variant="ghost"
                        onClick={() =>
                          props.onSendToAI(
                            `Network detail ${detail().request?.method ?? "GET"} ${detail().request?.statusCode ?? "ERR"} ${detail().request?.url ?? ""}:\n${prettyBody(detail().responseBody).slice(0, 1200)}`,
                          )
                        }
                      >
                        Send to AI
                      </Button>
                      <Button
                        size="small"
                        variant="ghost"
                        onClick={() => {
                          setSelectedRequestID(undefined)
                          setNetworkDetail(undefined)
                        }}
                      >
                        Close
                      </Button>
                    </div>
                  </div>
                  <Show when={(detail().requestHeaders?.length ?? 0) > 0}>
                    <div class="mb-2">
                      <div class="text-[10px] uppercase text-v2-text-text-muted">Request Headers</div>
                      <For each={(detail().requestHeaders ?? []).slice(0, 10)}>
                        {(h) => (
                          <div class="truncate text-v2-text-text-muted">{`${h.name}: ${h.value}`}</div>
                        )}
                      </For>
                    </div>
                  </Show>
                  <Show when={detail().requestBody?.state === "text"}>
                    <div class="mb-2">
                      <div class="text-[10px] uppercase text-v2-text-text-muted">Request Payload</div>
                      <pre class="max-h-24 overflow-auto whitespace-pre-wrap break-words rounded bg-v2-background-bg-base p-1.5 text-v2-text-text-base">
                        {prettyBody(detail().requestBody)}
                      </pre>
                    </div>
                  </Show>
                  <div>
                    <div class="text-[10px] uppercase text-v2-text-text-muted">Response Body</div>
                    <pre class="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-v2-background-bg-base p-1.5 text-v2-text-text-base">
                      {prettyBody(detail().responseBody)}
                    </pre>
                  </div>
                </div>
              )}
            </Show>
          </Show>
        </Show>

        <Show when={activeTab() === "storage"}>
          <div class="flex flex-col gap-3 p-1">
            <div class="flex items-center justify-between">
              <span class="text-v2-text-text-muted">
                Cookies ({storageData().cookies?.length ?? 0}) • localStorage ({storageData().localStorage?.length ?? 0})
                • sessionStorage ({storageData().sessionStorage?.length ?? 0})
              </span>
              <Button size="small" variant="neutral" onClick={props.onClearSite}>
                Clear Site Data
              </Button>
            </div>
            <Show when={(storageData().cookies?.length ?? 0) > 0}>
              <div>
                <div class="mb-1 text-[10px] uppercase text-v2-text-text-muted">Cookies</div>
                <For each={storageData().cookies ?? []}>
                  {(item) => (
                    <div class="flex gap-2 truncate py-0.5">
                      <span class="font-medium text-v2-text-text-base">{item.name}</span>
                      <span class="truncate text-v2-text-text-muted">{item.value}</span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <Show when={(storageData().localStorage?.length ?? 0) > 0}>
              <div>
                <div class="mb-1 text-[10px] uppercase text-v2-text-text-muted">localStorage</div>
                <For each={storageData().localStorage ?? []}>
                  {(item) => (
                    <div class="flex gap-2 truncate py-0.5">
                      <span class="font-medium text-v2-text-text-base">{item.name}</span>
                      <span class="truncate text-v2-text-text-muted">{item.value}</span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </section>
  )
}
