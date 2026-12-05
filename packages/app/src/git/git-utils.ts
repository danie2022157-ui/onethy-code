export type DiffLineKind = "meta" | "hunk" | "add" | "del" | "ctx"

export interface ParsedDiffLine {
  readonly kind: DiffLineKind
  readonly text: string
  readonly oldLine?: number
  readonly newLine?: number
}

/** Parse a unified diff patch string into typed display lines with line numbers. */
export function parseUnifiedDiff(patch: string): ParsedDiffLine[] {
  if (!patch) return []

  const rawLines = patch.replaceAll("\r\n", "\n").split("\n")
  if (rawLines.at(-1) === "") rawLines.pop()

  const result: ParsedDiffLine[] = []
  let oldLine = 0
  let newLine = 0
  let inHunk = false

  for (const line of rawLines) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("new file mode") ||
      line.startsWith("deleted file mode") ||
      line.startsWith("rename from ") ||
      line.startsWith("rename to ") ||
      line.startsWith("similarity index") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("===================================================================")
    ) {
      inHunk = false
      result.push({ kind: "meta", text: line })
      continue
    }

    if (line.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
      if (match) {
        oldLine = Number.parseInt(match[1] ?? "1", 10)
        newLine = Number.parseInt(match[2] ?? "1", 10)
        inHunk = true
      }
      result.push({ kind: "hunk", text: line })
      continue
    }

    if (inHunk && line.startsWith("+")) {
      result.push({ kind: "add", text: line.slice(1), newLine })
      newLine += 1
      continue
    }

    if (inHunk && line.startsWith("-")) {
      result.push({ kind: "del", text: line.slice(1), oldLine })
      oldLine += 1
      continue
    }

    if (inHunk && line.startsWith("\\")) {
      result.push({ kind: "meta", text: line })
      continue
    }

    if (inHunk) {
      result.push({ kind: "ctx", text: line.startsWith(" ") ? line.slice(1) : line, oldLine, newLine })
      oldLine += 1
      newLine += 1
      continue
    }

    result.push({ kind: "meta", text: line })
  }

  return result
}

export function isValidGitBranchName(name: string): boolean {
  if (!name || /^\s*$|^[-.]|\.\.|[\u0000-\u001f\u007f~^:?*[\]\\]|\s|\/\/|\.$|\.lock$|@\{|\/$/.test(name)) {
    return false
  }
  return true
}

export function isValidGitRemoteName(name: string): boolean {
  if (!name || name === "." || name === "..") return false
  return /^[A-Za-z0-9._-]+$/.test(name)
}

export function formatGitDate(timestampMs: number | string, intlLocale = "en-US"): string {
  const ms = typeof timestampMs === "number" ? timestampMs : Number(timestampMs)
  if (!Number.isFinite(ms) || ms <= 0) return ""
  return new Intl.DateTimeFormat(intlLocale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(ms))
}
