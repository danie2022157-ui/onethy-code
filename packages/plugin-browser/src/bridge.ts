import type { Session } from "@opencode/schema/session"
import { Tool } from "@opencode/schema/tool"
import { Effect } from "effect"
import type { Browser } from "./rpc.js"

export type BridgeExecutor = {
  readonly hasAttachment: (sessionID: Session.ID) => boolean
  readonly hasAnyAttachment?: () => boolean
  readonly firstAttachedSession?: () => Session.ID | undefined
  readonly run: (
    sessionID: Session.ID,
    action: Browser.Action,
    files?: readonly Browser.File[],
  ) => Effect.Effect<Browser.Result, Tool.Error>
}

export type AttachedTarget = {
  readonly executor: BridgeExecutor
  readonly sessionID: Session.ID
}

const activeConnections = new Set<BridgeExecutor>()
const waiters = new Map<Session.ID, Set<() => void>>()
const anyWaiters = new Set<() => void>()

/** Register a live location-scoped browser connection so core tools can route to it when attached. */
export function register(executor: BridgeExecutor) {
  activeConnections.add(executor)

  return () => {
    activeConnections.delete(executor)
  }
}

/** Notify any callers waiting for a Desktop browser attachment to arrive on `sessionID`. */
export function notifyAttached(sessionID: Session.ID) {
  const listeners = waiters.get(sessionID)

  if (listeners) {
    waiters.delete(sessionID)
    for (const wake of listeners) wake()
  }

  if (anyWaiters.size > 0) {
    const callbacks = Array.from(anyWaiters)
    anyWaiters.clear()
    for (const wake of callbacks) wake()
  }
}

/** Return true if any Desktop browser connection currently holds at least one attached session. */
export function hasAnyAttachment(): boolean {
  for (const executor of activeConnections) {
    if (executor.hasAnyAttachment?.()) return true
  }

  return false
}

/** Return the Desktop browser connection currently attached to `sessionID`, if any. */
export function forSession(sessionID: Session.ID): BridgeExecutor | undefined {
  for (const executor of activeConnections) {
    if (executor.hasAttachment(sessionID)) return executor
  }

  return undefined
}

/**
 * Return the Desktop browser connection for `sessionID`, or fall back to an active Desktop
 * attachment on another session in the same process (for example, a parent session of a subagent).
 */
export function forSessionOrFallback(sessionID: Session.ID): AttachedTarget | undefined {
  const exact = forSession(sessionID)

  if (exact) return { executor: exact, sessionID }

  for (const executor of activeConnections) {
    const attachedID = executor.firstAttachedSession?.()
    if (attachedID) return { executor, sessionID: attachedID }
  }

  return undefined
}

/** Wait briefly for the Desktop browser attachment of `sessionID` before deciding whether it is absent. */
export function waitForSession(sessionID: Session.ID, timeoutMs = 4_000): Promise<BridgeExecutor | undefined> {
  const immediate = forSession(sessionID)

  if (immediate) return Promise.resolve(immediate)

  return new Promise((resolve) => {
    let settled = false
    const set = waiters.get(sessionID) ?? new Set<() => void>()

    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      set.delete(done)

      if (set.size === 0) waiters.delete(sessionID)
      resolve(forSession(sessionID))
    }

    const timer = setTimeout(done, timeoutMs)
    set.add(done)
    waiters.set(sessionID, set)

    const recheck = forSession(sessionID)

    if (recheck) done()
  })
}

/** Wait briefly for an attachment matching `sessionID`, or fall back to another attached Desktop session. */
export function waitForSessionOrFallback(
  sessionID: Session.ID,
  timeoutMs = 4_000,
): Promise<AttachedTarget | undefined> {
  const immediate = forSessionOrFallback(sessionID)

  if (immediate) return Promise.resolve(immediate)

  return new Promise((resolve) => {
    let settled = false
    const set = waiters.get(sessionID) ?? new Set<() => void>()

    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      set.delete(done)
      anyWaiters.delete(done)

      if (set.size === 0) waiters.delete(sessionID)
      resolve(forSessionOrFallback(sessionID))
    }

    const timer = setTimeout(done, timeoutMs)
    set.add(done)
    waiters.set(sessionID, set)
    anyWaiters.add(done)

    const recheck = forSessionOrFallback(sessionID)

    if (recheck) done()
  })
}
