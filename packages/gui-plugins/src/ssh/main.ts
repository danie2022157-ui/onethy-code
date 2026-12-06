import { NodeServices } from "@effect/platform-node"
import { Effect, Exit, Fiber, Layer, ManagedRuntime, Schema, Scope, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { builtinMainContext } from "@opencode/plugin/gui/builtin"
import type { Plugin } from "@opencode/plugin/gui/main"
import { SshFailure } from "./command"
import { Ssh, SshConfig } from "./contract"
import { createSshController } from "./controller"
import { readSshConfigFile, upsertSshConfigHost } from "./ssh-config"

const setup: Plugin.MainSetup = async (ctx) => {
  const cli = ctx.cli

  // The saved hosts; stored before in the desktop settings file.
  const saved = builtinMainContext(ctx).storage.store("servers", {
    schema: Schema.Array(SshConfig),
    initial: [],
    from: { settings: "ssh.servers" },
  })
  const hidden = builtinMainContext(ctx).storage.store("hiddenHosts", {
    schema: Schema.Array(Schema.String),
    initial: [],
  })

  // Each resource's teardown is registered as it is acquired, so a setup that fails or is aborted part way releases
  // what it holds. The scope runs finalizers in reverse: the changes, the controller, its scope, then the runtime.
  const runtime = ManagedRuntime.make(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer))
  ctx.onCleanup(() => runtime.dispose())

  const scope = await runtime.runPromise(Scope.make())
  ctx.onCleanup(() => runtime.runPromise(Scope.close(scope, Exit.void)))

  if (ctx.signal.aborted) return

  const controller = await runtime.runPromise(
    createSshController({
      version: cli.version,
      development: cli.development,
      binary: cli.binary ?? cli.command[0] ?? "opencode",
      command: cli.command,
      configs: saved.value,
      save: (configs) => Effect.try({ try: () => saved.set(configs), catch: SshFailure.from }),
    }).pipe(Scope.provide(scope)),
  )

  ctx.onCleanup(() => runtime.runPromise(controller.close))

  if (ctx.signal.aborted) return

  const status = { revision: 0 }

  const provider = ctx.provide(Ssh, {
    // Each window sees only the prompts of the attempts it started.
    state: (window: number) => ({
      ...runtime.runSync(controller.state(window)),
      revision: status.revision,
      hiddenHosts: [...hidden.value],
    }),
    start: async (input, caller) => {
      await runtime.runPromise(controller.start(input, input.background ? undefined : caller.window))

      return push()
    },
    resolve: (input, caller) => runtime.runPromise(controller.resolve(input.id), { signal: caller.signal }),
    respond: (input, caller) =>
      runtime.runPromise(controller.respond(input.id, input.prompt, input.value, caller.window)),
    cancel: (input, caller) => runtime.runPromise(controller.cancel(input.id, caller.window)),
    forget: (input) => runtime.runPromise(controller.forget(input.id).pipe(Effect.orDie)),
    stopRemote: async (input) => {
      await runtime.runPromise(controller.stopRemote(input.id).pipe(Effect.orDie))
      push()
    },
    listConfig: (input) => readSshConfigFile(input.configFile),
    saveConfigHost: async (input) => {
      try {
        const result = await upsertSshConfigHost(input)

        return { ok: true, configFile: result.configFile }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
    chooseConfigFile: async () => {
      try {
        const { BrowserWindow, dialog } = await import("electron")
        const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
        const options = {
          title: "Select SSH Config File",
          properties: ["openFile" as const, "showHiddenFiles" as const],
        }
        const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)

        if (picked.canceled || picked.filePaths.length === 0) return null

        return picked.filePaths[0] ?? null
      } catch {
        return null
      }
    },
    setHiddenHosts: async (input) => {
      const next = [...new Set(input.keys)]
      hidden.set(next)
      push()

      return next
    },
  })

  function push() {
    status.revision++
    provider.changed()

    return status.revision
  }

  const changes = runtime.runFork(controller.changes().pipe(Stream.runForEach(() => Effect.sync(push))))
  ctx.onCleanup(() => runtime.runPromise(Fiber.interrupt(changes)))
  // A closed window cancels the attempts it was answering.
  ctx.windows.on("close", (win) => void runtime.runPromise(controller.detach(win.id)))
}

export default setup
