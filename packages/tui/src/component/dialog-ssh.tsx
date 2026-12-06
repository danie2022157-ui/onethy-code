import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { spawn } from "node:child_process"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { For, Show, createMemo, createSignal, onMount } from "solid-js"
import { useConfig } from "../config"
import { useClipboard } from "../context/clipboard"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogFooter, DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { DialogPrompt } from "../ui/dialog-prompt"
import { useToast } from "../ui/toast"
import { getScrollAcceleration } from "../util/scroll"
import { Spinner } from "./spinner"

type SshHost = {
  alias: string
  hostName?: string
  user?: string
  port?: number
  identityFile?: string
}

function sshConfigPath() {
  return path.join(os.homedir(), ".ssh", "config")
}

function parseHosts(text: string): SshHost[] {
  const hosts = new Map<string, SshHost>()
  let activeAliases: string[] = []
  let inMatch = false

  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = rawLine.replace(/#.*$/, "").trim()

    if (!cleaned) continue
    const match = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.+)$/.exec(cleaned)

    if (!match) continue
    const key = (match[1] ?? "").toLowerCase()
    const value = (match[2] ?? "").trim().replace(/^["']|["']$/g, "")

    if (key === "match") {
      inMatch = true
      activeAliases = []
      continue
    }

    if (key === "host") {
      inMatch = false
      activeAliases = value
        .split(/\s+/)
        .map((item) => item.replace(/^["']|["']$/g, ""))
        .filter((item) => Boolean(item) && !/[*?!]/.test(item))

      for (const alias of activeAliases) {
        if (!hosts.has(alias)) hosts.set(alias, { alias })
      }
      continue
    }

    if (inMatch || activeAliases.length === 0) continue

    for (const alias of activeAliases) {
      const entry = hosts.get(alias)

      if (!entry) continue

      if (key === "hostname" && !entry.hostName) entry.hostName = value
      else if (key === "user" && !entry.user) entry.user = value
      else if (key === "port" && entry.port === undefined) {
        const parsed = Number(value)

        if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) entry.port = parsed
      } else if (key === "identityfile" && !entry.identityFile) entry.identityFile = value
    }
  }

  return [...hosts.values()]
}

async function execSshCommand(args: string[], stdin?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const bin = process.platform === "win32" ? "ssh.exe" : "ssh"

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8")
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8")
    })
    child.on("error", reject)
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }))

    if (stdin) child.stdin.write(stdin)
    child.stdin.end()
  })
}

export function DialogSsh() {
  const dialog = useDialog()
  const toast = useToast()
  const clipboard = useClipboard()
  const theme = useTheme().surface("dialog")
  const config = useConfig().data
  const dimensions = useTerminalDimensions()

  const [hosts, setHosts] = createSignal<readonly SshHost[]>([])
  const [selectedIndex, setSelectedIndex] = createSignal(0)
  const [loading, setLoading] = createSignal(true)
  const [busy, setBusy] = createSignal<string | undefined>(undefined)
  const [statusMessage, setStatusMessage] = createSignal<string | undefined>(undefined)

  let listScroll: ScrollBoxRenderable | undefined

  dialog.setSize("large")
  dialog.setCentered(true)

  const activeSshHost = () => process.env.ONETHY_SSH_HOST
  const selectedHost = createMemo(() => hosts()[selectedIndex()])
  const bodyHeight = createMemo(() => Math.max(8, Math.min(18, Math.floor(dimensions().height * 0.5))))

  async function loadHosts() {
    setLoading(true)

    try {
      const text = await readFile(sshConfigPath(), "utf8").catch(() => "")
      const parsed = parseHosts(text)
      setHosts(parsed)

      if (selectedIndex() >= parsed.length) setSelectedIndex(Math.max(0, parsed.length - 1))
    } finally {
      setLoading(false)
    }
  }

  async function addHostFlow() {
    const reopen = () => dialog.replace(() => <DialogSsh />)

    dialog.replace(() => (
      <DialogPrompt
        title="Add SSH Host"
        subtitle="Enter: alias user@host[:port] [identityFile] (example: vps root@23.106.45.2 ~/.ssh/onethy_vps_deploy)"
        placeholder="vps root@23.106.45.2:22 ~/.ssh/id_ed25519"
        onCancel={reopen}
        onConfirm={async (raw) => {
          const parts = raw.trim().split(/\s+/).filter(Boolean)
          const alias = parts[0]
          const dest = parts[1]
          const identityFile = parts[2]

          if (!alias || !dest || /[\s*?!]/.test(alias)) {
            toast.show({ variant: "error", message: "Format: <alias> [user@]<host>[:port] [identityFile]" })

            return
          }

          const atIdx = dest.lastIndexOf("@")
          const user = atIdx > 0 ? dest.slice(0, atIdx) : undefined
          const hostPort = atIdx >= 0 ? dest.slice(atIdx + 1) : dest
          const colonIdx = hostPort.lastIndexOf(":")
          const hostName = colonIdx > 0 ? hostPort.slice(0, colonIdx) : hostPort
          const portRaw = colonIdx > 0 ? hostPort.slice(colonIdx + 1) : undefined
          const port = portRaw && /^\d+$/.test(portRaw) ? Number(portRaw) : undefined

          if (!hostName) {
            toast.show({ variant: "error", message: "Invalid HostName" })

            return
          }

          const file = sshConfigPath()
          await mkdir(path.dirname(file), { recursive: true })
          const existing = await readFile(file, "utf8").catch(() => "")
          const eol = existing.includes("\r\n") ? "\r\n" : "\n"
          const block = [
            `Host ${alias}`,
            `  HostName ${hostName}`,
            ...(user ? [`  User ${user}`] : []),
            ...(port && port !== 22 ? [`  Port ${port}`] : []),
            ...(identityFile ? [`  IdentityFile ${identityFile}`] : []),
          ].join(eol)
          const trimmed = existing.replace(/(\r?\n)+$/, "")
          const next = trimmed ? `${trimmed}${eol}${eol}${block}${eol}` : `${block}${eol}`
          await writeFile(file, next, { encoding: "utf8", mode: 0o600 })

          toast.show({ variant: "success", message: `Saved Host ${alias} to ~/.ssh/config` })
          dialog.replace(() => <DialogSsh />)
        }}
      />
    ))
  }

  async function testSelectedHost() {
    const host = selectedHost()

    if (!host || busy()) return
    setBusy(`testing ${host.alias}`)

    try {
      const result = await execSshCommand([
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=6",
        host.alias,
        "echo OK",
      ])

      if (result.code === 0) {
        const msg = `${host.alias}: SSH connection OK`
        setStatusMessage(msg)
        toast.show({ variant: "success", message: msg })
      } else {
        const err = result.stderr.trim() || `SSH exited with code ${result.code}`
        setStatusMessage(err)
        toast.show({ variant: "error", title: `${host.alias} connection failed`, message: err })
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      setStatusMessage(msg)
      toast.show({ variant: "error", title: `${host.alias} connection failed`, message: msg })
    } finally {
      setBusy(undefined)
    }
  }

  async function copyLaunchCommand() {
    const host = selectedHost()

    if (!host) return
    const cmd = `onethy --ssh ${host.alias}`
    await clipboard.write(cmd).catch(() => undefined)
    setStatusMessage(`Run: ${cmd}`)
    toast.show({ variant: "info", title: "SSH launch command copied", message: cmd })
  }

  async function stopRemoteForSelected() {
    const host = selectedHost()
    const target = host?.alias ?? activeSshHost()

    if (!target || busy()) return
    setBusy(`stopping remote server on ${target}`)

    try {
      await execSshCommand(
        ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", target, "sh -l -s"],
        `cli=$(command -v opencode || command -v onethy || true)
if [ -z "$cli" ]; then
  for binary in "$HOME/.onethy-server"/*/opencode "$HOME/.opencode/bin/opencode"; do
    if [ -x "$binary" ]; then cli="$binary"; break; fi
  done
fi
if [ -n "$cli" ]; then "$cli" service stop >/dev/null 2>&1 || true; fi
`,
      )
      toast.show({ variant: "success", message: `Stopped remote OnethyCode server on ${target}` })
    } catch (error) {
      toast.show({
        variant: "error",
        title: "Failed to stop remote server",
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setBusy(undefined)
    }
  }

  async function removeSelectedHost() {
    const host = selectedHost()

    if (!host || busy()) return
    const file = sshConfigPath()
    const existing = await readFile(file, "utf8").catch(() => "")

    if (!existing) return
    const eol = existing.includes("\r\n") ? "\r\n" : "\n"
    const lines = existing.split(/\r?\n/)
    const out: string[] = []
    let skipping = false

    for (const line of lines) {
      const cleaned = line.replace(/#.*$/, "").trim()
      const match = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.+)$/.exec(cleaned)

      if (match) {
        const key = (match[1] ?? "").toLowerCase()

        if (key === "host" || key === "match") {
          const patterns = (match[2] ?? "")
            .trim()
            .split(/\s+/)
            .map((p) => p.replace(/^["']|["']$/g, ""))
          skipping = key === "host" && patterns.length === 1 && patterns[0] === host.alias
        }
      }

      if (!skipping) out.push(line)
    }

    const next = out.join(eol).replace(/(\r?\n){3,}/g, `${eol}${eol}`).trim()
    await writeFile(file, next ? `${next}${eol}` : "", { encoding: "utf8", mode: 0o600 })
    toast.show({ variant: "info", message: `Removed ${host.alias} from ~/.ssh/config` })
    await loadHosts()
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      {
        bind: "escape",
        title: "Close",
        group: "Dialog",
        run: () => dialog.clear(),
      },
    ],
  }))

  useKeyboard((event) => {
    if (busy()) return
    const key = event.name

    if (key === "up" || key === "k") {
      const next = Math.max(0, selectedIndex() - 1)
      setSelectedIndex(next)
      listScroll?.scrollBy(-1)

      return
    }

    if (key === "down" || key === "j") {
      const next = Math.min(Math.max(0, hosts().length - 1), selectedIndex() + 1)
      setSelectedIndex(next)
      listScroll?.scrollBy(1)

      return
    }

    if (key === "a") void addHostFlow()
    else if (key === "t") void testSelectedHost()
    else if (key === "c" || key === "enter" || key === "return") void copyLaunchCommand()
    else if (key === "s") void stopRemoteForSelected()
    else if (key === "x" || key === "d") void removeSelectedHost()
    else if (key === "r") void loadHosts()
  })

  onMount(() => {
    void loadHosts()
  })

  const footerActions = createMemo(() => ({
    primary: [
      { title: "add host", key: "a", onTrigger: () => void addHostFlow() },
      { title: "test", key: "t", onTrigger: () => void testSelectedHost() },
      { title: "copy cmd", key: "c", onTrigger: () => void copyLaunchCommand() },
    ],
    secondary: [
      { title: "stop remote", key: "s", onTrigger: () => void stopRemoteForSelected() },
      { title: "remove", key: "x", onTrigger: () => void removeSelectedHost() },
      { title: "refresh", key: "r", onTrigger: () => void loadHosts() },
    ],
  }))

  return (
    <DialogLayout
      id="dialog-ssh"
      header={
        <box gap={0}>
          <DialogHeader
            gap={2}
            onClose={() => dialog.clear()}
            titleView={
              <box flexDirection="row" gap={2} flexGrow={1} minWidth={0}>
                <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
                  Open SSH Host
                </text>
                <text fg={theme.text.muted} wrapMode="none" truncate>
                  {activeSshHost() ? `Connected: SSH ${activeSshHost()}` : sshConfigPath()}
                </text>
              </box>
            }
          />
        </box>
      }
      footer={{ actions: footerActions() }}
      legacyFooter={<DialogFooter actions={footerActions()} />}
    >
      <Show when={busy()}>{(label) => <Spinner color={theme.text.muted}>{`${label()}…`}</Spinner>}</Show>

      <Show when={activeSshHost()}>
        {(host) => (
          <text fg={theme.text.feedback.success.base}>
            {`Active SSH session connected to ${host()} (press s to stop remote server)`}
          </text>
        )}
      </Show>

      <Show when={statusMessage()}>
        {(msg) => (
          <text fg={theme.text.feedback.info.base} wrapMode="word">
            {msg()}
          </text>
        )}
      </Show>

      <Show
        when={!loading()}
        fallback={<Spinner color={theme.text.muted}>Reading ~/.ssh/config…</Spinner>}
      >
        <Show
          when={hosts().length > 0}
          fallback={
            <box gap={1} paddingTop={1} paddingBottom={1}>
              <text fg={theme.text.base}>No hosts in ~/.ssh/config yet.</text>
              <text fg={theme.text.muted}>Press a to add a host, or run: onethy --ssh user@host</text>
            </box>
          }
        >
          <scrollbox
            ref={(el: ScrollBoxRenderable) => (listScroll = el)}
            maxHeight={bodyHeight()}
            scrollbarOptions={{ visible: false }}
            scrollAcceleration={getScrollAcceleration(config)}
          >
            <For each={hosts()}>
              {(host, idx) => {
                const active = () => idx() === selectedIndex()
                const targetSummary = [
                  host.user ? `${host.user}@${host.hostName ?? host.alias}` : host.hostName,
                  host.port && host.port !== 22 ? `:${host.port}` : "",
                ]
                  .filter(Boolean)
                  .join("")

                return (
                  <box
                    flexDirection="row"
                    gap={2}
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={active() ? theme.background.action.primary.focused : undefined}
                    onMouseUp={() => setSelectedIndex(idx())}
                  >
                    <text
                      fg={active() ? theme.text.action.primary.focused : theme.text.base}
                      attributes={TextAttributes.BOLD}
                      flexShrink={0}
                      wrapMode="none"
                    >
                      {host.alias}
                    </text>
                    <text
                      fg={active() ? theme.text.action.primary.focused : theme.text.muted}
                      flexGrow={1}
                      minWidth={0}
                      wrapMode="none"
                      truncate
                    >
                      {[targetSummary, host.identityFile].filter(Boolean).join(" · ") || "(alias)"}
                    </text>
                    <text fg={active() ? theme.text.action.primary.focused : theme.text.muted} flexShrink={0} wrapMode="none">
                      {`onethy --ssh ${host.alias}`}
                    </text>
                  </box>
                )
              }}
            </For>
          </scrollbox>
        </Show>
      </Show>
    </DialogLayout>
  )
}
