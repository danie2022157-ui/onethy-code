import { mkdir, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

export type SshConfigHost = {
  alias: string
  hostName?: string
  user?: string
  port?: number
  identityFile?: string
  proxyJump?: string
  configFile: string
}

export type SshConfigHostInput = {
  configFile?: string
  alias: string
  hostName: string
  user?: string
  port?: number
  identityFile?: string
  proxyJump?: string
}

export function defaultSshConfigPath() {
  return path.join(os.homedir(), ".ssh", "config")
}

function resolveConfigPath(configFile?: string) {
  const trimmed = configFile?.trim()

  if (!trimmed) return defaultSshConfigPath()

  if (trimmed === "~") return os.homedir()

  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) return path.join(os.homedir(), trimmed.slice(2))

  return path.resolve(trimmed)
}

function stripComment(line: string) {
  let quote = ""

  for (let i = 0; i < line.length; i++) {
    const c = line[i]

    if (quote) {
      if (c === quote) quote = ""
      continue
    }

    if (c === '"' || c === "'") {
      quote = c
      continue
    }

    if (c === "#") return line.slice(0, i)
  }

  return line
}

function unquoteValue(raw: string) {
  const trimmed = raw.trim()

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1)
  }

  return trimmed
}

function parseDirective(line: string): { key: string; value: string } | undefined {
  const cleaned = stripComment(line).trim()

  if (!cleaned) return undefined
  const match = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.+)$/.exec(cleaned)

  if (!match) return undefined

  return { key: (match[1] ?? "").toLowerCase(), value: match[2]?.trim() ?? "" }
}

function isConcretePattern(pattern: string) {
  return Boolean(pattern) && !/[*?!]/.test(pattern)
}

export function parseSshConfig(text: string, configFile = defaultSshConfigPath()): SshConfigHost[] {
  const hosts = new Map<string, SshConfigHost>()
  let activeAliases: string[] = []
  let inMatchBlock = false

  for (const rawLine of text.split(/\r?\n/)) {
    const directive = parseDirective(rawLine)

    if (!directive) continue

    if (directive.key === "match") {
      inMatchBlock = true
      activeAliases = []
      continue
    }

    if (directive.key === "host") {
      inMatchBlock = false
      const patterns = directive.value.split(/\s+/).map(unquoteValue).filter(Boolean)
      activeAliases = patterns.filter(isConcretePattern)

      for (const alias of activeAliases) {
        if (!hosts.has(alias)) {
          hosts.set(alias, { alias, configFile })
        }
      }

      continue
    }

    if (inMatchBlock || activeAliases.length === 0) continue

    const value = unquoteValue(directive.value)

    for (const alias of activeAliases) {
      const entry = hosts.get(alias)

      if (!entry) continue

      if (directive.key === "hostname" && !entry.hostName) entry.hostName = value
      else if (directive.key === "user" && !entry.user) entry.user = value
      else if (directive.key === "port" && entry.port === undefined) {
        const parsed = Number(value)

        if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) entry.port = parsed
      } else if (directive.key === "identityfile" && !entry.identityFile) entry.identityFile = value
      else if (directive.key === "proxyjump" && !entry.proxyJump) entry.proxyJump = value
    }
  }

  return [...hosts.values()]
}

export async function readSshConfigFile(configFile?: string): Promise<{
  configFile: string
  defaultConfigFile: string
  hosts: SshConfigHost[]
  exists: boolean
  error?: string
}> {
  const defaultConfigFile = defaultSshConfigPath()
  const resolved = resolveConfigPath(configFile)

  try {
    const text = await readFile(resolved, "utf8")

    return {
      configFile: resolved,
      defaultConfigFile,
      hosts: parseSshConfig(text, resolved),
      exists: true,
    }
  } catch (error) {
    const code = (error as { code?: string }).code

    if (code === "ENOENT") {
      return {
        configFile: resolved,
        defaultConfigFile,
        hosts: [],
        exists: false,
      }
    }

    return {
      configFile: resolved,
      defaultConfigFile,
      hosts: [],
      exists: true,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function formatBlock(input: {
  alias: string
  hostName: string
  user?: string
  port?: number
  identityFile?: string
  proxyJump?: string
}) {
  const lines = [`Host ${input.alias}`, `  HostName ${input.hostName}`]

  if (input.user?.trim()) lines.push(`  User ${input.user.trim()}`)

  if (input.port !== undefined && input.port !== 22) lines.push(`  Port ${input.port}`)

  if (input.identityFile?.trim()) {
    const id = input.identityFile.trim()
    lines.push(`  IdentityFile ${/\s/.test(id) && !id.startsWith('"') ? `"${id}"` : id}`)
  }

  if (input.proxyJump?.trim()) lines.push(`  ProxyJump ${input.proxyJump.trim()}`)

  return lines.join("\n")
}

function validateHostInput(input: SshConfigHostInput) {
  const alias = input.alias.trim()
  const hostName = input.hostName.trim()

  if (!alias || /[\s*?!\r\n\0]/.test(alias)) {
    throw new Error("Invalid SSH host alias")
  }

  if (!hostName || /[\s\r\n\0]/.test(hostName)) {
    throw new Error("Invalid HostName")
  }

  if (input.user && /[\s\r\n\0]/.test(input.user.trim())) {
    throw new Error("Invalid SSH user")
  }

  if (input.port !== undefined && (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)) {
    throw new Error("Invalid SSH port")
  }

  return {
    alias,
    hostName,
    user: input.user?.trim() || undefined,
    port: input.port,
    identityFile: input.identityFile?.trim() || undefined,
    proxyJump: input.proxyJump?.trim() || undefined,
  }
}

function findSingleAliasBlockRange(lines: string[], alias: string): { start: number; end: number } | undefined {
  let blockStart = -1

  for (let i = 0; i < lines.length; i++) {
    const directive = parseDirective(lines[i] ?? "")

    if (!directive) continue

    if (directive.key === "host" || directive.key === "match") {
      if (blockStart !== -1) return { start: blockStart, end: i }

      if (directive.key === "host") {
        const patterns = directive.value.split(/\s+/).map(unquoteValue).filter(Boolean)

        if (patterns.length === 1 && patterns[0] === alias) {
          blockStart = i
        }
      }
    }
  }

  if (blockStart !== -1) return { start: blockStart, end: lines.length }

  return undefined
}

export async function upsertSshConfigHost(input: SshConfigHostInput): Promise<{
  configFile: string
  host: SshConfigHost
}> {
  const valid = validateHostInput(input)
  const resolved = resolveConfigPath(input.configFile)
  await mkdir(path.dirname(resolved), { recursive: true })

  const existingText = await readFile(resolved, "utf8").catch((error: { code?: string }) => {
    if (error.code === "ENOENT") return ""
    throw error
  })

  const eol = existingText.includes("\r\n") ? "\r\n" : "\n"
  const block = formatBlock(valid).replaceAll("\n", eol)

  let nextText: string
  const lines = existingText ? existingText.split(/\r?\n/) : []
  const range = findSingleAliasBlockRange(lines, valid.alias)

  if (range) {
    const before = lines.slice(0, range.start)
    const after = lines.slice(range.end)
    nextText = [...before, block, ...after].join(eol).replace(/(\r?\n)+$/, "") + eol
  } else {
    const trimmed = existingText.replace(/(\r?\n)+$/, "")
    nextText = trimmed ? `${trimmed}${eol}${eol}${block}${eol}` : `${block}${eol}`
  }

  await writeFile(resolved, nextText, { encoding: "utf8", mode: 0o600 })

  return {
    configFile: resolved,
    host: {
      ...valid,
      configFile: resolved,
    },
  }
}

export async function removeSshConfigHost(configFile: string | undefined, alias: string): Promise<void> {
  const resolved = resolveConfigPath(configFile)
  const existingText = await readFile(resolved, "utf8").catch((error: { code?: string }) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })

  if (existingText === undefined) return
  const lines = existingText.split(/\r?\n/)
  const range = findSingleAliasBlockRange(lines, alias.trim())

  if (!range) return
  const eol = existingText.includes("\r\n") ? "\r\n" : "\n"
  const merged = [...lines.slice(0, range.start), ...lines.slice(range.end)].join(eol).replace(/(\r?\n){3,}/g, `${eol}${eol}`).trim()
  await writeFile(resolved, merged ? `${merged}${eol}` : "", { encoding: "utf8", mode: 0o600 })
}
