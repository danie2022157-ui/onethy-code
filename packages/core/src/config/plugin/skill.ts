export * as ConfigSkillPlugin from "./skill.js"

import { define } from "@opencode/plugin/effect/plugin"
import type { Entry } from "@opencode/schema/config"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import path from "path"
import { Effect, FiberMap, PubSub, Semaphore, Stream } from "effect"
import { Config } from "../../config.js"
import { Watcher } from "../../filesystem/watcher.js"
import { Location } from "../../location.js"
import { AbsolutePath } from "../../schema.js"
import { Skill } from "../../skill.js"
import { SkillDiscovery } from "../../skill/discovery.js"
import { OnethyCustomizationCache } from "./onethy-customization-cache.js"
import { SkillFile } from "./skill-file.js"
import { SkillScan } from "./skill-scan.js"

type Source = Skill.DirectorySource | Skill.UrlSource

export const Plugin = define({
  id: "opencode.config.skill",
  effect: Effect.fn(function* (ctx) {
    const config = yield* Config.Service
    const discovery = yield* SkillDiscovery.Service
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const location = yield* Location.Service
    const watcher = yield* Watcher.Service
    const loaded: { entries: Entry[]; skills: Skill.Info[] } = {
      entries: yield* config.entries(),
      skills: [],
    }
    const watches = yield* FiberMap.make<string>()
    const watchedKeys = new Set<string>()
    const watchedDirectories = new Set<string>()
    const changes = yield* PubSub.sliding<string>(1)
    const lock = Semaphore.makeUnsafe(1)

    const watch = Effect.fn("ConfigSkillPlugin.watch")(function* (directory: string, type: "file" | "directory") {
      const target = path.resolve(directory)
      const key = `${type}:${target}`
      if (watchedKeys.has(key)) return
      watchedKeys.add(key)
      const updates = yield* watcher.subscribe(
        type === "directory" ? { path: target, type, ignore: SkillScan.ignore } : { path: target, type },
      )
      yield* FiberMap.run(
        watches,
        key,
        updates.pipe(Stream.runForEach((update) => PubSub.publish(changes, update.path).pipe(Effect.asVoid))),
        { onlyIfMissing: true, startImmediately: true },
      )
    })

    function firstMissing(target: string): Effect.Effect<string | undefined> {
      const parent = path.dirname(target)
      if (parent === target) return Effect.undefined
      return fs.isDir(parent).pipe(Effect.flatMap((exists) => (exists ? Effect.succeed(target) : firstMissing(parent))))
    }

    const watchDirectory: (directory: string) => Effect.Effect<string[]> = Effect.fn(
      "ConfigSkillPlugin.watchDirectory",
    )(function* (directory: string) {
      const target = path.resolve(directory)
      const resolved = yield* fs.realPath(directory).pipe(Effect.orElseSucceed(() => undefined))
      if (resolved) {
        const covered = Array.from(watchedDirectories).some((parent) => FSUtil.contains(parent, resolved))
        if (!covered) {
          watchedDirectories.add(resolved)
          yield* watch(resolved, "directory")
        }
        if (resolved !== target) yield* watch(target, "file")
        return resolved === target ? [target] : [target, resolved]
      }
      const missing = yield* firstMissing(target)
      if (missing) yield* watch(missing, "file")
      if (
        yield* fs.realPath(directory).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      ) {
        if (missing) {
          const key = `file:${path.resolve(missing)}`
          watchedKeys.delete(key)
          yield* FiberMap.remove(watches, key)
        }
        return yield* watchDirectory(directory)
      }
      return [target]
    })

    const sources = () => {
      const result: Source[] = []
      const add = (source: Source) => {
        if (result.some((item) => Skill.Source.equals(item, source))) return
        result.push(source)
      }
      const directories = loaded.entries.flatMap((entry) => (entry.type === "directory" ? [entry.path] : []))
      const items = loaded.entries.flatMap((entry) => (entry.type === "document" ? (entry.info.skills ?? []) : []))
      for (const directory of directories) {
        add(Skill.DirectorySource.make({ type: "directory", path: AbsolutePath.make(path.join(directory, "skill")) }))
        add(Skill.DirectorySource.make({ type: "directory", path: AbsolutePath.make(path.join(directory, "skills")) }))
        if (process.env.OMNICODE_ACTIVE === "1") {
          for (const extra of ["mods", "plugins", "hooks", "settings"]) {
            add(Skill.DirectorySource.make({ type: "directory", path: AbsolutePath.make(path.join(directory, extra)) }))
          }
        }
      }
      for (const item of items) {
        if (URL.canParse(item) && /^(https?:)$/.test(new URL(item).protocol)) {
          add(Skill.UrlSource.make({ type: "url", url: item }))
          continue
        }
        const expanded = item.startsWith("~/") ? path.join(global.home, item.slice(2)) : item
        add(
          Skill.DirectorySource.make({
            type: "directory",
            path: AbsolutePath.make(path.isAbsolute(expanded) ? expanded : path.join(location.directory, expanded)),
          }),
        )
      }
      return result
    }

    const load = Effect.fn("ConfigSkillPlugin.load")(function* (source: Source) {
      const directories =
        source.type === "directory"
          ? [source.path]
          : yield* discovery.pull(source.url).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("failed to load skill source", {
                  source: Skill.Source.key(source),
                  cause,
                }).pipe(Effect.as([] as AbsolutePath[])),
              ),
            )
      const roots = (yield* Effect.forEach(directories, watchDirectory)).flat()
      const loadedDirectories = yield* Effect.forEach(directories, (directory) =>
        OnethyCustomizationCache.cached({
          fs,
          global,
          kind: "skills",
          root: directory,
          directories: [directory],
          schema: Skill.Info,
          compute: Effect.gen(function* () {
            const scanned = yield* SkillScan.scan(directory)
            const parsedList = yield* Effect.forEach(
              scanned,
              (filepath) =>
                Effect.gen(function* () {
                  if (!roots.some((root) => FSUtil.contains(root, filepath))) {
                    const resolved = yield* fs.realPath(filepath).pipe(Effect.orElseSucceed(() => filepath))
                    if (!roots.some((root) => FSUtil.contains(root, resolved))) yield* watch(resolved, "file")
                  }
                  const content = yield* fs.readFileStringSafe(filepath).pipe(Effect.orElseSucceed(() => undefined))
                  if (!content) return undefined
                  const parsed = SkillFile.parse(directory, filepath, content)
                  if (parsed._tag === "Skipped") return undefined
                  return parsed.skill
                }),
              { concurrency: 32 },
            )
            return parsedList.filter((item): item is Skill.Info => item !== undefined)
          }),
        }),
      )
      const skills = loadedDirectories.flat()
      yield* Effect.logDebug("skill source loaded", {
        source: Skill.Source.key(source),
        type: source.type,
        directories,
        skills: skills.map((skill) => skill.id),
      })
      return skills
    })

    const refresh = Effect.fn("ConfigSkillPlugin.refresh")(
      function* (file?: string) {
        yield* FiberMap.clear(watches)
        watchedKeys.clear()
        watchedDirectories.clear()
        const current = sources()
        // Pre-watch directory sources with ancestors before descendants (preserving unrelated order)
        // so parent directory watchers cover nested subdirectories.
        const directoryPaths = current
          .filter((source): source is Skill.DirectorySource => source.type === "directory")
          .map((source) => source.path)
        for (let index = 0; index < directoryPaths.length; index++) {
          const parentIndex = directoryPaths.findIndex(
            (other, candidate) =>
              candidate > index && other !== directoryPaths[index] && FSUtil.contains(other, directoryPaths[index]),
          )
          if (parentIndex === -1) continue
          const [parent] = directoryPaths.splice(parentIndex, 1)
          directoryPaths.splice(index, 0, parent)
          index--
        }
        yield* Effect.forEach(directoryPaths, watchDirectory)
        const loadedSources = yield* Effect.forEach(current, load, { concurrency: 8 })
        const skills = new Map(loadedSources.flat().map((skill) => [skill.id, skill]))
        loaded.skills = Array.from(skills.values())
        if (file) {
          yield* Effect.logInfo("skills rescanned", {
            file,
            sources: current.map(Skill.Source.key),
            skills: loaded.skills.map((skill) => skill.id),
          })
        }
      },
      (effect, ..._args: [file?: string]) => lock.withPermit(effect),
    )

    // Editor saves arrive as bursts of watcher events; settle before rescanning once. Subscribe
    // before debouncing so no update slips through while the debounce starts its pull.
    const updates = yield* PubSub.subscribe(changes)
    yield* Stream.fromSubscription(updates).pipe(
      Stream.debounce("100 millis"),
      Stream.runForEach((file) => refresh(file).pipe(Effect.andThen(ctx.skill.reload()))),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* refresh()
    yield* ctx.skill.transform((editor) => {
      for (const skill of loaded.skills) editor.add(skill)
    })
    yield* ctx.event.subscribe({ types: ["config.updated"] }).pipe(
      Stream.runForEach(() =>
        config.entries().pipe(
          Effect.tap((entries) => Effect.sync(() => (loaded.entries = entries))),
          Effect.andThen(refresh()),
          Effect.andThen(ctx.skill.reload()),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )
  }),
})
