import { describe, expect, test } from "bun:test"
import { parseVimgrepOutput } from "./panels/search-panel"
import { parseDiagnosticOutput } from "./bottom/problems-tab"

describe("workbench pure parsers", () => {
  test("parseVimgrepOutput parses standard and Windows paths with line/col", () => {
    const raw = [
      "src/app.ts:12:5:const value = 42",
      "packages/app/src/shell/shell.tsx:104:9:return <ActivityBar />",
      "README.md:3:1:Onethy Code IDE",
    ].join("\n")

    const parsed = parseVimgrepOutput(raw)
    expect(parsed.length).toBe(3)
    expect(parsed[0]).toMatchObject({ file: "src/app.ts", line: 12, column: 5, text: "const value = 42" })
    expect(parsed[1]).toMatchObject({ file: "packages/app/src/shell/shell.tsx", line: 104, column: 9 })
  })

  test("parseDiagnosticOutput parses tsc and bun check diagnostics", () => {
    const raw = [
      "src/workbench/state.tsx(42,10): error TS2345: Argument of type 'string' is not assignable.",
      "src/workbench/sidebar.tsx:18:5 - warning TS6133: Unused variable.",
    ].join("\n")

    const diagnostics = parseDiagnosticOutput(raw)
    expect(diagnostics.length).toBe(2)
    expect(diagnostics[0]).toMatchObject({
      severity: "error",
      file: "src/workbench/state.tsx",
      line: 42,
      column: 10,
    })
    expect(diagnostics[1]).toMatchObject({
      severity: "warning",
      file: "src/workbench/sidebar.tsx",
      line: 18,
      column: 5,
    })
  })
})
