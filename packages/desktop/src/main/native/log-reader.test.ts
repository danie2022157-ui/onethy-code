import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { readDiagnosticLogs } from "./log-reader"

const tempDirs: string[] = []

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("readDiagnosticLogs", () => {
  test("picks the freshest non-empty CLI/server log across opencode.log and opencode-local.log", async () => {
    const root = await makeTempDir("onethy-log-reader-")
    const localLog = path.join(root, "opencode-local.log")
    const mainLog = path.join(root, "opencode.log")

    await writeFile(
      localLog,
      'timestamp=2026-12-06T01:00:00Z level=INFO run=1 message="old local" role=server\n',
      "utf8",
    )
    await writeFile(
      mainLog,
      'timestamp=2026-12-06T02:00:00Z level=INFO run=2 message="fresh server" role=server\n',
      "utf8",
    )

    const now = Date.now()
    await utimes(localLog, (now - 60_000) / 1000, (now - 60_000) / 1000)
    await utimes(mainLog, now / 1000, now / 1000)

    const result = await readDiagnosticLogs({ source: "server", level: "all", logDir: root, env: {} })
    expect(result.file).toBe(mainLog)
    expect(result.lines).toHaveLength(1)
    expect(result.lines[0]).toContain("fresh server")
  })

  test("falls back from empty error log to non-empty error log and full log for ERROR/WARN", async () => {
    const root = await makeTempDir("onethy-log-fallback-")
    const emptyErr = path.join(root, "opencode-errors-local.log")
    const filledErr = path.join(root, "opencode-errors.log")
    const fullLocal = path.join(root, "opencode-local.log")

    await writeFile(emptyErr, "", "utf8")
    await writeFile(
      filledErr,
      'timestamp=2026-12-06T01:00:00Z level=ERROR run=1 message="mcp boom" role=server\n',
      "utf8",
    )
    await writeFile(
      fullLocal,
      'timestamp=2026-12-06T02:00:00Z level=WARN run=2 message="warn fallback" role=cli\n',
      "utf8",
    )

    const errResult = await readDiagnosticLogs({ source: "all", level: "ERROR", logDir: root, env: {} })
    expect(errResult.file).toBe(filledErr)
    expect(errResult.lines[0]).toContain("mcp boom")

    const warnResult = await readDiagnosticLogs({ source: "all", level: "WARN", logDir: root, env: {} })
    expect(warnResult.file).toBe(fullLocal)
    expect(warnResult.lines[0]).toContain("warn fallback")
  })

  test("reads and redacts desktop main.log and renderer.log and falls back when CLI logs are absent", async () => {
    const root = await makeTempDir("onethy-desktop-logs-")
    const cliDir = path.join(root, "cli-logs")
    const desktopDir = path.join(root, "desktop-logs")
    const runDir = path.join(desktopDir, "20261206T020000")

    await mkdir(cliDir, { recursive: true })
    await mkdir(runDir, { recursive: true })
    await writeFile(
      path.join(runDir, "main.log"),
      "[2026-12-05 22:00:00] [info] app ready Authorization=Bearer secret-token-123\n",
      "utf8",
    )
    await writeFile(
      path.join(runDir, "renderer.log"),
      "[2026-12-05 22:00:01] [warn] server thrashing detected\n",
      "utf8",
    )

    const desktopOnly = await readDiagnosticLogs({
      source: "desktop",
      level: "WARN",
      logDir: cliDir,
      desktopLogsDir: desktopDir,
      env: {},
    })
    expect(desktopOnly.file).toBe(runDir)
    expect(desktopOnly.lines).toHaveLength(1)
    expect(desktopOnly.lines[0]).toContain("[renderer]")
    expect(desktopOnly.lines[0]).toContain("thrashing detected")

    const allFallback = await readDiagnosticLogs({
      source: "all",
      level: "all",
      logDir: cliDir,
      desktopLogsDir: desktopDir,
      env: {},
    })
    expect(allFallback.file).toBe(runDir)
    expect(allFallback.lines.some((line) => line.includes("[main]"))).toBe(true)
    expect(allFallback.lines.some((line) => line.includes("secret-token-123"))).toBe(false)
  })

  test("preserves multi-line desktop error records when filtering by ERROR", async () => {
    const root = await makeTempDir("onethy-desktop-multiline-")
    const desktopDir = path.join(root, "desktop-logs")
    const runDir = path.join(desktopDir, "20261206T030000")

    await mkdir(runDir, { recursive: true })
    await writeFile(
      path.join(runDir, "renderer.log"),
      [
        "[2026-12-05 23:54:36.161] [error] (renderer)   fatal renderer error {",
        "  error: 'TypeError: Failed to fetch dynamically imported module',",
        "  url: 'http://localhost:5173/index.html',",
        "  platform: 'desktop'",
        "}",
        "[2026-12-05 23:55:47.000] [info] app resumed cleanly",
      ].join("\n"),
      "utf8",
    )

    const result = await readDiagnosticLogs({
      source: "desktop",
      level: "ERROR",
      desktopLogsDir: desktopDir,
      env: {},
    })

    expect(result.lines).toHaveLength(1)
    expect(result.lines[0]).toContain("[renderer]")
    expect(result.lines[0]).toContain("fatal renderer error {")
    expect(result.lines[0]).toContain("Failed to fetch dynamically imported module")
    expect(result.lines[0]).toContain("platform: 'desktop'")
  })
})
