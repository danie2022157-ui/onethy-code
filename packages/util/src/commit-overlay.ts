import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

export type OverlayPointer = {
  readonly commit: string
  readonly shortCommit: string
  readonly baseVersion: string
  readonly updatedAt: string
  readonly rendererCommit?: string
  readonly cliCommit?: string
  readonly needsFullInstaller?: boolean
}

export type OverlayManifest = {
  readonly commit: string
  readonly shortCommit: string
  readonly baseVersion: string
  readonly createdAt: string
  readonly builtRenderer: boolean
  readonly builtCli: boolean
  readonly rendererCommit?: string
  readonly cliCommit?: string
  readonly needsFullInstaller?: boolean
  readonly changedFiles: readonly string[]
}

export type OverlayChangeSet = {
  readonly renderer: boolean
  readonly cli: boolean
  readonly installDeps: boolean
  readonly needsFullInstaller: boolean
}

export type ResolvedOverlayRenderer = {
  readonly root: string
  readonly commit: string
  readonly shortCommit: string
  readonly rendererCommit: string
}

export type ResolvedOverlayCli = {
  readonly binary: string
  readonly versionFile?: string
  readonly commit: string
  readonly shortCommit: string
  readonly cliCommit: string
}

export type OverlayPathOptions = {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly homeDir?: string
}

const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,40}$/i

function isCommitHash(value: unknown): value is string {
  return typeof value === "string" && COMMIT_HASH_PATTERN.test(value)
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Extracts the clean base semver token without pre-release suffixes in parentheses or leading `v`. */
export function normalizeBaseVersion(version: string): string {
  const token = version.trim().split(/\s+/)[0] ?? ""
  return token.replace(/^v/i, "")
}

/** Resolves the root directory where per-commit overlay builds are stored. */
export function updatesRootDir(options?: OverlayPathOptions): string {
  const env = options?.env ?? process.env
  const platform = options?.platform ?? process.platform
  const home = options?.homeDir ?? homedir()

  const override = env.ONETHY_UPDATES_DIR?.trim()
  if (override) return path.resolve(override)

  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local")
    return path.join(localAppData, "omnicode", "updates")
  }

  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "omnicode", "updates")
  }

  const xdgData = env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share")
  return path.join(xdgData, "omnicode", "updates")
}

/** Validates a commit hash and returns its overlay storage directory. */
export function overlayRootForCommit(commit: string, options?: OverlayPathOptions): string {
  if (!isCommitHash(commit)) {
    throw new Error(`Invalid commit hash for overlay directory: ${commit}`)
  }
  return path.join(updatesRootDir(options), commit)
}

/** Lists candidate locations for `onethy-config.json` in priority order. */
export function defaultConfigPaths(options?: OverlayPathOptions): string[] {
  const env = options?.env ?? process.env
  const platform = options?.platform ?? process.platform
  const home = options?.homeDir ?? homedir()
  const candidates: string[] = []

  const explicit = env.ONETHY_CONFIG_PATH?.trim()
  if (explicit) return [path.resolve(explicit)]

  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local")
    candidates.push(
      path.join(localAppData, "Microsoft", "WindowsApps", "onethy-config.json"),
      path.join(localAppData, "omnicode", "onethy-config.json"),
      path.join(home, ".config", "omnicode", "onethy-config.json"),
    )
    return candidates
  }

  const xdgConfig = env.XDG_CONFIG_HOME?.trim() || path.join(home, ".config")
  candidates.push(
    path.join(xdgConfig, "omnicode", "onethy-config.json"),
    path.join(home, ".local", "bin", "onethy-config.json"),
  )
  return candidates
}

/** Checks whether a directory looks like a full OnethyCode git checkout. */
export function isValidCheckout(dir: string): boolean {
  return Boolean(dir) && existsSync(path.join(dir, ".git")) && existsSync(path.join(dir, "packages", "tui"))
}

/** Resolves the repository checkout path from `onethy-config.json`. */
export function resolveCheckoutFromConfig(options?: OverlayPathOptions): string | undefined {
  for (const configPath of defaultConfigPaths(options)) {
    if (!existsSync(configPath)) continue
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(configPath, "utf8"))
    } catch {
      continue
    }
    if (!isObjectRecord(raw)) continue
    const candidate = typeof raw.checkout === "string" ? raw.checkout : typeof raw.root === "string" ? raw.root : undefined
    if (!candidate) continue
    const resolved = path.resolve(candidate)
    if (isValidCheckout(resolved)) return resolved
  }
  return undefined
}

function isIgnoredForBuild(file: string): boolean {
  if (/\.test\.tsx?$/i.test(file)) return true
  if (/\.stories\.tsx?$/i.test(file)) return true
  if (file.startsWith("docs/")) return true
  if (/\.md$/i.test(file)) return true
  return false
}

function isMainOrInstallerOnlyFile(file: string): boolean {
  if (file.startsWith("packages/desktop/src/main/")) return true
  if (file.startsWith("packages/desktop/src/preload/")) return true
  if (file.startsWith("packages/desktop/electron-builder")) return true
  if (file.startsWith("packages/desktop/resources/")) return true
  if (file === "packages/desktop/package.json") return true
  if (file === "packages/gui-plugins/src/main.ts") return true
  return /^packages\/gui-plugins\/src\/updater\/(main|machine|onethy-platform|platform|log)\.ts$/.test(file)
}

/** Classifies changed git files into renderer, CLI, dependency install, and full-installer flags. */
export function classifyChangedFiles(files: readonly string[]): OverlayChangeSet {
  let renderer = false
  let cli = false
  let installDeps = false
  let needsFullInstaller = false

  for (const rawFile of files) {
    const file = rawFile.replaceAll("\\", "/").replace(/^\.\/+/, "").trim()
    if (!file || isIgnoredForBuild(file)) continue

    if (file === "package.json" || file === "bun.lock" || file === "bun.lockb" || /^packages\/[^/]+\/package\.json$/.test(file)) {
      installDeps = true
    }

    if (isMainOrInstallerOnlyFile(file)) {
      needsFullInstaller = true
      continue
    }

    if (
      /^packages\/(app|ui|session-ui|client|protocol|schema|plugin|util)\//.test(file) ||
      file.startsWith("packages/desktop/src/renderer/") ||
      file === "packages/desktop/electron.vite.config.ts" ||
      file.startsWith("packages/gui-plugins/")
    ) {
      renderer = true
    }

    if (/^packages\/(cli|core|server|tui|sdk|client|protocol|schema|plugin|util|script)\//.test(file)) {
      cli = true
    }
  }

  return { renderer, cli, installDeps, needsFullInstaller }
}

/** Reads and validates the active `current.json` pointer matching `baseVersion`. */
export function readActiveOverlay(baseVersion: string, options?: OverlayPathOptions): OverlayPointer | undefined {
  const env = options?.env ?? process.env
  if (env.ONETHY_DISABLE_OVERLAY === "1") return undefined

  const expectedVersion = normalizeBaseVersion(baseVersion)
  if (!expectedVersion) return undefined

  const pointerPath = path.join(updatesRootDir(options), "current.json")
  if (!existsSync(pointerPath)) return undefined

  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(pointerPath, "utf8"))
  } catch {
    return undefined
  }

  if (!isObjectRecord(raw)) return undefined
  if (!isCommitHash(raw.commit) || !isCommitHash(raw.shortCommit)) return undefined
  if (typeof raw.baseVersion !== "string" || typeof raw.updatedAt !== "string") return undefined
  if (normalizeBaseVersion(raw.baseVersion) !== expectedVersion) return undefined

  const rendererCommit = isCommitHash(raw.rendererCommit) ? raw.rendererCommit : undefined
  const cliCommit = isCommitHash(raw.cliCommit) ? raw.cliCommit : undefined
  const needsFullInstaller = typeof raw.needsFullInstaller === "boolean" ? raw.needsFullInstaller : undefined

  return {
    commit: raw.commit,
    shortCommit: raw.shortCommit,
    baseVersion: raw.baseVersion,
    updatedAt: raw.updatedAt,
    rendererCommit,
    cliCommit,
    needsFullInstaller,
  }
}

function hasNonEmptyFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath)
    return stat.isFile() && stat.size > 0
  } catch {
    return false
  }
}

/** Resolves a validated renderer overlay directory for the current base version, or `undefined`. */
export function resolveOverlayRenderer(baseVersion: string, options?: OverlayPathOptions): ResolvedOverlayRenderer | undefined {
  const pointer = readActiveOverlay(baseVersion, options)
  if (!pointer?.rendererCommit) return undefined

  const rendererRoot = path.join(updatesRootDir(options), pointer.rendererCommit, "renderer")
  const indexHtml = path.join(rendererRoot, "index.html")
  if (!hasNonEmptyFile(indexHtml)) return undefined

  return {
    root: rendererRoot,
    commit: pointer.commit,
    shortCommit: pointer.shortCommit,
    rendererCommit: pointer.rendererCommit,
  }
}

/** Resolves a validated CLI overlay binary for the current base version, or `undefined`. */
export function resolveOverlayCli(baseVersion: string, options?: OverlayPathOptions): ResolvedOverlayCli | undefined {
  const pointer = readActiveOverlay(baseVersion, options)
  if (!pointer?.cliCommit) return undefined

  const platform = options?.platform ?? process.platform
  const binaryName = platform === "win32" ? "opencode-cli.exe" : "opencode-cli"
  const cliDir = path.join(updatesRootDir(options), pointer.cliCommit, "cli")
  const binary = path.join(cliDir, binaryName)
  if (!hasNonEmptyFile(binary)) return undefined

  const versionPath = path.join(cliDir, "opencode-cli.version")
  const versionFile = hasNonEmptyFile(versionPath) ? versionPath : undefined

  return {
    binary,
    versionFile,
    commit: pointer.commit,
    shortCommit: pointer.shortCommit,
    cliCommit: pointer.cliCommit,
  }
}

/** Atomically writes `current.json` using a temp file and rename. */
export function writeActiveOverlay(pointer: OverlayPointer, options?: OverlayPathOptions): string {
  if (!isCommitHash(pointer.commit) || !isCommitHash(pointer.shortCommit)) {
    throw new Error(`Invalid commit hash in overlay pointer: ${pointer.commit}`)
  }
  const root = updatesRootDir(options)
  mkdirSync(root, { recursive: true })
  const target = path.join(root, "current.json")
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temp, `${JSON.stringify(pointer, null, 2)}\n`, "utf8")
  renameSync(temp, target)
  return target
}

/** Removes stale commit overlay directories while keeping active and recent ones. */
export function pruneOldOverlays(
  keepCommits: readonly string[],
  options?: OverlayPathOptions & { readonly maxKeep?: number },
): string[] {
  const root = updatesRootDir(options)
  if (!existsSync(root)) return []

  const protectedCommits = new Set(keepCommits.filter((commit) => isCommitHash(commit)))
  const pointerPath = path.join(root, "current.json")
  if (existsSync(pointerPath)) {
    try {
      const raw: unknown = JSON.parse(readFileSync(pointerPath, "utf8"))
      if (isObjectRecord(raw)) {
        if (isCommitHash(raw.commit)) protectedCommits.add(raw.commit)
        if (isCommitHash(raw.rendererCommit)) protectedCommits.add(raw.rendererCommit)
        if (isCommitHash(raw.cliCommit)) protectedCommits.add(raw.cliCommit)
      }
    } catch {
      // Ignore corrupt pointer during cleanup.
    }
  }

  const maxKeep = options?.maxKeep ?? 2
  const candidates = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isCommitHash(entry.name) && !protectedCommits.has(entry.name))
    .map((entry) => {
      const fullPath = path.join(root, entry.name)
      const mtimeMs = statSync(fullPath).mtimeMs
      return { name: entry.name, fullPath, mtimeMs }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)

  const removed: string[] = []
  for (const stale of candidates.slice(Math.max(0, maxKeep))) {
    try {
      rmSync(stale.fullPath, { recursive: true, force: true })
      removed.push(stale.name)
    } catch {
      // Best-effort cleanup; ignore locked directories.
    }
  }
  return removed
}

export const CommitOverlay = {
  normalizeBaseVersion,
  updatesRootDir,
  overlayRootForCommit,
  defaultConfigPaths,
  isValidCheckout,
  resolveCheckoutFromConfig,
  classifyChangedFiles,
  readActiveOverlay,
  resolveOverlayRenderer,
  resolveOverlayCli,
  writeActiveOverlay,
  pruneOldOverlays,
}
