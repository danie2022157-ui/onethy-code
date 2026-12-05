import { Browser } from "@opencode/plugin-browser/rpc"
import type { BuiltinMainStorage } from "@opencode/plugin/gui/builtin"
import { Schema } from "effect"

export type ApprovalDecision = "once" | "always" | "deny"
export type HandoffReason = "login" | "captcha" | "payment" | "manual"
export type TabControlMode = "idle" | "agent" | "paused" | "handoff" | "readonly"

export type PendingApproval = {
  readonly id: string
  readonly tabID: Browser.TabID
  readonly origin: string
  readonly actionType: Browser.Method
  readonly detail: string
  readonly kind: "origin" | "permission"
  readonly permission?: string
}

export type PendingHandoff = {
  readonly id: string
  readonly tabID: Browser.TabID
  readonly reason: HandoffReason
  readonly message: string
}

const StoredAccess = Schema.Struct({
  approvedOrigins: Schema.Array(Schema.String),
  sitePermissions: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Boolean)),
})

export type StoredAccess = typeof StoredAccess.Type

/** True when `url` points to a local development origin, blank page, or workspace file. */
export function isLocalOrigin(rawUrl: string): boolean {
  if (!rawUrl || rawUrl === "about:blank") return true
  const parsed = parseUrl(rawUrl)
  if (!parsed) return false
  if (parsed.protocol === "file:") return true
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
  const host = parsed.hostname.toLowerCase()
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host.endsWith(".localhost")
}

/** Extract `scheme://host[:port]` origin from a URL string, or undefined for opaque URLs. */
export function originOf(rawUrl: string): string | undefined {
  const parsed = parseUrl(rawUrl)
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return undefined
  return parsed.origin
}

/** True when a browser tool operation modifies DOM state, navigates, executes JS, or alters storage/network. */
export function isMutatingAction(action: Browser.Action): boolean {
  const readOnly: Browser.Method[] = [
    "tabs.list",
    "tabs.focus",
    "frames",
    "snapshot",
    "find",
    "screenshot",
    "pdf",
    "console",
    "network.list",
    "network.get",
    "storage.get",
    "files.list",
    "files.get",
    "trace.start",
    "trace.stop",
    "trace.analyze",
    "cpu.start",
    "cpu.stop",
    "cpu.analyze",
    "heap.snapshot",
    "heap.summary",
    "heap.query",
    "heap.object",
    "heap.compare",
    "lighthouse",
  ]
  return !readOnly.includes(action.type)
}

/** Detect URLs/titles representing interactive logins, CAPTCHAs, or payment gates requiring human handoff. */
export function detectHumanHandoffReason(rawUrl: string, title?: string): HandoffReason | undefined {
  const target = `${rawUrl} ${title ?? ""}`.toLowerCase()
  if (/checkout\.stripe\.com|paypal\.com\/checkout|checkout\.mercadopago|pagseguro\.uol\.com/.test(target)) {
    return "payment"
  }
  if (/challenges\.cloudflare\.com|recaptcha|hcaptcha|arkoselabs|captcha/.test(target)) {
    return "captcha"
  }
  if (/accounts\.google\.com\/|github\.com\/login|login\.microsoftonline\.com|\/oauth\/authorize|\/2fa|\/two-factor/.test(target)) {
    return "login"
  }
  return undefined
}

type StoreAdapter = {
  readonly value: StoredAccess
  readonly set: (next: StoredAccess) => void
}

type DeferredWaiter<T> = {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (reason: Error) => void
}

function makeDeferred<T>(): DeferredWaiter<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  return { promise, resolve, reject }
}

/**
 * Coordinates per-tab control modes (read-only, pause/takeover, human handoff) and Antigravity-style
 * origin + web permission approvals.
 */
export function createAccessGuard(opts?: {
  store?: StoreAdapter
  onStateChange?: (tabID: Browser.TabID) => void
  onApprovalChanged?: (approval: PendingApproval | undefined) => void
  onHandoffChanged?: (handoff: PendingHandoff | undefined) => void
  requireOriginApproval?: boolean
}) {
  const requireOriginApproval = opts?.requireOriginApproval ?? false
  let persisted: StoredAccess = opts?.store?.value ?? { approvedOrigins: [], sitePermissions: {} }
  const sessionOrigins = new Set<string>()
  const readOnlyTabs = new Set<Browser.TabID>()
  const activeAgentTabs = new Set<Browser.TabID>()
  const pausedTabs = new Map<Browser.TabID, DeferredWaiter<void>>()
  const handoffs = new Map<Browser.TabID, { info: PendingHandoff; waiter: DeferredWaiter<{ resumed: boolean; note?: string }> }>()
  const approvals = new Map<string, { info: PendingApproval; waiter: DeferredWaiter<ApprovalDecision> }>()

  const savePersisted = (next: StoredAccess) => {
    persisted = next
    opts?.store?.set(next)
  }

  const isOriginApproved = (origin: string) => {
    return sessionOrigins.has(origin) || persisted.approvedOrigins.includes(origin)
  }

  const awaitWithAbort = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (!signal) return promise
    if (signal.aborted) return Promise.reject(new Error("Browser action cancelled."))
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new Error("Browser action cancelled while waiting for user approval or resume."))
      signal.addEventListener("abort", onAbort, { once: true })
      promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort)
          resolve(value)
        },
        (error) => {
          signal.removeEventListener("abort", onAbort)
          reject(error)
        },
      )
    })
  }

  const requestOriginOrPermissionApproval = async (
    request: Omit<PendingApproval, "id">,
    signal?: AbortSignal,
  ): Promise<ApprovalDecision> => {
    const id = crypto.randomUUID()
    const info: PendingApproval = { id, ...request }
    const waiter = makeDeferred<ApprovalDecision>()
    approvals.set(id, { info, waiter })
    opts?.onApprovalChanged?.(info)
    try {
      return await awaitWithAbort(waiter.promise, signal)
    } finally {
      approvals.delete(id)
      const next = approvals.values().next().value?.info
      opts?.onApprovalChanged?.(next)
    }
  }

  return {
    tabMode(tabID: Browser.TabID): TabControlMode {
      if (handoffs.has(tabID)) return "handoff"
      if (pausedTabs.has(tabID)) return "paused"
      if (readOnlyTabs.has(tabID)) return "readonly"
      if (activeAgentTabs.has(tabID)) return "agent"
      return "idle"
    },
    setAgentActive(tabID: Browser.TabID, active: boolean) {
      if (active) activeAgentTabs.add(tabID)
      if (!active) activeAgentTabs.delete(tabID)
      opts?.onStateChange?.(tabID)
    },
    setReadOnly(tabID: Browser.TabID, enabled: boolean) {
      if (enabled) readOnlyTabs.add(tabID)
      if (!enabled) readOnlyTabs.delete(tabID)
      opts?.onStateChange?.(tabID)
    },
    pauseTab(tabID: Browser.TabID) {
      if (!pausedTabs.has(tabID)) {
        pausedTabs.set(tabID, makeDeferred<void>())
        opts?.onStateChange?.(tabID)
      }
    },
    resumeTab(tabID: Browser.TabID) {
      const paused = pausedTabs.get(tabID)
      if (paused) {
        pausedTabs.delete(tabID)
        paused.resolve()
      }
      const handoff = handoffs.get(tabID)
      if (handoff) {
        handoffs.delete(tabID)
        opts?.onHandoffChanged?.(handoffs.values().next().value?.info)
        handoff.waiter.resolve({ resumed: true })
      }
      opts?.onStateChange?.(tabID)
    },
    async requestHandoff(
      tabID: Browser.TabID,
      reason: HandoffReason,
      message: string,
      signal?: AbortSignal,
    ): Promise<{ resumed: boolean; note?: string }> {
      const info: PendingHandoff = { id: crypto.randomUUID(), tabID, reason, message }
      const waiter = makeDeferred<{ resumed: boolean; note?: string }>()
      handoffs.set(tabID, { info, waiter })
      opts?.onHandoffChanged?.(info)
      opts?.onStateChange?.(tabID)
      try {
        return await awaitWithAbort(waiter.promise, signal)
      } finally {
        handoffs.delete(tabID)
        opts?.onHandoffChanged?.(handoffs.values().next().value?.info)
        opts?.onStateChange?.(tabID)
      }
    },
    resolveHandoff(tabID: Browser.TabID, resumed: boolean, note?: string) {
      const handoff = handoffs.get(tabID)
      if (!handoff) return
      handoffs.delete(tabID)
      opts?.onHandoffChanged?.(handoffs.values().next().value?.info)
      opts?.onStateChange?.(tabID)
      handoff.waiter.resolve({ resumed, note })
    },
    resolveHandoffById(id: string, resumed: boolean, note?: string) {
      for (const [tabID, entry] of handoffs.entries()) {
        if (entry.info.id !== id) continue
        handoffs.delete(tabID)
        opts?.onHandoffChanged?.(handoffs.values().next().value?.info)
        opts?.onStateChange?.(tabID)
        entry.waiter.resolve({ resumed, note })
        return
      }
    },
    resolveApproval(id: string, decision: ApprovalDecision) {
      const entry = approvals.get(id)
      if (!entry) return
      if (decision === "once") {
        sessionOrigins.add(entry.info.origin)
      }
      if (decision === "always") {
        sessionOrigins.add(entry.info.origin)
        if (entry.info.kind === "origin" && !persisted.approvedOrigins.includes(entry.info.origin)) {
          savePersisted({ ...persisted, approvedOrigins: [...persisted.approvedOrigins, entry.info.origin] })
        }
        if (entry.info.kind === "permission" && entry.info.permission) {
          const current = persisted.sitePermissions[entry.info.origin] ?? {}
          savePersisted({
            ...persisted,
            sitePermissions: {
              ...persisted.sitePermissions,
              [entry.info.origin]: { ...current, [entry.info.permission]: true },
            },
          })
        }
      }
      if (decision === "deny" && entry.info.kind === "permission" && entry.info.permission) {
        const current = persisted.sitePermissions[entry.info.origin] ?? {}
        savePersisted({
          ...persisted,
          sitePermissions: {
            ...persisted.sitePermissions,
            [entry.info.origin]: { ...current, [entry.info.permission]: false },
          },
        })
      }
      entry.waiter.resolve(decision)
    },
    setSitePermission(origin: string, permission: string, grant: boolean) {
      const current = persisted.sitePermissions[origin] ?? {}
      savePersisted({
        ...persisted,
        sitePermissions: {
          ...persisted.sitePermissions,
          [origin]: { ...current, [permission]: grant },
        },
      })
    },
    async checkSitePermission(tabID: Browser.TabID, rawUrl: string, permission: string): Promise<boolean> {
      const origin = originOf(rawUrl)
      if (!origin) return false
      const saved = persisted.sitePermissions[origin]?.[permission]
      if (saved !== undefined) return saved
      if (!requireOriginApproval) return true
      const decision = await requestOriginOrPermissionApproval({
        tabID,
        origin,
        actionType: "permissions.set",
        detail: `Allow site ${origin} to use permission '${permission}'?`,
        kind: "permission",
        permission,
      })
      return decision !== "deny"
    },
    async guardCommand(input: {
      tabID?: Browser.TabID
      currentUrl?: string
      action: Browser.Action
      signal?: AbortSignal
    }): Promise<void> {
      const { tabID, currentUrl, action, signal } = input
      if (tabID && readOnlyTabs.has(tabID) && isMutatingAction(action)) {
        throw new Error(`[browser.read_only] Tab ${tabID} is locked in Read-Only mode by the user.`)
      }

      if (tabID) {
        const paused = pausedTabs.get(tabID)
        if (paused) {
          await awaitWithAbort(paused.promise, signal)
        }
      }

      if (!requireOriginApproval) return

      const targetUrl =
        action.type === "navigate" || action.type === "tabs.open"
          ? action.url
          : currentUrl
      if (!targetUrl || isLocalOrigin(targetUrl)) return

      const origin = originOf(targetUrl)
      if (!origin) return

      const needsOriginCheck =
        action.type === "navigate" ||
        action.type === "tabs.open" ||
        action.type === "files.upload" ||
        action.type === "files.drop"
      if (!needsOriginCheck) return
      if (isOriginApproved(origin)) return

      const targetTab = tabID ?? Browser.TabID.make(`tab_${crypto.randomUUID()}`)
      const decision = await requestOriginOrPermissionApproval(
        {
          tabID: targetTab,
          origin,
          actionType: action.type,
          detail: `${action.type} -> ${targetUrl}`,
          kind: "origin",
        },
        signal,
      )
      if (decision === "deny") {
        throw new Error(`[browser.denied] Access to ${origin} was declined by the user.`)
      }
    },
    clearTab(tabID: Browser.TabID) {
      readOnlyTabs.delete(tabID)
      activeAgentTabs.delete(tabID)
      const paused = pausedTabs.get(tabID)
      if (paused) {
        pausedTabs.delete(tabID)
        paused.reject(new Error("Tab closed."))
      }
      const handoff = handoffs.get(tabID)
      if (handoff) {
        handoffs.delete(tabID)
        handoff.waiter.reject(new Error("Tab closed."))
      }
    },
    listApprovedOrigins: () => [...new Set([...persisted.approvedOrigins, ...sessionOrigins])],
    pendingApproval: (): PendingApproval | undefined => approvals.values().next().value?.info,
    pendingHandoff: (): PendingHandoff | undefined => handoffs.values().next().value?.info,
  }
}

export function createAccessGuardStorage(
  storage: BuiltinMainStorage,
  callbacks?: Omit<NonNullable<Parameters<typeof createAccessGuard>[0]>, "store">,
) {
  const store = storage.store("access-guard", {
    schema: StoredAccess,
    initial: { approvedOrigins: [], sitePermissions: {} },
  })
  return createAccessGuard({ ...callbacks, store })
}

function parseUrl(raw: string) {
  try {
    return new URL(raw)
  } catch {
    return undefined
  }
}
