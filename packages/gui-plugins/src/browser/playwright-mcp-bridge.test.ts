import { expect, test } from "bun:test"
import { Schema } from "effect"
import { Browser } from "@opencode/plugin-browser/rpc"
import { buildBridgeUrls, handleMcpMessage, type BridgeExecute } from "./playwright-mcp-bridge"

const tabID = Browser.TabID.make(`tab_${crypto.randomUUID()}`)

const jsonResult = (value: unknown, files: Browser.File[] = []): Browser.Result => ({
  value: Schema.decodeUnknownSync(Schema.Json)(value),
  files,
})

const baseTab: Browser.Tab = {
  id: tabID,
  url: "http://localhost:5173/",
  title: "App",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  generation: 1,
}

test("Playwright MCP bridge answers initialize, tools/list, navigation, screenshot image, resize and handoff", async () => {
  const dispatched: Browser.Action[] = []
  let openTabs: Browser.Tab[] = []

  const execute: BridgeExecute = async (action) => {
    dispatched.push(action)
    if (action.type === "tabs.list") {
      return jsonResult({ tabs: openTabs, focusedTabID: openTabs[0]?.id ?? null })
    }
    if (action.type === "tabs.open") {
      const opened: Browser.Tab = { ...baseTab, url: action.url ?? "about:blank" }
      openTabs = [opened]
      return jsonResult(opened)
    }
    if (action.type === "screenshot") {
      return jsonResult(
        { tab: openTabs[0] ?? baseTab, files: [] },
        [
          {
            id: Browser.FileID.make(`file_${crypto.randomUUID()}`),
            name: "shot.png",
            mime: "image/png",
            data: new Uint8Array([137, 80, 78, 71]),
          },
        ],
      )
    }
    if (action.type === "viewport.set") {
      return jsonResult({ tab: baseTab, width: action.width, height: action.height })
    }
    if (action.type === "handoff.request") {
      return jsonResult({ tab: baseTab, resumed: true, note: "Logged in" })
    }
    return jsonResult({ tab: openTabs[0] ?? baseTab, content: "@e1 button 'Save'", truncated: false })
  }

  const init = JSON.parse((await handleMcpMessage(JSON.stringify({ id: 1, method: "initialize" }), execute))!)
  expect(init.result.serverInfo.name).toBe("onethy-playwright")

  const listed = JSON.parse((await handleMcpMessage(JSON.stringify({ id: 2, method: "tools/list" }), execute))!)
  expect(listed.result.tools.some((tool: { name: string }) => tool.name === "browser_navigate")).toBe(true)
  expect(listed.result.tools.some((tool: { name: string }) => tool.name === "browser_request_human_handoff")).toBe(true)

  await handleMcpMessage(
    JSON.stringify({
      id: 3,
      method: "tools/call",
      params: { name: "browser_navigate", arguments: { url: "http://localhost:5173/" } },
    }),
    execute,
  )
  expect(dispatched.some((item) => item.type === "tabs.open" && item.url === "http://localhost:5173/")).toBe(true)

  await handleMcpMessage(
    JSON.stringify({ id: 4, method: "tools/call", params: { name: "browser_snapshot", arguments: {} } }),
    execute,
  )
  expect(dispatched.at(-1)).toEqual({ type: "snapshot", tabID })

  const shot = JSON.parse(
    (await handleMcpMessage(
      JSON.stringify({ id: 5, method: "tools/call", params: { name: "browser_take_screenshot", arguments: {} } }),
      execute,
    ))!,
  )
  expect(shot.result.content.some((block: { type: string; mimeType?: string }) => block.type === "image" && block.mimeType === "image/png")).toBe(true)

  await handleMcpMessage(
    JSON.stringify({
      id: 6,
      method: "tools/call",
      params: { name: "browser_resize", arguments: { width: 390, height: 844, mobile: true } },
    }),
    execute,
  )
  expect(dispatched.at(-1)).toEqual({ type: "viewport.set", tabID, width: 390, height: 844, mobile: true })

  await handleMcpMessage(
    JSON.stringify({
      id: 7,
      method: "tools/call",
      params: {
        name: "browser_request_human_handoff",
        arguments: { reason: "login", message: "Complete SSO login" },
      },
    }),
    execute,
  )
  expect(dispatched.at(-1)).toEqual({
    type: "handoff.request",
    tabID,
    reason: "login",
    message: "Complete SSO login",
  })
})

test("buildBridgeUrls uses deepObject location[directory] and preserves ws protocol and ticket", () => {
  const httpUrls = buildBridgeUrls({
    serverUrl: "http://127.0.0.1:4096/",
    name: "onethy-playwright",
    directory: "C:\\Users\\Alice\\repo",
    ticket: "tk_123",
  })
  const parsedToken = new URL(httpUrls.tokenUrl)
  expect(parsedToken.pathname).toBe("/api/experimental/client-mcp/token")
  expect(parsedToken.searchParams.get("name")).toBe("onethy-playwright")
  expect(parsedToken.searchParams.get("location[directory]")).toBe("C:\\Users\\Alice\\repo")

  const parsedWs = new URL(httpUrls.wsUrl)
  expect(parsedWs.protocol).toBe("ws:")
  expect(parsedWs.pathname).toBe("/api/experimental/client-mcp")
  expect(parsedWs.searchParams.get("name")).toBe("onethy-playwright")
  expect(parsedWs.searchParams.get("location[directory]")).toBe("C:\\Users\\Alice\\repo")
  expect(parsedWs.searchParams.get("ticket")).toBe("tk_123")

  const httpsUrls = buildBridgeUrls({
    serverUrl: "https://example.com",
    name: "onethy-playwright",
    directory: "/work/app",
  })
  expect(new URL(httpsUrls.wsUrl).protocol).toBe("wss:")
})
