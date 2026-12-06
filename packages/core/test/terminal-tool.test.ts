import fs from "fs/promises"
import path from "path"
import { beforeEach, describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { makeGlobalNode, makeLocationNode } from "@opencode/util/effect/app-node"
import { filesystem } from "@opencode/util/effect/app-node-platform"
import { Database } from "@opencode/core/database/database"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { Environment } from "@opencode/core/environment/index"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { FileAccess } from "@opencode/core/file-access"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Agent } from "@opencode/core/agent"
import { Job } from "@opencode/core/job"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { Permission } from "@opencode/core/permission"
import { Plugin } from "@opencode/core/plugin"
import { PluginSupervisor } from "@opencode/core/plugin/supervisor"
import { Pty } from "@opencode/core/pty"
import { AbsolutePath } from "@opencode/core/schema"
import { Shell } from "@opencode/core/shell"
import { ShellSelect } from "@opencode/core/shell/select"
import { Tool } from "@opencode/core/tool"
import { TerminalTool } from "@opencode/core/tool/plugin/terminal"
import { tmpdir } from "./fixture/tmpdir"
import { tempGlobalLayer } from "./fixture/global"
import { offlineModels } from "./fixture/models"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { executeTool, registerToolPlugin, toolIdentity } from "./lib/tool"

const sessionID = Session.ID.make("ses_terminal_tool_test")
const assertions: Permission.AssertInput[] = []
let denyAction: string | undefined

const call = (input: typeof TerminalTool.Input.Type, id: string) => ({
  sessionID,
  ...toolIdentity,
  call: { type: "tool-call" as const, id, name: "terminal", input },
})

const permission = permissionLayer({
  assert: (input) =>
    Effect.sync(() => {
      assertions.push(input)
    }).pipe(
      Effect.andThen(
        input.action === denyAction
          ? Effect.fail(
              new Permission.BlockedError({
                rules: [],
                permission: input.action,
                resources: input.resources,
              }),
            )
          : Effect.void,
      ),
    ),
})

const executionNode = makeGlobalNode({
  service: SessionExecution.Service,
  deps: [],
  layer: Layer.succeed(
    SessionExecution.Service,
    SessionExecution.Service.of({
      active: Effect.succeed(new Set()),
      isActive: () => Effect.succeed(false),
      resume: () => Effect.void,
      wake: () => Effect.void,
      interrupt: () => Effect.succeed(false),
      awaitIdle: () => Effect.void,
    }),
  ),
})

const terminalPluginSupervisor = makeLocationNode({
  name: "test/terminal-plugins",
  layer: Layer.effectDiscard(registerToolPlugin(TerminalTool.Plugin)),
  deps: [
    Config.node,
    Environment.node,
    FileAccess.node,
    Global.node,
    Location.node,
    Permission.node,
    Pty.node,
    Shell.node,
    ShellSelect.node,
    Tool.node,
  ],
})

const nodes = LayerNode.group([
  Database.node,
  Bus.node,
  Job.node,
  Session.node,
  SessionExecution.node,
  LocationServiceMap.node,
  filesystem,
  FSUtil.node,
  Global.node,
])

const replacements = [
  SessionExecution.node.replace(executionNode),
  Permission.node.replace(permission),
  Global.node.replace(tempGlobalLayer),
  offlineModels,
  PluginSupervisor.node.replace(terminalPluginSupervisor),
] satisfies LayerNode.Replacements

const it = testEffect(AppNodeBuilder.build(nodes, replacements))

const withLocation = <A, E, R>(
  body: (services: { registry: Tool.Interface; directory: string }) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(() => tmpdir()),
    (tmp) =>
      Effect.gen(function* () {
        const dir = path.join(tmp.path, "workspace")
        yield* Effect.promise(() => fs.mkdir(dir, { recursive: true }))
        const locations = yield* LocationServiceMap.Service
        const resolved = Location.Ref.make({ directory: AbsolutePath.make(dir) })
        return yield* Effect.gen(function* () {
          const plugins = yield* Plugin.Service
          yield* plugins.awaitActivation
          const agents = yield* Agent.Service
          yield* agents.transform((editor) =>
            editor.update(toolIdentity.agent, (agent) => {
              agent.permissions = []
            }),
          )
          const registry = yield* Tool.Service
          return yield* body({ registry, directory: dir })
        }).pipe(Effect.provide(locations.get(resolved)), Effect.ensuring(locations.invalidate(resolved)))
      }),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]().then(() => undefined)),
  )

beforeEach(() => {
  assertions.length = 0
  denyAction = undefined
})

describe("terminal tool and inventory APIs", () => {
  it.live("ShellSelect.profiles returns detected profiles with exactly one default", () =>
    Effect.gen(function* () {
      const profiles = yield* Effect.promise(() => ShellSelect.profiles())
      expect(profiles.length).toBeGreaterThan(0)
      const defaults = profiles.filter((item) => item.isDefault)
      expect(defaults.length).toBe(1)
      for (const profile of profiles) {
        expect(profile.id.length).toBeGreaterThan(0)
        expect(profile.label.length).toBeGreaterThan(0)
        expect(profile.command.length).toBeGreaterThan(0)
      }
    }),
  )

  it.live("Shell.listAll retains exited shells while Shell.list only returns running ones", () =>
    withLocation(({ directory }) =>
      Effect.gen(function* () {
        const shell = yield* Shell.Service
        const info = yield* shell.create({
          command: "echo onethycode-shell-test",
          cwd: directory,
          timeout: 10_000,
        })
        yield* shell.wait(info.id)

        const running = yield* shell.list()
        expect(running.some((item) => item.id === info.id)).toBe(false)

        const all = yield* shell.listAll()
        const found = all.find((item) => item.id === info.id)
        expect(found).toBeDefined()
        expect(found?.status).toBe("exited")
        expect(found?.exit).toBe(0)

        yield* shell.remove(info.id)
      }),
    ),
  )

  it.live("Pty.read returns tailed output without WebSocket and TerminalTool exercises create/write/read/list/close with permissions", () =>
    withLocation(({ registry, directory }) =>
      Effect.gen(function* () {
        const pty = yield* Pty.Service
        const created = yield* executeTool(
          registry,
          call(
            {
              action: "create",
              command: process.platform === "win32" ? "cmd.exe" : "sh",
              cwd: directory,
              title: "Agent Smoke PTY",
            },
            "call-create",
          ),
        )
        expect(created.status).toBe("completed")
        const createdOut = created.output as { id: Pty.ID; pty: Pty.Info }
        expect(createdOut.id).toStartWith("pty_")
        expect(createdOut.pty.title).toBe("Agent Smoke PTY")

        expect(assertions.some((item) => item.action === "terminal" && item.resources[0]?.startsWith("create:"))).toBe(true)

        const directReadBefore = yield* pty.read(createdOut.id, 50)
        expect(directReadBefore.status).toBe("running")

        const writeRes = yield* executeTool(
          registry,
          call(
            {
              action: "write",
              id: createdOut.id,
              input: "echo ONETHYCODE_PTY_MARKER",
              submit: true,
            },
            "call-write",
          ),
        )
        expect(writeRes.status).toBe("completed")
        expect(assertions.some((item) => item.action === "terminal" && item.resources.includes(`write:${createdOut.id}`))).toBe(true)

        const deadline = Date.now() + 5_000
        let captured = ""
        while (Date.now() < deadline) {
          const readRes = yield* executeTool(
            registry,
            call(
              {
                action: "read",
                id: createdOut.id,
                lines: 40,
              },
              "call-read",
            ),
          )
          expect(readRes.status).toBe("completed")
          captured = (readRes.output as { output?: string }).output ?? ""
          if (captured.includes("ONETHYCODE_PTY_MARKER")) break
          yield* Effect.promise(() => Bun.sleep(50))
        }
        expect(captured).toContain("ONETHYCODE_PTY_MARKER")

        const listRes = yield* executeTool(registry, call({ action: "list" }, "call-list"))
        expect(listRes.status).toBe("completed")
        const listOut = listRes.output as {
          ptys: Array<{ info: Pty.Info }>
          profiles: ShellSelect.Profile[]
        }
        expect(listOut.ptys.some((item) => item.info.id === createdOut.id)).toBe(true)
        expect(listOut.profiles.some((item) => item.isDefault)).toBe(true)

        const closeRes = yield* executeTool(registry, call({ action: "close", id: createdOut.id }, "call-close"))
        expect(closeRes.status).toBe("completed")
        expect(assertions.some((item) => item.action === "terminal" && item.resources.includes(`close:${createdOut.id}`))).toBe(true)
      }),
    ),
  )

  it.live("TerminalTool blocks mutating actions when Permission.assert rejects", () =>
    withLocation(({ registry, directory }) =>
      Effect.gen(function* () {
        denyAction = "terminal"
        const res = yield* executeTool(
          registry,
          call(
            {
              action: "create",
              command: process.platform === "win32" ? "cmd.exe" : "sh",
              cwd: directory,
            },
            "call-deny",
          ),
        )
        expect(res.status).toBe("error")
      }),
    ),
  )
})
