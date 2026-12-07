import { describe, expect, test } from "bun:test"
import type { JsonValue, SessionMessageAssistantTool } from "@opencode/client/promise"
import { currentContentDefaultOpen, currentToolImages } from "./current-tool-state"

function tool(name: string, files: JsonValue[] = []): SessionMessageAssistantTool {
  return {
    type: "tool",
    id: `tool_${name}`,
    name,
    state: {
      status: "completed",
      input: {},
      content: [{ type: "text", text: "done" }],
      metadata: { files },
    },
    time: { created: 1, completed: 2 },
  }
}

describe("current content default open", () => {
  test("uses the shell disclosure preference", () => {
    expect(currentContentDefaultOpen(tool("shell"), true, false)).toBe(true)
    expect(currentContentDefaultOpen(tool("execute"), false, true)).toBe(false)
  })

  test("uses the file-change disclosure preference", () => {
    expect(currentContentDefaultOpen(tool("edit"), false, true)).toBe(true)
    expect(currentContentDefaultOpen(tool("write"), false, false)).toBe(false)
    expect(currentContentDefaultOpen(tool("patch"), false, false)).toBe(false)
    expect(currentContentDefaultOpen(tool("patch"), false, true)).toBe(true)
  })

  test("collapses errored tools regardless of disclosure preferences", () => {
    const errored = (name: string): SessionMessageAssistantTool => ({
      type: "tool",
      id: `tool_${name}`,
      name,
      state: {
        status: "error",
        input: {},
        error: { type: "ToolError", message: "Tool execution interrupted" },
        metadata: {},
      },
      time: { created: 1, completed: 2 },
    })

    expect(currentContentDefaultOpen(errored("shell"), true, true)).toBe(false)
    expect(currentContentDefaultOpen(errored("execute"), true, true)).toBe(false)
    expect(currentContentDefaultOpen(errored("edit"), true, true)).toBe(false)
    expect(currentContentDefaultOpen(errored("patch"), false, false)).toBe(false)
  })

  test("opens deletion-only patches", () => {
    expect(
      currentContentDefaultOpen(
        tool("patch", [
          { file: "src/one.ts", patch: "", additions: 0, deletions: 1, status: "deleted" },
          { file: "src/two.ts", patch: "", additions: 0, deletions: 1, status: "deleted" },
        ]),
        false,
        true,
      ),
    ).toBe(true)
  })

  test("opens completed read image tools automatically", () => {
    const readImg: SessionMessageAssistantTool = {
      type: "tool",
      id: "tool_read_img",
      name: "read",
      state: {
        status: "completed",
        input: { path: "C:\\Users\\demo\\screen.png" },
        content: [{ type: "text", text: "ok" }],
        metadata: {},
      },
      time: { created: 1, completed: 2 },
    }
    const readTxt: SessionMessageAssistantTool = {
      type: "tool",
      id: "tool_read_txt",
      name: "read",
      state: {
        status: "completed",
        input: { path: "src/app.ts" },
        content: [{ type: "text", text: "ok" }],
        metadata: {},
      },
      time: { created: 1, completed: 2 },
    }
    expect(currentContentDefaultOpen(readImg, false, false)).toBe(true)
    expect(currentContentDefaultOpen(readTxt, false, false)).toBeUndefined()
  })

  test("extracts image attachments and screenshotPath from completed tool calls", () => {
    const withFile: SessionMessageAssistantTool = {
      type: "tool",
      id: "tool_browser_shot",
      name: "web_browser",
      state: {
        status: "completed",
        input: { action: "screenshot" },
        content: [
          { type: "text", text: "Captured screenshot." },
          { type: "file", uri: "data:image/png;base64,AAAA", mime: "image/png", name: "shot.png" },
          { type: "file", uri: "data:text/plain;base64,AA==", mime: "text/plain", name: "log.txt" },
        ],
        metadata: {},
      },
      time: { created: 1, completed: 2 },
    }
    expect(currentToolImages(withFile)).toEqual([
      { uri: "data:image/png;base64,AAAA", mime: "image/png", name: "shot.png" },
    ])

    const withMetadata: SessionMessageAssistantTool = {
      type: "tool",
      id: "tool_browser_meta",
      name: "web_browser",
      state: {
        status: "completed",
        input: { action: "screenshot" },
        content: [{ type: "text", text: "Captured." }],
        metadata: { screenshotPath: "C:\\tmp\\shot.png" },
      },
      time: { created: 1, completed: 2 },
    }
    expect(currentToolImages(withMetadata)).toEqual([{ localPath: "C:/tmp/shot.png", mime: "image/png" }])
  })

  test("filters empty data URIs while keeping valid inline base64 and media refs", () => {
    const toolResult: SessionMessageAssistantTool = {
      type: "tool",
      id: "tool_gen_img",
      name: "generate_image",
      state: {
        status: "completed",
        input: { prompt: "portrait" },
        content: [
          { type: "file", uri: "data:image/jpeg;base64,", mime: "image/jpeg", name: "empty.jpg" },
          { type: "file", uri: "data:image/jpeg;base64,/9j/4AAQ", mime: "image/jpeg", name: "generated-1.png" },
          { type: "file", uri: `media:${"a".repeat(64)}`, mime: "image/png", name: "generated-2.png" },
        ],
        metadata: {},
      },
      time: { created: 1, completed: 2 },
    }
    expect(currentToolImages(toolResult)).toEqual([
      { uri: "data:image/jpeg;base64,/9j/4AAQ", mime: "image/jpeg", name: "generated-1.png" },
      { uri: `media:${"a".repeat(64)}`, mime: "image/png", name: "generated-2.png" },
    ])
  })
})
