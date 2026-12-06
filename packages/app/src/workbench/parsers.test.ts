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

  test("parseDiagnosticOutput parses Windows paths with spaces, Oxlint/Miette, ESLint stylish, and esbuild output", () => {
    const raw = [
      "C:\\Users\\Danyel Ashford\\repo\\src\\index.ts(14,2): error TS1005: ';' expected.",
      "C:\\Users\\Danyel Ashford\\repo\\src\\vite.ts:22:8: error: Unexpected token",
      "",
      "  x eslint(no-unused-vars): Variable 'unused' is never read.",
      "   ,-[packages/app/src/demo.ts:31:7]",
      "",
      "  ! anti-slop(require-readable-spacing): Expected blank line before this statement.",
      "   ,-[packages/desktop/script/stage.ts:10:3]",
      "",
      "packages/app/src/eslint-demo.tsx",
      "  45:12  error    Missing return type  @typescript-eslint/explicit-module-boundary-types",
      "  50:3   warning  Unexpected console   no-console",
    ].join("\n")

    const diagnostics = parseDiagnosticOutput(raw)
    expect(diagnostics).toHaveLength(6)
    expect(diagnostics[0]).toMatchObject({
      severity: "error",
      source: "TS1005",
      message: "';' expected.",
      file: "C:/Users/Danyel Ashford/repo/src/index.ts",
      line: 14,
      column: 2,
    })
    expect(diagnostics[1]).toMatchObject({
      severity: "error",
      message: "Unexpected token",
      file: "C:/Users/Danyel Ashford/repo/src/vite.ts",
      line: 22,
      column: 8,
    })
    expect(diagnostics[2]).toMatchObject({
      severity: "error",
      source: "eslint(no-unused-vars)",
      message: "Variable 'unused' is never read.",
      file: "packages/app/src/demo.ts",
      line: 31,
      column: 7,
    })
    expect(diagnostics[3]).toMatchObject({
      severity: "warning",
      source: "anti-slop(require-readable-spacing)",
      file: "packages/desktop/script/stage.ts",
      line: 10,
      column: 3,
    })
    expect(diagnostics[4]).toMatchObject({
      severity: "error",
      source: "@typescript-eslint/explicit-module-boundary-types",
      message: "Missing return type",
      file: "packages/app/src/eslint-demo.tsx",
      line: 45,
      column: 12,
    })
    expect(diagnostics[5]).toMatchObject({
      severity: "warning",
      source: "no-console",
      message: "Unexpected console",
      file: "packages/app/src/eslint-demo.tsx",
      line: 50,
      column: 3,
    })
  })
})
