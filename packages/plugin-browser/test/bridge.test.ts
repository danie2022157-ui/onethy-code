import { expect, test } from "bun:test"
import { Schema } from "effect"
import { SessionID } from "@opencode/schema/session-id"
import { Effect } from "effect"
import {
  forSession,
  hasAnyAttachment,
  notifyAttached,
  register,
  waitForSession,
  waitForSessionOrFallback,
} from "../src/bridge.js"
import { Browser } from "../src/rpc.js"

test("bridge waitForSession wakes up as soon as notifyAttached fires", async () => {
  const sessionID = SessionID.make("ses_1234567890abcdef1234567890abcdef")
  let attached = false

  const unregister = register({
    hasAttachment: (id) => attached && id === sessionID,
    hasAnyAttachment: () => attached,
    firstAttachedSession: () => (attached ? sessionID : undefined),
    run: () => Effect.succeed({ value: null, files: [] }),
  })

  try {
    expect(forSession(sessionID)).toBeUndefined()
    expect(hasAnyAttachment()).toBe(false)

    const pending = waitForSession(sessionID, 1_500)
    queueMicrotask(() => {
      attached = true
      notifyAttached(sessionID)
    })

    const resolved = await pending

    expect(resolved).toBeDefined()
    expect(resolved?.hasAttachment(sessionID)).toBe(true)
    expect(hasAnyAttachment()).toBe(true)
  } finally {
    unregister()
  }
})

test("bridge waitForSessionOrFallback routes subagent sessions to an attached desktop browser", async () => {
  const rootSession = SessionID.make("ses_11111111111111111111111111111111")
  const childSession = SessionID.make("ses_22222222222222222222222222222222")
  let attached = false

  const unregister = register({
    hasAttachment: (id) => attached && id === rootSession,
    hasAnyAttachment: () => attached,
    firstAttachedSession: () => (attached ? rootSession : undefined),
    run: () => Effect.succeed({ value: null, files: [] }),
  })

  try {
    expect(hasAnyAttachment()).toBe(false)
    const pending = waitForSessionOrFallback(childSession, 1_500)
    queueMicrotask(() => {
      attached = true
      notifyAttached(rootSession)
    })

    const resolved = await pending

    expect(resolved?.sessionID).toBe(rootSession)
    expect(resolved?.executor.hasAttachment(rootSession)).toBe(true)
  } finally {
    unregister()
  }
})

test("Browser RPC attach accepts both v4 and v5 for seamless desktop/sidecar upgrades", () => {
  const id = SessionID.make("ses_1234567890abcdef1234567890abcdef")

  expect(Schema.decodeUnknownSync(Browser.Definition.methods.attach.input)({ sessionID: id, connectionID: "c1", version: 4 })).toMatchObject({
    version: 4,
  })
  expect(Schema.decodeUnknownSync(Browser.Definition.methods.attach.input)({ sessionID: id, connectionID: "c1", version: 5 })).toMatchObject({
    version: 5,
  })
})
