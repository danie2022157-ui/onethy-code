import { spawn, type ChildProcess } from "node:child_process"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import net from "node:net"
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

export type ParsedSshTarget = {
  host: string
  args: string[]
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

  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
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
      activeAliases = patterns.filter((pattern) => Boolean(pattern) && !/[*?!]/.test(pattern))

      for (const alias of activeAliases) {
        if (!hosts.has(alias)) hosts.set(alias, { alias, configFile })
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

export async function readSshConfigFile(configFile?: string) {
  const defaultConfigFile = defaultSshConfigPath()
  const resolved = resolveConfigPath(configFile)

  try {
    const text = await readFile(resolved, "utf8")

    return { configFile: resolved, defaultConfigFile, hosts: parseSshConfig(text, resolved), exists: true }
  } catch (error) {
    const code = (error as { code?: string }).code

    if (code === "ENOENT") return { configFile: resolved, defaultConfigFile, hosts: [], exists: false }

    return {
      configFile: resolved,
      defaultConfigFile,
      hosts: [],
      exists: true,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export function parseSshTarget(input: string): ParsedSshTarget {
  const tokens: string[] = []
  let word = ""
  let quote = ""
  let started = false

  for (let i = 0; i < input.length; i++) {
    const c = input[i] ?? ""

    if (c === "\n" || c === "\r" || c === "\0") throw new Error("Invalid SSH target")

    if (c === "\\" && quote !== "'" && i + 1 < input.length && /[\s\\"']/.test(input[i + 1] ?? "")) {
      word += input[++i]
      started = true
      continue
    }

    if (quote) {
      if (c === quote) quote = ""
      else word += c
      continue
    }

    if (c === "'" || c === '"') {
      quote = c
      started = true
      continue
    }

    if (/\s/.test(c)) {
      if (started) tokens.push(word)
      word = ""
      started = false
      continue
    }

    word += c
    started = true
  }

  if (quote) throw new Error("Invalid SSH target")

  if (started) tokens.push(word)

  if (tokens[0] === "ssh") tokens.shift()
  const args: string[] = []

  const options = new Set([
    "hostname",
    "user",
    "port",
    "identityfile",
    "identityagent",
    "identitiesonly",
    "proxyjump",
    "proxycommand",
    "connecttimeout",
    "addressfamily",
  ])

  while (tokens[0]?.startsWith("-")) {
    const token = tokens.shift() ?? ""

    if (["-4", "-6", "-C", "-A", "-a"].includes(token)) {
      args.push(token)
      continue
    }

    const flag = token.slice(0, 2)

    if (!["-p", "-l", "-i", "-F", "-J", "-o"].includes(flag)) throw new Error(`Unsupported SSH option: ${flag}`)
    const value = token.length > 2 ? token.slice(2) : tokens.shift()

    if (!value || value.startsWith("-")) throw new Error(`Missing value for ${flag}`)

    if (flag === "-p" && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535)) {
      throw new Error("Invalid SSH port")
    }

    if (flag === "-o" && !options.has((value.split(/[=\s]/)[0] ?? "").toLowerCase())) {
      throw new Error(`Unsupported SSH -o option: ${value}`)
    }
    args.push(flag, value)
  }

  const rawTarget = tokens[0]

  if (tokens.length !== 1 || !rawTarget) throw new Error("Invalid SSH host destination")
  const normalized = normalizeDestination(rawTarget)

  if (normalized.port) args.push("-p", normalized.port)

  if (!normalized.host || !/^[a-zA-Z0-9_@.:[\]%-]+$/.test(normalized.host) || normalized.host.startsWith("-")) {
    throw new Error("Invalid SSH host")
  }

  return { host: normalized.host, args }
}

function normalizeDestination(raw: string): { host: string; port?: string } {
  if (/^ssh:\/\//i.test(raw)) {
    const parsed = URL.parse(raw)

    if (!parsed || parsed.protocol !== "ssh:" || !parsed.hostname) throw new Error("Invalid ssh:// URI")

    if (parsed.password || parsed.search || parsed.hash) throw new Error("Invalid ssh:// URI")
    const user = parsed.username ? decodeURIComponent(parsed.username) : ""
    const hostPart = user ? `${user}@${parsed.hostname}` : parsed.hostname

    return parsed.port ? { host: hostPart, port: parsed.port } : { host: hostPart }
  }

  const bracketed = /^(?:([^@/:]+)@)?(\[[0-9a-fA-F:]+\]):(\d+)$/.exec(raw)

  if (bracketed) {
    const num = Number(bracketed[3])

    if (!Number.isInteger(num) || num < 1 || num > 65535) throw new Error("Invalid SSH port")

    return { host: `${bracketed[1] ? `${bracketed[1]}@` : ""}${bracketed[2]}`, port: bracketed[3] }
  }

  const hostPort = /^(?:([^@/:]+)@)?([^@:\[\]]+):(\d+)$/.exec(raw)

  if (hostPort) {
    const num = Number(hostPort[3])

    if (!Number.isInteger(num) || num < 1 || num > 65535) throw new Error("Invalid SSH port")

    return { host: `${hostPort[1] ? `${hostPort[1]}@` : ""}${hostPort[2]}`, port: hostPort[3] }
  }

  return { host: raw }
}

function quoteShell(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function sshBin() {
  return process.platform === "win32" ? "ssh.exe" : "ssh"
}

function sshBaseArgs(target: ParsedSshTarget) {
  return [
    "-T",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ForwardX11=no",
    "-o",
    "RemoteCommand=none",
    "-o",
    "RequestTTY=no",
    "-o",
    "PermitLocalCommand=no",
    ...target.args,
  ]
}

async function execSsh(args: string[], stdin?: string | Uint8Array): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(sshBin(), args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8")
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8")
    })
    child.on("error", reject)
    child.on("close", (code) => resolve({ stdout, stderr, code: code ?? 1 }))

    if (stdin !== undefined) {
      child.stdin.write(stdin)
    }
    child.stdin.end()
  })
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()

      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate local port")))

        return
      }
      const port = address.port
      server.close(() => resolve(port))
    })
  })
}

function parseRegistration(output: string) {
  const status = output
    .split(/\r?\n/)
    .findLast((line) => line.startsWith("OPENCODE_SSH_STATUS="))
    ?.slice("OPENCODE_SSH_STATUS=".length)

  if (!status || status === "stopped") return undefined

  for (const match of output.matchAll(/OPENCODE_SSH_REGISTRATION_BEGIN\r?\n([\s\S]*?)\r?\nOPENCODE_SSH_REGISTRATION_END/g)) {
    try {
      const parsed = JSON.parse(match[1] ?? "") as { url?: string; password?: string; version?: string }

      if (parsed.url === status && typeof parsed.password === "string") {
        return { url: parsed.url, password: parsed.password, version: parsed.version ?? "" }
      }
    } catch {
      continue
    }
  }

  return undefined
}

function archiveBaseUrl() {
  return (
    process.env.OPENCODE_SSH_ARCHIVE_BASE_URL || "https://github.com/danie2022157-ui/onethy-code/releases"
  ).replace(/\/+$/, "")
}

function remoteServerVersion(rawVersion: string) {
  const match = /[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?/.exec(rawVersion)

  return match?.[0] ?? "2.2.7"
}

export async function connectSshServer(destination: string, rawVersion: string) {
  const target = parseSshTarget(destination)
  const version = remoteServerVersion(rawVersion)
  const discoverAndStatus = `set -eu
cli=$(command -v opencode || command -v onethy || true)
if [ -z "$cli" ] && [ -x "$HOME/.opencode/bin/opencode" ]; then cli="$HOME/.opencode/bin/opencode"; fi
if [ -z "$cli" ]; then
  for binary in "$HOME/.onethy-server"/*/opencode "$HOME/.opencode/desktop-ssh"/*/opencode; do
    if [ -x "$binary" ]; then cli="$binary"; break; fi
  done
fi
if [ -z "$cli" ]; then exit 0; fi
status=$("$cli" service status) || exit 0
if [ "$status" = stopped ]; then printf 'OPENCODE_SSH_CLI=%s\\n' "$cli"; exit 0; fi
printf 'OPENCODE_SSH_CLI=%s\\n' "$cli"
printf 'OPENCODE_SSH_STATUS=%s\\n' "$status"
for file in "\${XDG_STATE_HOME:-$HOME/.local/state}"/opencode/service*.json; do
  if [ ! -f "$file" ]; then continue; fi
  printf 'OPENCODE_SSH_REGISTRATION_BEGIN\\n'
  cat "$file"
  printf '\\nOPENCODE_SSH_REGISTRATION_END\\n'
done
`
  process.stderr.write(`Conectando via SSH a ${target.host}...\n`)
  const probe = await execSsh([...sshBaseArgs(target), target.host, "sh -l -s"], discoverAndStatus)

  if (probe.code !== 0) {
    throw new Error(probe.stderr.trim() || `SSH connection failed (exit code ${probe.code})`)
  }

  let registration = parseRegistration(probe.stdout)
  let remoteCli = probe.stdout
    .split(/\r?\n/)
    .findLast((line) => line.startsWith("OPENCODE_SSH_CLI="))
    ?.slice("OPENCODE_SSH_CLI=".length)

  if (!registration) {
    if (!remoteCli) {
      process.stderr.write(`Instalando servidor remoto do OnethyCode (${version}) em ~/.onethy-server...\n`)
      const targetProbe = await execSsh(
        [...sshBaseArgs(target), target.host, "sh -l -s"],
        `set -eu
os=$(uname -s | tr '[:upper:]' '[:lower:]')
arch=$(uname -m)
case "$os" in linux|darwin) ;; *) exit 2 ;; esac
case "$arch" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) exit 2 ;; esac
t="$os-$arch"
if [ "$arch" = x64 ]; then t="$t-baseline"; fi
if [ "$os" = linux ] && { [ -f /etc/alpine-release ] || (ldd --version 2>&1 | grep -qi musl); }; then t="$t-musl"; fi
printf 'TARGET=%s\\n' "$t"
`,
      )
      const remoteTarget = targetProbe.stdout
        .split(/\r?\n/)
        .findLast((line) => line.startsWith("TARGET="))
        ?.slice("TARGET=".length)

      if (targetProbe.code !== 0 || !remoteTarget) {
        throw new Error(targetProbe.stderr.trim() || "Unsupported remote host platform (requires 64-bit Linux)")
      }

      const base = archiveBaseUrl()
      const url = `${base}/download/v${version}/onethy-server-${remoteTarget}.tar.gz`
      const latestUrl = `${base}/latest/download/onethy-server-${remoteTarget}.tar.gz`
      const dest = `$HOME/.onethy-server/${version}/opencode`
      const installCmd = `set -eu
umask 077
destination="${dest}"
mkdir -p "$(dirname "$destination")"
stage=$(mktemp -d "$(dirname "$destination")/.install-XXXXXX")
trap 'rm -rf "$stage"' EXIT
if command -v curl >/dev/null 2>&1; then
  curl -fsSL --connect-timeout 15 --max-time 180 ${quoteShell(url)} -o "$stage/archive.tgz" || curl -fsSL --connect-timeout 15 --max-time 180 ${quoteShell(latestUrl)} -o "$stage/archive.tgz"
else
  wget -T 180 -O "$stage/archive.tgz" ${quoteShell(url)} || wget -T 180 -O "$stage/archive.tgz" ${quoteShell(latestUrl)}
fi
tar -xzf "$stage/archive.tgz" -C "$stage"
extracted=""
for candidate in "$stage/package/bin/opencode" "$stage/bin/opencode" "$stage/opencode"; do
  if [ -f "$candidate" ]; then extracted="$candidate"; break; fi
done
if [ -z "$extracted" ]; then exit 1; fi
chmod 755 "$extracted"
mv "$extracted" "$destination"
`
      const installed = await execSsh([...sshBaseArgs(target), target.host, "sh -l -s"], installCmd)

      if (installed.code !== 0) {
        const res = await fetch(url).then((r) => (r.status === 404 ? fetch(latestUrl) : r))

        if (!res.ok) {
          throw new Error(`Could not download OnethyCode remote server (${res.status})`)
        }
        const archive = new Uint8Array(await res.arrayBuffer())
        const uploadScript = `set -eu
umask 077
destination="${dest}"
mkdir -p "$(dirname "$destination")"
stage=$(mktemp -d "$(dirname "$destination")/.install-XXXXXX")
trap 'rm -rf "$stage"' EXIT
cat > "$stage/archive.tgz"
tar -xzf "$stage/archive.tgz" -C "$stage"
extracted=""
for candidate in "$stage/package/bin/opencode" "$stage/bin/opencode" "$stage/opencode"; do
  if [ -f "$candidate" ]; then extracted="$candidate"; break; fi
done
if [ -z "$extracted" ]; then exit 1; fi
chmod 755 "$extracted"
mv "$extracted" "$destination"
`
        const uploaded = await execSsh([...sshBaseArgs(target), target.host, `sh -c ${quoteShell(uploadScript)}`], archive)

        if (uploaded.code !== 0) {
          throw new Error(uploaded.stderr.trim() || "Failed to install remote OnethyCode server")
        }
      }
      remoteCli = dest
    }

    process.stderr.write("Iniciando serviço remoto na VPS...\n")
    const started = await execSsh(
      [...sshBaseArgs(target), target.host, "sh -l -s"],
      `set -eu
cli="${remoteCli}"
"$cli" service start
status=$("$cli" service status)
printf 'OPENCODE_SSH_STATUS=%s\\n' "$status"
for file in "\${XDG_STATE_HOME:-$HOME/.local/state}"/opencode/service*.json; do
  if [ ! -f "$file" ]; then continue; fi
  printf 'OPENCODE_SSH_REGISTRATION_BEGIN\\n'
  cat "$file"
  printf '\\nOPENCODE_SSH_REGISTRATION_END\\n'
done
`,
    )
    registration = parseRegistration(started.stdout)

    if (!registration) {
      throw new Error(started.stderr.trim() || "Remote OnethyCode service failed to start")
    }
  }

  const parsedRemote = new URL(registration.url)
  const remoteHost = parsedRemote.hostname === "[::1]" ? "[::1]" : "127.0.0.1"
  const remotePort = Number(parsedRemote.port || 80)
  const localPort = await findFreePort()

  const tunnel: ChildProcess = spawn(
    sshBin(),
    [
      "-o",
      "ControlMaster=no",
      "-o",
      "ControlPersist=no",
      ...sshBaseArgs(target),
      "-o",
      "ExitOnForwardFailure=yes",
      "-L",
      `127.0.0.1:${localPort}:${remoteHost}:${remotePort}`,
      target.host,
      "sh -c 'exec cat >/dev/null'",
    ],
    { stdio: ["pipe", "ignore", "pipe"], windowsHide: true },
  )

  let tunnelError = ""
  tunnel.stderr?.on("data", (chunk: Buffer) => {
    tunnelError += chunk.toString("utf8")
  })

  const localUrl = `http://127.0.0.1:${localPort}`
  const authHeader = `Basic ${Buffer.from(`opencode:${registration.password}`).toString("base64")}`
  const deadline = Date.now() + 25_000

  while (Date.now() < deadline) {
    if (tunnel.exitCode !== null) {
      throw new Error(tunnelError.trim() || `SSH tunnel closed (exit ${tunnel.exitCode})`)
    }

    const ok = await fetch(`${localUrl}/api/info`, {
      headers: { authorization: authHeader },
      signal: AbortSignal.timeout(2_000),
    })
      .then((res) => res.ok)
      .catch(() => false)

    if (ok) {
      return {
        url: localUrl,
        password: registration.password,
        hostLabel: destination,
        close: () => {
          try {
            tunnel.stdin?.end()
            tunnel.kill()
          } catch {
            // ignore
          }
        },
      }
    }

    await new Promise((r) => setTimeout(r, 150))
  }

  try {
    tunnel.kill()
  } catch {
    // ignore
  }
  throw new Error(tunnelError.trim() || "Timed out waiting for tunneled SSH server")
}

export async function stopSshRemoteServer(destination: string) {
  const target = parseSshTarget(destination)
  const script = `set -eu
cli=$(command -v opencode || command -v onethy || true)
if [ -z "$cli" ] && [ -x "$HOME/.opencode/bin/opencode" ]; then cli="$HOME/.opencode/bin/opencode"; fi
if [ -z "$cli" ]; then
  for binary in "$HOME/.onethy-server"/*/opencode "$HOME/.opencode/desktop-ssh"/*/opencode; do
    if [ -x "$binary" ]; then cli="$binary"; break; fi
  done
fi
if [ -n "$cli" ]; then "$cli" service stop >/dev/null 2>&1 || true; fi
`
  await execSsh([...sshBaseArgs(target), target.host, "sh -l -s"], script)
}

export async function upsertSshConfigHost(input: SshConfigHostInput) {
  const alias = input.alias.trim()
  const hostName = input.hostName.trim()

  if (!alias || /[\s*?!\r\n\0]/.test(alias)) throw new Error("Invalid SSH alias")

  if (!hostName || /[\s\r\n\0]/.test(hostName)) throw new Error("Invalid HostName")

  const resolved = resolveConfigPath(input.configFile)
  await mkdir(path.dirname(resolved), { recursive: true })
  const existingText = await readFile(resolved, "utf8").catch(() => "")
  const eol = existingText.includes("\r\n") ? "\r\n" : "\n"
  const lines = [
    `Host ${alias}`,
    `  HostName ${hostName}`,
    ...(input.user?.trim() ? [`  User ${input.user.trim()}`] : []),
    ...(input.port && input.port !== 22 ? [`  Port ${input.port}`] : []),
    ...(input.identityFile?.trim() ? [`  IdentityFile ${input.identityFile.trim()}`] : []),
    ...(input.proxyJump?.trim() ? [`  ProxyJump ${input.proxyJump.trim()}`] : []),
  ]
  const block = lines.join(eol)
  const trimmed = existingText.replace(/(\r?\n)+$/, "")
  const next = trimmed ? `${trimmed}${eol}${eol}${block}${eol}` : `${block}${eol}`
  await writeFile(resolved, next, { encoding: "utf8", mode: 0o600 })

  return resolved
}
