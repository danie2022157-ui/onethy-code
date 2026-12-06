export type AnsiSegment = {
  readonly text: string
  readonly color?: string
  readonly bold?: boolean
  readonly dim?: boolean
}

const ANSI_TOKEN = /\x1b(?:\[([0-9;]*)([A-Za-z])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g

const STANDARD_COLORS: Record<number, string> = {
  30: "#52525b",
  31: "var(--v2-state-fg-danger, #ef4444)",
  32: "var(--v2-state-fg-success, #22c55e)",
  33: "var(--v2-state-fg-warning, #eab308)",
  34: "var(--v2-text-text-accent, #3b82f6)",
  35: "#c084fc",
  36: "#22d3ee",
  37: "var(--v2-text-text-base, #e4e4e7)",
}

const BRIGHT_COLORS: Record<number, string> = {
  90: "var(--v2-text-text-faint, #71717a)",
  91: "#f87171",
  92: "#4ade80",
  93: "#facc15",
  94: "#60a5fa",
  95: "#e879f9",
  96: "#67e8f9",
  97: "#ffffff",
}

/** Parse basic SGR ANSI colors into styled text spans while stripping control/OSC sequences. */
export function parseAnsiSegments(input: string): readonly AnsiSegment[] {
  if (!input) return []

  const segments: AnsiSegment[] = []
  let color: string | undefined
  let bold = false
  let dim = false
  let lastIndex = 0

  const pushText = (slice: string) => {
    if (!slice) return
    const prev = segments[segments.length - 1]
    if (prev && prev.color === color && Boolean(prev.bold) === bold && Boolean(prev.dim) === dim) {
      segments[segments.length - 1] = { ...prev, text: prev.text + slice }
      return
    }
    segments.push({
      text: slice,
      ...(color ? { color } : {}),
      ...(bold ? { bold: true } : {}),
      ...(dim ? { dim: true } : {}),
    })
  }

  for (const match of input.matchAll(ANSI_TOKEN)) {
    const idx = match.index ?? 0
    if (idx > lastIndex) pushText(input.slice(lastIndex, idx))
    lastIndex = idx + match[0].length

    const command = match[2]
    if (command !== "m") continue

    const rawParams = match[1] ?? ""
    const codes = rawParams ? rawParams.split(";").map((part) => Number(part || "0")) : [0]

    for (const code of codes) {
      if (!Number.isFinite(code)) continue
      if (code === 0) {
        color = undefined
        bold = false
        dim = false
        continue
      }
      if (code === 1) {
        bold = true
        continue
      }
      if (code === 2) {
        dim = true
        continue
      }
      if (code === 22) {
        bold = false
        dim = false
        continue
      }
      if (code === 39) {
        color = undefined
        continue
      }
      if (code in STANDARD_COLORS) {
        color = STANDARD_COLORS[code]
        continue
      }
      if (code in BRIGHT_COLORS) {
        color = BRIGHT_COLORS[code]
      }
    }
  }

  if (lastIndex < input.length) pushText(input.slice(lastIndex))

  return segments
}
