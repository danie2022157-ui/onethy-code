import { expect, test } from "bun:test"
import { Browser } from "@opencode/plugin-browser/rpc"
import {
  createAccessGuard,
  detectHumanHandoffReason,
  isLocalOrigin,
  isMutatingAction,
  type StoredAccess,
} from "./access-guard"

const tabID = Browser.TabID.make(`tab_${crypto.randomUUID()}`)

test("recognizes localhost and read-only vs mutating actions accurately", () => {
  expect(isLocalOrigin("http://localhost:5173/git")).toBe(true)
  expect(isLocalOrigin("http://127.0.0.1:28894/")).toBe(true)
  expect(isLocalOrigin("about:blank")).toBe(true)
  expect(isLocalOrigin("https://github.com/login")).toBe(false)

  expect(isMutatingAction({ type: "snapshot", tabID })).toBe(false)
  expect(isMutatingAction({ type: "screenshot", tabID })).toBe(false)
  expect(isMutatingAction({ type: "click", tabID, ref: Browser.Ref.make("e1") })).toBe(true)
  expect(isMutatingAction({ type: "navigate", tabID, url: "https://example.com" })).toBe(true)

  expect(detectHumanHandoffReason("https://checkout.stripe.com/c/pay/123")).toBe("payment")
  expect(detectHumanHandoffReason("https://challenges.cloudflare.com/turnstile")).toBe("captcha")
  expect(detectHumanHandoffReason("https://accounts.google.com/v3/signin")).toBe("login")
  expect(detectHumanHandoffReason("http://localhost:5173/dashboard")).toBeUndefined()
})

test("read-only locks reject mutations while allowing snapshots, and pause waits for resume", async () => {
  const guard = createAccessGuard()

  await expect(guard.guardCommand({ tabID, action: { type: "navigate", tabID, url: "http://localhost:3000" } })).resolves.toBeUndefined()

  guard.setReadOnly(tabID, true)
  expect(guard.tabMode(tabID)).toBe("readonly")
  await expect(guard.guardCommand({ tabID, action: { type: "snapshot", tabID } })).resolves.toBeUndefined()
  await expect(guard.guardCommand({ tabID, action: { type: "click", tabID, ref: Browser.Ref.make("e1") } })).rejects.toThrow("Read-Only")
  guard.setReadOnly(tabID, false)

  guard.pauseTab(tabID)
  expect(guard.tabMode(tabID)).toBe("paused")
  let resolved = false
  const blocked = guard.guardCommand({ tabID, action: { type: "snapshot", tabID } }).then(() => {
    resolved = true
  })
  await Promise.resolve()
  expect(resolved).toBe(false)

  guard.resumeTab(tabID)
  await blocked
  expect(resolved).toBe(true)
  expect(guard.tabMode(tabID)).toBe("idle")
})

test("allows external origins and site permissions by default without prompting", async () => {
  const guard = createAccessGuard()

  await expect(
    guard.guardCommand({
      tabID,
      action: { type: "navigate", tabID, url: "https://example.com/app" },
    }),
  ).resolves.toBeUndefined()
  expect(guard.pendingApproval()).toBeUndefined()
  await expect(guard.checkSitePermission(tabID, "https://example.com/app", "notifications")).resolves.toBe(true)
})

test("prompts inline approval for unapproved external origins and persists always-allow", async () => {
  const persisted: { value: StoredAccess; set: (next: StoredAccess) => void } = {
    value: { approvedOrigins: [], sitePermissions: {} },
    set(next) {
      this.value = next
    },
  }
  const guard = createAccessGuard({ store: persisted, requireOriginApproval: true })

  const deniedPromise = guard.guardCommand({
    tabID,
    action: { type: "navigate", tabID, url: "https://example.com/secret" },
  })
  const firstPrompt = guard.pendingApproval()
  expect(firstPrompt?.origin).toBe("https://example.com")
  guard.resolveApproval(firstPrompt!.id, "deny")
  await expect(deniedPromise).rejects.toThrow("declined")

  const approvedPromise = guard.guardCommand({
    tabID,
    action: { type: "navigate", tabID, url: "https://example.com/public" },
  })
  const secondPrompt = guard.pendingApproval()
  guard.resolveApproval(secondPrompt!.id, "always")
  await expect(approvedPromise).resolves.toBeUndefined()
  expect(persisted.value.approvedOrigins).toContain("https://example.com")

  await expect(
    guard.guardCommand({ tabID, action: { type: "navigate", tabID, url: "https://example.com/another" } }),
  ).resolves.toBeUndefined()
})
