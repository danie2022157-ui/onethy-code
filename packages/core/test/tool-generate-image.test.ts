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
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { FileAccess } from "@opencode/core/file-access"
import { FileSystem } from "@opencode/core/filesystem"
import { Generate } from "@opencode/core/generate"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Agent } from "@opencode/core/agent"
import { Job } from "@opencode/core/job"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { Permission } from "@opencode/core/permission"
import { Plugin } from "@opencode/core/plugin"
import { PluginSupervisor } from "@opencode/core/plugin/supervisor"
import { AbsolutePath } from "@opencode/core/schema"
import { Tool } from "@opencode/core/tool"
import { GenerateImageTool } from "@opencode/core/tool/plugin/generate-image"
import { type ImageRequest } from "@opencode/schema/generate"
import { Base64 } from "@opencode/schema/prompt"
import { tmpdir } from "./fixture/tmpdir"
import { tempGlobalLayer } from "./fixture/global"
import { offlineModels } from "./fixture/models"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { executeTool, registerToolPlugin, toolIdentity } from "./lib/tool"

const sessionID = Session.ID.make("ses_generate_image_test")
const samplePngBase64 = Base64.make(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
)

const assertions: Permission.AssertInput[] = []
const imageRequests: ImageRequest[] = []
let availableModels: Model.Info[] = []
let denyAction: string | undefined

const call = (input: typeof GenerateImageTool.Input.Type, id: string) => ({
  sessionID,
  ...toolIdentity,
  call: { type: "tool-call" as const, id, name: "generate_image", input },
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

const modelNode = makeLocationNode({
  service: Model.Service,
  deps: [],
  layer: Layer.succeed(
    Model.Service,
    Model.Service.of({
      get: (providerID, modelID) =>
        Effect.sync(() => availableModels.find((item) => item.providerID === providerID && item.id === modelID)),
      all: () => Effect.sync(() => availableModels),
      available: (types) =>
        Effect.sync(() =>
          !types ? availableModels : availableModels.filter((item) => item.type && types.includes(item.type)),
        ),
      default: () => Effect.sync(() => availableModels[0]),
      small: () => Effect.sync(() => undefined),
      transform: () => Effect.succeed({ dispose: Effect.void }),
      reload: () => Effect.void,
    }),
  ),
})

const generateNode = makeLocationNode({
  service: Generate.Service,
  deps: [],
  layer: Layer.succeed(
    Generate.Service,
    Generate.Service.of({
      text: () => Effect.succeed("unused"),
      decisions: () => Effect.die("unused"),
      image: (request) =>
        Effect.sync(() => {
          imageRequests.push(request)
          const count = request.n ?? 1
          return {
            images: Array.from({ length: count }, () => ({
              type: "image" as const,
              data: samplePngBase64,
              mime: "image/png",
            })),
          }
        }),
    }),
  ),
})

const generatePluginSupervisor = makeLocationNode({
  name: "test/generate-image-plugins",
  layer: Layer.effectDiscard(registerToolPlugin(GenerateImageTool.Plugin)),
  deps: [
    Config.node,
    FileAccess.node,
    FileSystem.node,
    Generate.node,
    Location.node,
    Model.node,
    Permission.node,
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
  Model.node.replace(modelNode),
  Generate.node.replace(generateNode),
  Global.node.replace(tempGlobalLayer),
  offlineModels,
  PluginSupervisor.node.replace(generatePluginSupervisor),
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
  imageRequests.length = 0
  denyAction = undefined
  availableModels = [
    {
      ...Model.Info.default(Provider.ID.make("openai"), Model.ID.make("gpt-image-1")),
      type: "image",
    },
    {
      ...Model.Info.default(Provider.ID.make("google"), Model.ID.make("gemini-2.5-flash-image")),
      type: "image",
    },
  ]
})

describe("generate_image tool", () => {
  it.live("auto-selects image model, enforces permission, and returns inline image file content", () =>
    withLocation(({ registry }) =>
      Effect.gen(function* () {
        const res = yield* executeTool(
          registry,
          call(
            {
              prompt: "Astronaut cat coding in neon light",
              aspect: "16:9",
              resolution: "2K",
            },
            "call-gen-auto",
          ),
        )
        expect(res.status).toBe("completed")
        expect(assertions).toHaveLength(1)
        expect(assertions[0]?.action).toBe("generate_image")
        expect(assertions[0]?.resources).toEqual(["openai/gpt-image-1"])
        expect(imageRequests).toHaveLength(1)
        expect(imageRequests[0]?.model).toEqual({
          providerID: Provider.ID.make("openai"),
          id: Model.ID.make("gpt-image-1"),
        })
        expect(imageRequests[0]?.aspect).toBe("16:9")
        expect(imageRequests[0]?.resolution).toBe("2K")
        expect(res.content?.some((item) => item.type === "file" && item.mime === "image/png")).toBe(true)
      }),
    ),
  )

  it.live("reads referenceImages and saves output to workspace outputPath", () =>
    withLocation(({ registry, directory }) =>
      Effect.gen(function* () {
        const refFile = path.join(directory, "seed.png")
        yield* Effect.promise(() => Bun.write(refFile, Buffer.from(samplePngBase64, "base64")))

        const res = yield* executeTool(
          registry,
          call(
            {
              prompt: "Make it cyberpunk",
              model: "google/gemini-2.5-flash-image",
              referenceImages: ["seed.png"],
              outputPath: "out/cyber.png",
              count: 2,
            },
            "call-gen-save",
          ),
        )
        expect(res.status).toBe("completed")
        expect(imageRequests[0]?.images).toHaveLength(1)
        expect(imageRequests[0]?.images?.[0]?.name).toBe("seed.png")
        expect(imageRequests[0]?.n).toBe(2)

        const out = res.output as { savedPaths: string[]; count: number }
        expect(out.count).toBe(2)
        expect(out.savedPaths).toHaveLength(2)
        expect(yield* Effect.promise(() => Bun.file(path.join(directory, "out", "cyber-1.png")).exists())).toBe(true)
        expect(yield* Effect.promise(() => Bun.file(path.join(directory, "out", "cyber-2.png")).exists())).toBe(true)
      }),
    ),
  )

  it.live("fails when no image model is available or when permission blocks", () =>
    withLocation(({ registry }) =>
      Effect.gen(function* () {
        denyAction = "generate_image"
        const denied = yield* executeTool(registry, call({ prompt: "blocked" }, "call-gen-deny"))
        expect(denied.status).toBe("error")

        denyAction = undefined
        availableModels = []
        const missing = yield* executeTool(registry, call({ prompt: "missing model" }, "call-gen-empty"))
        expect(missing.status).toBe("error")
      }),
    ),
  )
})
