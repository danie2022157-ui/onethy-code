import { execFile } from "node:child_process"
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { CommitOverlay } from "@opencode/util/commit-overlay"
import { app, shell } from "electron"
import { Effect } from "effect"
import type { Platform } from "./machine"

const execFileAsync = promisify(execFile)

const GITHUB_OWNER = "danie2022157-ui"
const GITHUB_REPO = "onethy-code"

type GitCheckResult = {
  readonly mode: "restart"
  readonly version: string
  readonly needsFullInstaller: boolean
}

function isOfficialOrigin(origin: string): boolean {
  const allowed = [
    `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`,
    `git@github.com:${GITHUB_OWNER}/${GITHUB_REPO}`,
    `ssh://git@github.com/${GITHUB_OWNER}/${GITHUB_REPO}`,
  ]
  return allowed.includes(origin)
}

function walkParents(startDir: string): string[] {
  const dirs: string[] = []
  let current = path.resolve(startDir)
  for (let i = 0; i < 7; i++) {
    dirs.push(current)
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return dirs
}

export function resolveOnethyRoot(): string | undefined {
  const fromConfig = CommitOverlay.resolveCheckoutFromConfig()
  const candidates = [
    ...(process.env.ONETHY_INSTALL_ROOT ? [process.env.ONETHY_INSTALL_ROOT] : []),
    ...(fromConfig ? [fromConfig] : []),
    ...walkParents(app.getAppPath()),
    ...walkParents(path.dirname(process.execPath)),
  ]
  return candidates.find((dir) => CommitOverlay.isValidCheckout(dir))
}

function resolveBunBin(): string {
  if (process.env.BUN_BIN && existsSync(process.env.BUN_BIN)) return process.env.BUN_BIN
  const defaultBun = path.join(homedir(), ".bun", "bin", process.platform === "win32" ? "bun.exe" : "bun")
  if (existsSync(defaultBun)) return defaultBun
  return "bun"
}

async function runGit(root: string, args: string[], timeout = 30_000): Promise<string> {
  const result = await execFileAsync("git", args, {
    cwd: root,
    encoding: "utf8",
    timeout,
    windowsHide: true,
  })
  return result.stdout.trim()
}

async function commitExists(root: string, commit: string): Promise<boolean> {
  if (!commit) return false
  try {
    await runGit(root, ["cat-file", "-e", `${commit}^{commit}`], 10_000)
    return true
  } catch {
    return false
  }
}

async function listChangedFiles(root: string, previousCommit: string, targetCommit: string): Promise<string[] | undefined> {
  if (!previousCommit || previousCommit === targetCommit) return []
  if (!(await commitExists(root, previousCommit))) return undefined
  const diffOutput = await runGit(root, ["diff", "--name-only", `${previousCommit}..${targetCommit}`], 20_000)
  return diffOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

async function checkGitRepository(root: string, currentVersion: string): Promise<GitCheckResult | undefined> {
  const origin = await runGit(root, ["remote", "get-url", "origin"])
  const normalized = origin.endsWith(".git") ? origin.slice(0, -4) : origin.replace(/\/+$/, "")
  if (!isOfficialOrigin(normalized)) {
    throw new Error(`Origin Git inválido (${origin}). Esperado: ${GITHUB_OWNER}/${GITHUB_REPO}`)
  }

  await runGit(root, ["fetch", "origin", "main", "--quiet"], 20_000)
  const originHead = await runGit(root, ["rev-parse", "origin/main"])
  const localHead = await runGit(root, ["rev-parse", "HEAD"])
  const behindRaw = await runGit(root, ["rev-list", "--count", "HEAD..origin/main"])
  const behindCount = Number.parseInt(behindRaw, 10)

  const baseVersion = CommitOverlay.normalizeBaseVersion(currentVersion) || currentVersion
  const activeOverlay = CommitOverlay.readActiveOverlay(baseVersion)
  const runningCommit = activeOverlay?.commit || process.env.ONETHY_BUILD_COMMIT || ""

  const targetCommit =
    Number.isFinite(behindCount) && behindCount > 0
      ? originHead
      : runningCommit && localHead !== runningCommit
        ? localHead
        : undefined

  if (!targetCommit) return undefined
  if (activeOverlay?.commit === targetCommit) return undefined

  const changedFiles = runningCommit ? await listChangedFiles(root, runningCommit, targetCommit) : undefined
  const changes = changedFiles
    ? CommitOverlay.classifyChangedFiles(changedFiles)
    : { renderer: true, cli: true, installDeps: false, needsFullInstaller: false }

  return {
    mode: "restart" as const,
    version: `${baseVersion} (${targetCommit.slice(0, 7)})`,
    needsFullInstaller: changes.needsFullInstaller,
  }
}

async function checkGithubRelease(currentVersion: string) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": `OnethyCode-Desktop/${currentVersion}`,
  }
  const releaseRes = await fetch(
    `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`,
    {
      headers,
      signal: AbortSignal.timeout(10_000),
    },
  )

  if (releaseRes.status === 404) {
    const commitRes = await fetch(
      `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/commits/main`,
      {
        headers,
        signal: AbortSignal.timeout(10_000),
      },
    )
    if (!commitRes.ok) {
      throw new Error(`GitHub API returned HTTP ${commitRes.status}`)
    }
    return undefined
  }

  if (!releaseRes.ok) {
    throw new Error(`GitHub Releases API returned HTTP ${releaseRes.status}`)
  }

  const data = (await releaseRes.json()) as {
    tag_name?: string
    html_url?: string
    assets?: Array<{ name?: string; browser_download_url?: string }>
  }
  const tagVersion = CommitOverlay.normalizeBaseVersion(data.tag_name ?? "")
  const cleanCurrent = CommitOverlay.normalizeBaseVersion(currentVersion)
  if (!tagVersion || tagVersion === cleanCurrent) return undefined

  const ext = process.platform === "win32" ? ".exe" : process.platform === "darwin" ? ".dmg" : ".AppImage"
  const assetUrl = data.assets?.find(
    (asset) => typeof asset.name === "string" && asset.name.endsWith(ext) && asset.browser_download_url,
  )?.browser_download_url

  return {
    mode: "external" as const,
    version: tagVersion,
    url: assetUrl ?? data.html_url ?? `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`,
  }
}

function cliPlatformSlug(): string {
  const osName = process.platform === "win32" ? "windows" : process.platform
  return `opencode-${osName}-${process.arch}`
}

async function stageRendererOverlay(
  root: string,
  bun: string,
  commitDir: string,
  baseVersion: string,
  targetCommit: string,
) {
  const desktopDir = path.join(root, "packages", "desktop")
  await execFileAsync(bun, ["x", "electron-vite", "build"], {
    cwd: desktopDir,
    env: {
      ...process.env,
      OPENCODE_CHANNEL: "prod",
      OPENCODE_VERSION: baseVersion,
      ONETHY_BUILD_COMMIT: targetCommit,
    },
    timeout: 300_000,
    windowsHide: true,
  })

  const builtRenderer = path.join(desktopDir, "out", "renderer")
  if (!existsSync(path.join(builtRenderer, "index.html"))) {
    throw new Error("Build incremental do renderer não gerou out/renderer/index.html")
  }

  const finalDir = path.join(commitDir, "renderer")
  const tempDir = `${finalDir}.${process.pid}.tmp`
  rmSync(tempDir, { recursive: true, force: true })
  cpSync(builtRenderer, tempDir, { recursive: true })
  rmSync(finalDir, { recursive: true, force: true })
  renameSync(tempDir, finalDir)
}

async function stageCliOverlay(
  root: string,
  bun: string,
  commitDir: string,
  baseVersion: string,
  shortCommit: string,
) {
  const cliPkgDir = path.join(root, "packages", "cli")
  const tempBuildDir = path.join(commitDir, `.cli-build.${process.pid}`)
  rmSync(tempBuildDir, { recursive: true, force: true })

  try {
    await execFileAsync(
      bun,
      ["run", "script/build.ts", "--single", "--skip-install", "--skip-web-ui", `--outdir=${tempBuildDir}`],
      {
        cwd: cliPkgDir,
        env: {
          ...process.env,
          OPENCODE_CHANNEL: "latest",
          OPENCODE_VERSION: baseVersion,
        },
        timeout: 300_000,
        windowsHide: true,
      },
    )

    const sourceBinName = process.platform === "win32" ? "opencode.exe" : "opencode"
    const sourceBin = path.join(tempBuildDir, cliPlatformSlug(), "bin", sourceBinName)
    if (!existsSync(sourceBin)) {
      throw new Error(`Build incremental da CLI não encontrou o binário em ${sourceBin}`)
    }

    const finalDir = path.join(commitDir, "cli")
    const tempDir = `${finalDir}.${process.pid}.tmp`
    const targetBinName = process.platform === "win32" ? "opencode-cli.exe" : "opencode-cli"
    rmSync(tempDir, { recursive: true, force: true })
    mkdirSync(tempDir, { recursive: true })
    cpSync(sourceBin, path.join(tempDir, targetBinName))
    writeFileSync(path.join(tempDir, "opencode-cli.version"), `${baseVersion} (OnethyCode ${shortCommit})\n`, "utf8")
    rmSync(finalDir, { recursive: true, force: true })
    renameSync(tempDir, finalDir)
  } finally {
    rmSync(tempBuildDir, { recursive: true, force: true })
  }
}

function retainExistingRendererCommit(baseVersion: string, candidate: string | undefined): string | undefined {
  if (!candidate) return undefined
  const resolved = CommitOverlay.resolveOverlayRenderer(baseVersion)
  if (resolved?.rendererCommit === candidate) return candidate
  return undefined
}

function retainExistingCliCommit(baseVersion: string, candidate: string | undefined): string | undefined {
  if (!candidate) return undefined
  const resolved = CommitOverlay.resolveOverlayCli(baseVersion)
  if (resolved?.cliCommit === candidate) return candidate
  return undefined
}

async function runIncrementalOverlayStage(root: string, currentVersion: string) {
  const baseVersion = CommitOverlay.normalizeBaseVersion(currentVersion) || currentVersion
  const activeOverlay = CommitOverlay.readActiveOverlay(baseVersion)
  const localHeadBefore = await runGit(root, ["rev-parse", "HEAD"])
  const behindRaw = await runGit(root, ["rev-list", "--count", "HEAD..origin/main"])
  const behindCount = Number.parseInt(behindRaw, 10)

  if (Number.isFinite(behindCount) && behindCount > 0) {
    const status = await runGit(root, ["status", "--porcelain"])
    if (status.length > 0) {
      throw new Error(
        "Existem alterações locais não commitadas no repositório OnethyCode. Faça commit ou stash antes de atualizar.",
      )
    }
    await runGit(root, ["pull", "--ff-only", "origin", "main"], 60_000)
  }

  const targetCommit = await runGit(root, ["rev-parse", "HEAD"])
  const shortCommit = targetCommit.slice(0, 7)
  const previousCommit =
    activeOverlay?.commit ||
    process.env.ONETHY_BUILD_COMMIT ||
    (localHeadBefore !== targetCommit ? localHeadBefore : "")

  const diffFiles = previousCommit ? await listChangedFiles(root, previousCommit, targetCommit) : undefined
  const changedFiles = diffFiles ?? []
  const changes = diffFiles
    ? CommitOverlay.classifyChangedFiles(diffFiles)
    : { renderer: true, cli: true, installDeps: false, needsFullInstaller: false }

  const bun = resolveBunBin()
  if (changes.installDeps) {
    await execFileAsync(bun, ["install"], {
      cwd: root,
      timeout: 180_000,
      windowsHide: true,
    })
  }

  const commitDir = CommitOverlay.overlayRootForCommit(targetCommit)
  mkdirSync(commitDir, { recursive: true })

  if (changes.renderer) {
    await stageRendererOverlay(root, bun, commitDir, baseVersion, targetCommit)
  }
  const rendererCommit = changes.renderer
    ? targetCommit
    : retainExistingRendererCommit(baseVersion, activeOverlay?.rendererCommit)

  if (changes.cli) {
    await stageCliOverlay(root, bun, commitDir, baseVersion, shortCommit)
  }
  const cliCommit = changes.cli ? targetCommit : retainExistingCliCommit(baseVersion, activeOverlay?.cliCommit)

  const manifest = {
    commit: targetCommit,
    shortCommit,
    baseVersion,
    createdAt: new Date().toISOString(),
    builtRenderer: changes.renderer,
    builtCli: changes.cli,
    rendererCommit,
    cliCommit,
    needsFullInstaller: changes.needsFullInstaller,
    changedFiles,
  }
  const manifestPath = path.join(commitDir, "manifest.json")
  const manifestTemp = `${manifestPath}.${process.pid}.tmp`
  writeFileSync(manifestTemp, `${JSON.stringify(manifest, null, 2)}\n`, "utf8")
  renameSync(manifestTemp, manifestPath)

  CommitOverlay.writeActiveOverlay({
    commit: targetCommit,
    shortCommit,
    baseVersion,
    updatedAt: manifest.createdAt,
    rendererCommit,
    cliCommit,
    needsFullInstaller: changes.needsFullInstaller,
  })

  const keep = [targetCommit, rendererCommit, cliCommit].filter((value): value is string => Boolean(value))
  CommitOverlay.pruneOldOverlays(keep)

  const customScript = path.join(root, "packages", "cli", "src", "services", "onethy-customizations.mjs")
  if (existsSync(customScript)) {
    await execFileAsync("node", [customScript], {
      cwd: root,
      timeout: 60_000,
      windowsHide: true,
    }).catch(() => undefined)
  }
}

export const make = Effect.fn("Updater.onethyPlatform")(function* (currentVersion: string) {
  const root = resolveOnethyRoot()
  yield* Effect.logInfo("OnethyCode GitHub updater configured", {
    repository: `${GITHUB_OWNER}/${GITHUB_REPO}`,
    root: root ?? "github-releases",
    currentVersion,
  })

  return {
    checkForUpdate: Effect.tryPromise({
      try: async () => {
        if (root) {
          const gitTarget = await checkGitRepository(root, currentVersion)
          if (gitTarget?.needsFullInstaller) {
            const releaseTarget = await checkGithubRelease(currentVersion).catch(() => undefined)
            if (releaseTarget) return releaseTarget
          }
          if (gitTarget) return { mode: gitTarget.mode, version: gitTarget.version }
        }
        return await checkGithubRelease(currentVersion)
      },
      catch: (error) => error,
    }),
    stageUpdate: () =>
      Effect.tryPromise({
        try: async () => {
          if (!root) return
          await runIncrementalOverlayStage(root, currentVersion)
        },
        catch: (error) => error,
      }),
    installAndRestart: Effect.sync(() => {
      app.relaunch()
      app.exit(0)
    }),
    externalInstall: (url: string) =>
      Effect.tryPromise({
        try: () => shell.openExternal(url),
        catch: (error) => error,
      }),
  } satisfies Platform
})
