export * as TerminalTool from "./terminal.js"

import { ToolFailure } from "@opencode/ai/effect"
import type { Context as PluginContext } from "@opencode/plugin/effect/plugin"
import { ID as ShellID } from "@opencode/schema/shell"
import type { Tool } from "@opencode/schema/tool"
import { Global } from "@opencode/util/global"
import { Effect, Option, Schema } from "effect"
import { FileAccess } from "../../file-access.js"
import { Location } from "../../location.js"
import { Permission } from "../../permission.js"
import { PersistentPty } from "../../persistent-pty.js"
import { Pty } from "../../pty.js"
import { NonNegativeInt } from "../../schema.js"
import { Shell } from "../../shell.js"
import { ShellSelect } from "../../shell/select.js"

export const name = "terminal"

const DEFAULT_READ_LINES = 100
const MAX_READ_LINES = 500
const ANSI_ESCAPE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

export const Input = Schema.Struct({
  action: Schema.Literals(["list", "read", "create", "write", "close"]).annotate({
    description:
      "Action to perform: 'list' (interactive terminals, agent shells and detected shell profiles), 'read' (recent output lines), 'create' (open interactive PTY with profile or custom command), 'write' (send input to an interactive PTY), or 'close' (terminate a PTY or shell).",
  }),
  id: Schema.optionalKey(Schema.String).annotate({
    description: "Target terminal or shell ID (pty_* or sh_*) for 'read', 'write', or 'close'.",
  }),
  profile: Schema.optionalKey(Schema.String).annotate({
    description:
      "Detected shell profile id for 'create' (e.g. 'cmd', 'git-bash', 'powershell', 'pwsh', 'wsl', 'bash', 'zsh').",
  }),
  command: Schema.optionalKey(Schema.String).annotate({
    description: "Custom executable or shell command for 'create' when not selecting a named profile.",
  }),
  args: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: "Optional arguments for custom 'create' commands.",
  }),
  cwd: Schema.optionalKey(Schema.String).annotate({
    description: "Working directory for 'create'. Defaults to the current location directory.",
  }),
  title: Schema.optionalKey(Schema.String).annotate({
    description: "Optional display title for the created terminal.",
  }),
  input: Schema.optionalKey(Schema.String).annotate({
    description: "Text or command to write for action='write'.",
  }),
  submit: Schema.optionalKey(Schema.Boolean).annotate({
    description: "When writing, automatically press Enter (append carriage return). Defaults to true.",
  }),
  lines: Schema.optionalKey(NonNegativeInt).annotate({
    description: "Maximum lines to return for action='read' (1..500, defaults to 100).",
  }),
})

const ProfileOutput = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  command: Schema.String,
  args: Schema.Array(Schema.String),
  isDefault: Schema.Boolean,
})

const LocationPtyOutput = Schema.Struct({
  directory: Schema.String,
  info: Pty.Info,
})

const ShellSummaryOutput = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  shell: Schema.String,
  exit: Schema.optionalKey(Schema.Number),
})

const LocationShellOutput = Schema.Struct({
  directory: Schema.String,
  info: ShellSummaryOutput,
})

const PersistentPtyOutput = Schema.Struct({
  id: Pty.ID,
  title: Schema.String,
  command: Schema.String,
  args: Schema.Array(Schema.String),
  cwd: Schema.String,
  status: Schema.Literals(["running", "exited"]),
  pid: Schema.Number,
  exitCode: Schema.optionalKey(Schema.Number),
  sessionID: Schema.String,
})

const Output = Schema.Struct({
  action: Schema.String,
  ptys: Schema.optionalKey(Schema.Array(LocationPtyOutput)),
  persistentPtys: Schema.optionalKey(Schema.Array(PersistentPtyOutput)),
  shells: Schema.optionalKey(Schema.Array(LocationShellOutput)),
  profiles: Schema.optionalKey(Schema.Array(ProfileOutput)),
  pty: Schema.optionalKey(Pty.Info),
  id: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  exitCode: Schema.optionalKey(Schema.Number),
  output: Schema.optionalKey(Schema.String),
  written: Schema.optionalKey(Schema.Boolean),
  closed: Schema.optionalKey(Schema.Boolean),
})

type OutputType = typeof Output.Type

type InventoryData = {
  ptys: Array<{ directory: string; info: Pty.Info }>
  persistentPtys: Array<typeof PersistentPtyOutput.Type>
  shells: Array<{ directory: string; info: typeof ShellSummaryOutput.Type }>
  profiles: readonly ShellSelect.Profile[]
}

function stripAnsi(raw: string) {
  return raw.replace(ANSI_ESCAPE, "")
}

function clampLines(lines: number | undefined) {
  return Math.max(1, Math.min(MAX_READ_LINES, Math.floor(lines ?? DEFAULT_READ_LINES)))
}

function tailLines(raw: string, lines: number) {
  const normalized = stripAnsi(raw).replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  return normalized.split("\n").slice(-lines).join("\n")
}

export const Plugin = {
  id: "opencode.tool.terminal",
  effect: Effect.fn("TerminalTool.Plugin")(function* (ctx: PluginContext) {
    const location = yield* Location.Service
    const global = yield* Global.Service
    const currentPty = yield* Pty.Service
    const currentShell = yield* Shell.Service
    const shellSelect = yield* ShellSelect.Service
    const access = yield* FileAccess.Service
    const permission = yield* Permission.Service
    const persistentOption = yield* Effect.serviceOption(PersistentPty.Service)

    const availableProfiles = () =>
      shellSelect.profiles
        ? shellSelect.profiles()
        : Effect.promise(() => ShellSelect.profiles(undefined, global.bin))

    const listPersistent = () => {
      if (Option.isNone(persistentOption)) return Effect.succeed([] as PersistentPty.Info[])
      return persistentOption.value
        .list()
        .pipe(Effect.catchTag("PersistentPty.UnavailableError", () => Effect.succeed([] as PersistentPty.Info[])))
    }

    const collectInventory = Effect.fn("TerminalTool.list")(function* (): Effect.fn.Return<InventoryData> {
      const [ptyList, shellList, persistentList, profiles] = yield* Effect.all([
        currentPty.list().pipe(Effect.orElseSucceed(() => [] as Pty.Info[])),
        currentShell.listAll().pipe(Effect.orElseSucceed(() => [])),
        listPersistent(),
        availableProfiles(),
      ])

      return {
        ptys: ptyList.map((info) => ({ directory: location.directory, info })),
        persistentPtys: persistentList.map((item) => ({
          id: item.id,
          title: item.title,
          command: item.command,
          args: [...item.args],
          cwd: item.cwd,
          status: item.status,
          pid: item.pid,
          ...(item.exitCode !== undefined ? { exitCode: item.exitCode } : {}),
          sessionID: item.sessionID,
        })),
        shells: shellList.map((info) => ({
          directory: location.directory,
          info: {
            id: info.id,
            status: info.status,
            command: info.command,
            cwd: info.cwd,
            shell: info.shell,
            ...(info.exit !== undefined ? { exit: info.exit } : {}),
          },
        })),
        profiles,
      }
    })

    const formatInventorySummary = (inv: InventoryData) => {
      const lines: string[] = []
      lines.push(`Interactive PTYs (${inv.ptys.length}):`)
      for (const entry of inv.ptys) {
        lines.push(`- ${entry.info.id} [${entry.info.status}] "${entry.info.title}" (${entry.info.command}) cwd=${entry.directory}`)
      }
      if (inv.persistentPtys.length > 0) {
        lines.push(`Persistent PTYs (${inv.persistentPtys.length}):`)
        for (const p of inv.persistentPtys) {
          lines.push(`- ${p.id} [${p.status}] "${p.title}" session=${p.sessionID} cwd=${p.cwd}`)
        }
      }
      lines.push(`Agent Shells (${inv.shells.length}):`)
      for (const entry of inv.shells) {
        const exitText = entry.info.exit !== undefined ? ` exit=${entry.info.exit}` : ""
        lines.push(`- ${entry.info.id} [${entry.info.status}${exitText}] "${entry.info.command}" cwd=${entry.directory}`)
      }
      lines.push(`Detected Shell Profiles (${inv.profiles.length}):`)
      for (const prof of inv.profiles) {
        lines.push(`- ${prof.id}${prof.isDefault ? " (default)" : ""}: ${prof.label} -> ${prof.command}`)
      }
      return lines.join("\n")
    }

    const readTerminal = Effect.fn("TerminalTool.read")(function* (rawId: string, lines?: number) {
      const limit = clampLines(lines)

      if (Schema.is(Pty.ID)(rawId)) {
        const found = yield* currentPty.read(rawId, limit).pipe(
          Effect.map((res) => ({
            output: stripAnsi(res.output),
            status: res.status,
            ...(res.exitCode !== undefined ? { exitCode: res.exitCode } : {}),
          })),
          Effect.catchTag("Pty.NotFoundError", () => Effect.succeed(undefined)),
        )
        if (found) return found

        if (Option.isSome(persistentOption)) {
          const snap = yield* persistentOption.value.snapshot(rawId).pipe(
            Effect.map((res) => ({
              output: tailLines(res.text, limit),
              status: res.info.status,
              ...(res.info.exitCode !== undefined ? { exitCode: res.info.exitCode } : {}),
            })),
            Effect.catchTags({
              "PersistentPty.NotFoundError": () => Effect.succeed(undefined),
              "PersistentPty.UnavailableError": () => Effect.succeed(undefined),
            }),
          )
          if (snap) return snap
        }

        return yield* Effect.fail(new Error(`Terminal not found: ${rawId}`))
      }

      if (Schema.is(ShellID)(rawId)) {
        const found = yield* Effect.all([currentShell.get(rawId), currentShell.output(rawId, { limit: 256_000 })]).pipe(
          Effect.map(([info, out]) => ({
            output: tailLines(out.output, limit),
            status: info.status,
            ...(info.exit !== undefined ? { exit: info.exit } : {}),
          })),
          Effect.catchTag("Shell.NotFoundError", () => Effect.succeed(undefined)),
        )
        if (found) {
          return {
            output: found.output,
            status: found.status,
            ...(found.exit !== undefined ? { exitCode: found.exit } : {}),
          }
        }

        return yield* Effect.fail(new Error(`Shell process not found: ${rawId}`))
      }

      return yield* Effect.fail(new Error(`Invalid terminal or shell ID: ${rawId}`))
    })

    const assertPermission = (context: Tool.Context, resource: string, savePattern: string) =>
      permission.assert({
        action: name,
        resources: [resource],
        save: [savePattern],
        sessionID: context.sessionID,
        agent: context.agent,
        source: {
          type: "tool",
          messageID: context.messageID,
          id: context.id,
        },
      })

    const createTerminal = Effect.fn("TerminalTool.create")(function* (
      input: typeof Input.Type,
      context: Tool.Context,
    ) {
      const target = yield* access.resolve({ path: input.cwd ?? location.directory, kind: "directory" })
      yield* access.authorizeExternal([target], context)

      const profiles = yield* availableProfiles()
      const requestedProfile = input.profile?.trim().toLowerCase()
      const matched = requestedProfile
        ? profiles.find((item) => item.id.toLowerCase() === requestedProfile || item.label.toLowerCase() === requestedProfile)
        : undefined

      if (requestedProfile && !matched) {
        const known = profiles.map((item) => item.id).join(", ")
        return yield* Effect.fail(new Error(`Unknown shell profile '${input.profile}'. Available: ${known}`))
      }

      const command = matched ? matched.command : input.command?.trim() || undefined
      const args = matched ? [...matched.args] : input.args ? [...input.args] : undefined
      const label = matched?.label ?? input.title ?? (command ? command : "Terminal")

      yield* assertPermission(context, `create:${command ?? "default"}`, "create:*")

      return yield* currentPty.create({
        ...(command ? { command } : {}),
        ...(args ? { args } : {}),
        cwd: target.absolute,
        title: input.title?.trim() || label,
      })
    })

    const writeTerminal = Effect.fn("TerminalTool.write")(function* (
      rawId: string,
      data: string,
      submit: boolean,
      context: Tool.Context,
    ) {
      if (!Schema.is(Pty.ID)(rawId)) {
        return yield* Effect.fail(new Error(`Cannot write interactive input to '${rawId}'; expected a pty_* terminal ID.`))
      }

      yield* assertPermission(context, `write:${rawId}`, "write:*")
      const payload = submit && !/[\r\n]$/.test(data) ? `${data}\r` : data

      const ok = yield* currentPty.write(rawId, payload).pipe(
        Effect.as(true),
        Effect.catchTag("Pty.NotFoundError", () => Effect.succeed(false)),
      )
      if (ok) return true

      if (Option.isSome(persistentOption)) {
        const persistentOk = yield* persistentOption.value.write(rawId, payload).pipe(
          Effect.as(true),
          Effect.catchTags({
            "PersistentPty.NotFoundError": () => Effect.succeed(false),
            "PersistentPty.UnavailableError": () => Effect.succeed(false),
          }),
        )
        if (persistentOk) return true
      }

      return yield* Effect.fail(new Error(`Terminal not found: ${rawId}`))
    })

    const closeTerminal = Effect.fn("TerminalTool.close")(function* (rawId: string, context: Tool.Context) {
      yield* assertPermission(context, `close:${rawId}`, "close:*")

      if (Schema.is(Pty.ID)(rawId)) {
        const ok = yield* currentPty.remove(rawId).pipe(
          Effect.as(true),
          Effect.catchTag("Pty.NotFoundError", () => Effect.succeed(false)),
        )
        if (ok) return true

        if (Option.isSome(persistentOption)) {
          const persistentOk = yield* persistentOption.value.remove(rawId).pipe(
            Effect.as(true),
            Effect.catchTags({
              "PersistentPty.NotFoundError": () => Effect.succeed(false),
              "PersistentPty.UnavailableError": () => Effect.succeed(false),
            }),
          )
          if (persistentOk) return true
        }

        return yield* Effect.fail(new Error(`Terminal not found: ${rawId}`))
      }

      if (Schema.is(ShellID)(rawId)) {
        const ok = yield* currentShell.remove(rawId).pipe(
          Effect.as(true),
          Effect.catchTag("Shell.NotFoundError", () => Effect.succeed(false)),
        )
        if (ok) return true

        return yield* Effect.fail(new Error(`Shell process not found: ${rawId}`))
      }

      return yield* Effect.fail(new Error(`Invalid terminal or shell ID: ${rawId}`))
    })

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description:
            "Inspect and control interactive terminals (PowerShell, CMD, Git Bash, WSL, Bash, Zsh, custom) and AI agent shell processes: list active/recent terminals and profiles, read terminal output, create new interactive terminals, send input/commands, or close terminals.",
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              if (input.action === "list") {
                const inv = yield* collectInventory()
                const out: OutputType = {
                  action: "list",
                  ptys: inv.ptys,
                  persistentPtys: inv.persistentPtys,
                  shells: inv.shells,
                  profiles: inv.profiles.map((prof) => ({
                    id: prof.id,
                    label: prof.label,
                    command: prof.command,
                    args: [...prof.args],
                    isDefault: prof.isDefault,
                  })),
                }
                return { output: out, content: formatInventorySummary(inv) }
              }

              if (input.action === "read") {
                if (!input.id) return yield* Effect.fail(new Error("Missing 'id' for terminal read."))
                const res = yield* readTerminal(input.id, input.lines)
                const out: OutputType = {
                  action: "read",
                  id: input.id,
                  status: res.status,
                  ...(res.exitCode !== undefined ? { exitCode: res.exitCode } : {}),
                  output: res.output,
                }
                const header = `Terminal ${input.id} [${res.status}${res.exitCode !== undefined ? ` exit=${res.exitCode}` : ""}]`
                return { output: out, content: `${header}\n${res.output || "(no output)"}` }
              }

              if (input.action === "create") {
                const pty = yield* createTerminal(input, context)
                const out: OutputType = { action: "create", id: pty.id, pty }
                return {
                  output: out,
                  content: `Created terminal ${pty.id} ("${pty.title}", ${pty.command}) in ${pty.cwd}`,
                }
              }

              if (input.action === "write") {
                if (!input.id) return yield* Effect.fail(new Error("Missing 'id' for terminal write."))
                if (input.input === undefined) return yield* Effect.fail(new Error("Missing 'input' for terminal write."))
                yield* writeTerminal(input.id, input.input, input.submit !== false, context)
                const out: OutputType = { action: "write", id: input.id, written: true }
                return { output: out, content: `Sent input to ${input.id}.` }
              }

              if (!input.id) return yield* Effect.fail(new Error("Missing 'id' for terminal close."))
              yield* closeTerminal(input.id, context)
              const out: OutputType = { action: "close", id: input.id, closed: true }
              return { output: out, content: `Closed ${input.id}.` }
            }).pipe(
              Effect.mapError((error) => {
                const message = error instanceof Error ? error.message : String(error)
                return new ToolFailure({ message: `Terminal action '${input.action}' failed: ${message}`, error })
              }),
            ),
        }),
      )
      .pipe(Effect.orDie)
  }),
}
