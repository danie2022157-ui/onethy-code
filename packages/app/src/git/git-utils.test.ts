import { describe, expect, test } from "bun:test"
import { formatGitDate, isValidGitBranchName, isValidGitRemoteName, parseUnifiedDiff } from "./git-utils"

describe("git-utils", () => {
  test("parses unified diff hunks and assigns old/new line numbers", () => {
    const patch = [
      "diff --git a/src/demo.ts b/src/demo.ts",
      "index 1111111..2222222 100644",
      "--- a/src/demo.ts",
      "+++ b/src/demo.ts",
      "@@ -1,3 +1,4 @@",
      " const a = 1",
      "-const b = 2",
      "+const b = 3",
      "+const c = 4",
      " export { a }",
    ].join("\n")

    const lines = parseUnifiedDiff(patch)
    expect(lines.map((item) => item.kind)).toEqual([
      "meta",
      "meta",
      "meta",
      "meta",
      "hunk",
      "ctx",
      "del",
      "add",
      "add",
      "ctx",
    ])
    expect(lines[5]).toEqual({ kind: "ctx", text: "const a = 1", oldLine: 1, newLine: 1 })
    expect(lines[6]).toEqual({ kind: "del", text: "const b = 2", oldLine: 2 })
    expect(lines[7]).toEqual({ kind: "add", text: "const b = 3", newLine: 2 })
    expect(lines[8]).toEqual({ kind: "add", text: "const c = 4", newLine: 3 })
    expect(lines[9]).toEqual({ kind: "ctx", text: "export { a }", oldLine: 3, newLine: 4 })
  })

  test("validates branch and remote names safely", () => {
    expect(isValidGitBranchName("feat/git-ui")).toBe(true)
    expect(isValidGitBranchName("main")).toBe(true)
    expect(isValidGitBranchName("-bad")).toBe(false)
    expect(isValidGitBranchName("bad..name")).toBe(false)
    expect(isValidGitBranchName("has space")).toBe(false)

    expect(isValidGitRemoteName("origin")).toBe(true)
    expect(isValidGitRemoteName("upstream-2")).toBe(true)
    expect(isValidGitRemoteName("bad remote")).toBe(false)
    expect(isValidGitRemoteName("..")).toBe(false)
  })

  test("formats valid timestamps and ignores empty ones", () => {
    expect(formatGitDate(0)).toBe("")
    expect(formatGitDate(1_700_000_000_000, "en-US").length).toBeGreaterThan(4)
  })
})
