import { LocationServiceMap } from "@opencode/core/location-service-map"
import { PersistentPty } from "@opencode/core/persistent-pty"
import { Pty } from "@opencode/core/pty"
import { Shell } from "@opencode/core/shell"
import { ShellSelect } from "@opencode/core/shell/select"
import { Global } from "@opencode/util/global"
import { Context, Effect, Option, RcMap } from "effect"

export const makeTerminals = Effect.gen(function* () {
  const global = yield* Global.Service
  const persistentPty = yield* PersistentPty.Service
  const locationsOption = yield* Effect.serviceOption(LocationServiceMap.Service)

  const list = Effect.fn("TerminalsHandler.list")(function* () {
    const persistentPtys = yield* persistentPty
      .list()
      .pipe(Effect.catchTag("PersistentPty.UnavailableError", () => Effect.succeed([] as PersistentPty.Info[])))

    if (Option.isNone(locationsOption)) {
      return {
        data: {
          ptys: [],
          persistentPtys,
          shells: [],
        },
      }
    }

    const locations = locationsOption.value
    const refs = Array.from(yield* RcMap.keys(locations.rcMap))

    const collected = yield* Effect.forEach(
      refs,
      (ref) =>
        Effect.gen(function* () {
          const contextOpt = yield* locations.contextEffectOption(ref)
          if (Option.isNone(contextOpt)) {
            return { ptys: [], shells: [] }
          }

          const services = contextOpt.value
          const ptyService = Context.get(services, Pty.Service)
          const shellService = Context.get(services, Shell.Service)
          const [ptys, shells] = yield* Effect.all([
            ptyService.list().pipe(Effect.orElseSucceed(() => [])),
            shellService.listAll().pipe(Effect.orElseSucceed(() => [])),
          ])

          const publicLocation = { directory: ref.directory }
          return {
            ptys: ptys.map((info) => ({ location: publicLocation, info })),
            shells: shells.map((info) => ({ location: publicLocation, info })),
          }
        }).pipe(
          Effect.scoped,
          Effect.orElseSucceed(() => ({ ptys: [], shells: [] })),
        ),
      { concurrency: 6 },
    )

    const seenPty = new Set<string>()
    const ptys = collected
      .flatMap((entry) => entry.ptys)
      .filter((entry) => {
        if (seenPty.has(entry.info.id)) return false
        seenPty.add(entry.info.id)
        return true
      })

    const seenShell = new Set<string>()
    const shells = collected
      .flatMap((entry) => entry.shells)
      .filter((entry) => {
        if (seenShell.has(entry.info.id)) return false
        seenShell.add(entry.info.id)
        return true
      })

    return {
      data: {
        ptys,
        persistentPtys,
        shells,
      },
    }
  })

  const profiles = Effect.fn("TerminalsHandler.profiles")(function* () {
    const items = yield* Effect.promise(() => ShellSelect.profiles(undefined, global.bin))
    return {
      data: items.map((item) => ({
        id: item.id,
        label: item.label,
        command: item.command,
        args: [...item.args],
        isDefault: item.isDefault,
      })),
    }
  })

  return {
    list: () => list(),
    profiles: () => profiles(),
  }
})
