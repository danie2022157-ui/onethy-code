import { describe, expect, test } from "bun:test"
import { parseAnsiSegments } from "./ansi-text"

describe("parseAnsiSegments", () => {
  test("parses SGR foreground colors, bold/dim styles, and resets", () => {
    const raw = "\x1b[32mPASS\x1b[0m \x1b[1;31mFAIL\x1b[39m plain"
    const segments = parseAnsiSegments(raw)

    expect(segments).toEqual([
      { text: "PASS", color: "var(--v2-state-fg-success, #22c55e)" },
      { text: " " },
      { text: "FAIL", color: "var(--v2-state-fg-danger, #ef4444)", bold: true },
      { text: " plain", bold: true },
    ])
  })

  test("strips non-SGR CSI and OSC sequences while keeping plain text intact", () => {
    const raw = "\x1b]0;Window Title\x07\x1b[2Khello \x1b[93mworld\x1b[0m"
    const segments = parseAnsiSegments(raw)

    expect(segments).toEqual([
      { text: "hello " },
      { text: "world", color: "#facc15" },
    ])
  })
})
