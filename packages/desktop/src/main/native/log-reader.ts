import { readdir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { Global } from "@opencode/util/global"
import { OmniCode } from "@opencode/util/omnicode"
import {
  errorLogPath,
  logPath,
  MAX_LINES,
  readBytes,
  readLogs,
  redact,
  type Level,
  type Source,
} from "@opencode/util/observability/log-view"

export type DiagnosticSource = Source | "desktop"

export interface ReadDiagnosticLogsInput {
  readonly source?: string
  readonly level?: string
  readonly search?: string
  readonly lines?: number
  readonly logDir?: string
  readonly desktopLogsDir?: string
  readonly env?: Readonly<Record<string, string | undefined>>
}

export interface ReadDiagnosticLogsResult {
  readonly file: string
  readonly lines: string[]
}

const VALID_CLI_SOURCES: ReadonlySet<string> = new Set(["all", "cli", "tui", "server"])
const VALID_LEVELS: ReadonlySet<string> = new Set(["all", "DEBUG", "INFO", "WARN", "ERROR"])

const FULL_LOG_PATTERN = /^opencode(?:-(?!errors\b)[^/\\]+)?\.log$/i
const ERROR_LOG_PATTERN = /^opencode-errors(?:-[^/\\]+)?\.log$/i
const DESKTOP_RECORD_START = /^\[\d{4}-\d{2}-\d{2}\s/
const MAX_DESKTOP_CONTINUATIONS = 12

const DESKTOP_LEVEL_TOKEN: Record<Exclude<Level, "all">, string> = {
  DEBUG: "[debug]",
  INFO: "[info]",
  WARN: "[warn]",
  ERROR: "[error]",
}

export async function readDiagnosticLogs(input: ReadDiagnosticLogsInput = {}): Promise<ReadDiagnosticLogsResult> {
  const env = input.env ?? process.env
  const nextLevel = parseLevel(input.level)
  const search = input.search?.trim() || undefined
  const limit = clampLines(input.lines)
  const nextSource = parseSource(input.source)

  if (nextSource === "desktop") {
    return readDesktopLogs(input.desktopLogsDir, { level: nextLevel, search, lines: limit })
  }

  const cliSource: Source = VALID_CLI_SOURCES.has(nextSource) ? (nextSource as Source) : "all"
  const logDir = input.logDir ?? resolveCliLogDir(env)
  const wantErrors = nextLevel === "ERROR" || nextLevel === "WARN"

  if (wantErrors) {
    const errorFiles = await listLogFiles(logDir, "errors")

    for (const file of errorFiles) {
      const lines = await safeReadCliLog(file, { source: cliSource, level: nextLevel, search, lines: limit })

      if (lines.length > 0) return { file, lines }
    }
  }

  const fullFiles = await listLogFiles(logDir, "full")

  for (const file of fullFiles) {
    const lines = await safeReadCliLog(file, { source: cliSource, level: nextLevel, search, lines: limit })

    if (lines.length > 0) return { file, lines }
  }

  if (nextSource === "all" && input.desktopLogsDir) {
    const desktopResult = await readDesktopLogs(input.desktopLogsDir, { level: nextLevel, search, lines: limit })

    if (desktopResult.lines.length > 0) return desktopResult
  }

  const channel = env.ONETHY_CHANNEL || env.OPENCODE_CHANNEL || "local"
  const fallbackFile =
    fullFiles[0] ?? (wantErrors ? errorLogPath(channel) : logPath(channel))

  return { file: fallbackFile, lines: [] }
}

function parseSource(raw?: string): DiagnosticSource {
  if (raw === "desktop") return "desktop"

  if (raw && VALID_CLI_SOURCES.has(raw)) return raw as Source

  return "all"
}

function parseLevel(raw?: string): Level {
  if (raw && VALID_LEVELS.has(raw)) return raw as Level

  return "all"
}

function clampLines(raw?: number) {
  return Math.max(1, Math.min(MAX_LINES, Math.floor(raw ?? 200)))
}

function resolveCliLogDir(env: Readonly<Record<string, string | undefined>>) {
  if (env.OMNICODE_ACTIVE === "1" || env.ONETHY_ACTIVE === "1") {
    return OmniCode.paths({ platform: process.platform, home: homedir(), env }).log
  }

  return Global.Path.log
}

async function listLogFiles(logDir: string, kind: "full" | "errors"): Promise<string[]> {
  const entries = await readdir(logDir, { withFileTypes: true }).catch(() => [])
  const pattern = kind === "errors" ? ERROR_LOG_PATTERN : FULL_LOG_PATTERN

  const candidates = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && pattern.test(entry.name))
      .map(async (entry) => {
        const full = path.join(logDir, entry.name)
        const info = await stat(full).catch(() => undefined)

        if (!info || info.size === 0) return undefined

        return { file: full, mtimeMs: info.mtimeMs }
      }),
  )

  return candidates
    .filter((item): item is { file: string; mtimeMs: number } => item !== undefined)
    .toSorted((a, b) => b.mtimeMs - a.mtimeMs)
    .map((item) => item.file)
}

async function safeReadCliLog(
  file: string,
  filter: { source: Source; level: Level; search?: string; lines: number },
): Promise<string[]> {
  return readLogs(file, filter).catch(() => [])
}

async function readDesktopLogs(
  desktopLogsDir: string | undefined,
  filter: { level: Level; search?: string; lines: number },
): Promise<ReadDiagnosticLogsResult> {
  if (!desktopLogsDir) return { file: "", lines: [] }

  const entries = await readdir(desktopLogsDir, { withFileTypes: true }).catch(() => [])
  const runDirs = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const full = path.join(desktopLogsDir, entry.name)
        const info = await stat(full).catch(() => undefined)

        return { name: entry.name, dir: full, mtimeMs: info?.mtimeMs ?? 0 }
      }),
  )

  const latest = runDirs.toSorted((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))[0]

  if (!latest) return { file: desktopLogsDir, lines: [] }

  const chunks = await Promise.all(
    ["main.log", "renderer.log"].map(async (filename) => {
      const target = path.join(latest.dir, filename)
      const chunk = await readBytes(target, 0, true).catch(() => undefined)

      if (!chunk || !chunk.text) return []

      const tag = filename === "renderer.log" ? "[renderer]" : "[main]"
      const rawLines = chunk.text.split(/\r?\n/)

      if (chunk.truncated) rawLines.shift()

      return groupDesktopRecords(rawLines, tag)
    }),
  )

  const filtered = chunks
    .flat()
    .filter((line) => matchesDesktopFilter(line, filter.level, filter.search))
    .slice(-filter.lines)

  return { file: latest.dir, lines: filtered }
}

function groupDesktopRecords(rawLines: readonly string[], tag: string): string[] {
  const records: string[] = []
  let current: string[] | undefined

  const flush = () => {
    if (!current || current.length === 0) return

    const joined = current.join("\n")
    const prefixed = joined.startsWith(tag) ? joined : `${tag} ${joined}`
    records.push(redact(prefixed))
    current = undefined
  }

  for (const raw of rawLines) {
    const line = raw.trimEnd()

    if (!line) continue

    if (DESKTOP_RECORD_START.test(line)) {
      flush()
      current = [line]
      continue
    }

    if (!current) {
      current = [line]
      continue
    }

    if (current.length <= MAX_DESKTOP_CONTINUATIONS) {
      current.push(line)
    }
  }

  flush()

  return records
}

function matchesDesktopFilter(line: string, level: Level, search?: string) {
  const lower = line.toLowerCase()

  if (level !== "all") {
    const token = DESKTOP_LEVEL_TOKEN[level]

    if (!lower.includes(token) && !line.includes(`level=${level}`)) return false
  }

  if (search && !lower.includes(search.toLowerCase())) return false

  return true
}
