#!/usr/bin/env bun
import { createHash } from "node:crypto"
import { cp, mkdir, readdir, rename, rm, stat } from "node:fs/promises"
import path from "node:path"

type Channel = "prod" | "beta" | "dev"

type CliStamp = {
  readonly version: string
  readonly channel: string
  readonly skipWebUi: boolean
  readonly fingerprint: string
}

const CLI_WATCH_PATHS = [
  "packages/cli",
  "packages/core",
  "packages/protocol",
  "packages/schema",
  "packages/server",
  "packages/client",
  "packages/tui",
  "packages/ai",
  "packages/util",
  "packages/plugin",
  "packages/sdk",
  "bun.lock",
]

function parseChannel(): Channel {
  const flag = process.argv.find((arg) => arg.startsWith("--channel="))
  const value = flag?.slice("--channel=".length)

  if (value === undefined || value === "prod") return "prod"

  if (value === "beta" || value === "dev") return value
  throw new Error(`Invalid --channel=${value}. Expected prod, beta, or dev.`)
}

function cliChannelFor(channel: Channel) {
  // packages/script treats "latest" as the non-preview production channel, while
  // packages/desktop recognizes both "prod" and "latest" as production.
  return channel === "prod" ? "latest" : channel
}

function withBunOnPath(env: NodeJS.ProcessEnv) {
  const bunDir = path.dirname(process.execPath)
  const existing = env.PATH ?? env.Path ?? ""
  const combined = existing ? `${bunDir}${path.delimiter}${existing}` : bunDir
  return {
    ...env,
    PATH: combined,
    Path: combined,
  }
}

function formatDuration(ms: number) {
  const totalSeconds = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes === 0) return `${seconds}s`
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`
}

async function runChecked(cmd: string[], cwd: string, env: NodeJS.ProcessEnv, label: string) {
  const startedAt = Date.now()
  console.log(`\n==> ${label}`)
  const proc = Bun.spawn(cmd, {
    cwd,
    env,
    stdout: "inherit",
    stderr: "inherit",
  })
  const code = await proc.exited
  const elapsed = Date.now() - startedAt
  if (code !== 0) throw new Error(`${label} failed with exit code ${code} (${formatDuration(elapsed)})`)
  console.log(`==> Done: ${label} (${formatDuration(elapsed)})`)
  return elapsed
}

async function runGitText(args: string[], cwd: string) {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "ignore",
  })
  const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
  return code === 0 ? text : ""
}

async function computeCliFingerprint(root: string) {
  const hash = createHash("sha256")
  const [tracked, diff, untracked] = await Promise.all([
    runGitText(["ls-files", "-s", "--", ...CLI_WATCH_PATHS], root),
    runGitText(["diff", "HEAD", "--", ...CLI_WATCH_PATHS], root),
    runGitText(["ls-files", "--others", "--exclude-standard", "--", ...CLI_WATCH_PATHS], root),
  ])
  hash.update(tracked)
  hash.update("\0DIFF\0")
  hash.update(diff)
  const extraFiles = untracked
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("packages/cli/dist/") && !line.startsWith("packages/cli/.cache/"))
  for (const rel of extraFiles) {
    const abs = path.join(root, rel)
    const file = Bun.file(abs)
    if (!(await file.exists())) continue
    hash.update(`\0UNTRACKED:${rel}\0`)
    hash.update(new Uint8Array(await file.arrayBuffer()))
  }
  return hash.digest("hex")
}

function cliBinaryPath(cliDistDir: string) {
  const osName = process.platform === "win32" ? "windows" : process.platform
  const archName = process.arch === "arm64" ? "arm64" : "x64"
  const exe = process.platform === "win32" ? "opencode.exe" : "opencode"
  return path.join(cliDistDir, `cli-${osName}-${archName}`, "bin", exe)
}

async function readStamp(stampPath: string): Promise<CliStamp | undefined> {
  const file = Bun.file(stampPath)
  if (!(await file.exists())) return undefined
  return file.json().catch(() => undefined)
}

async function sha256(file: string) {
  const bytes = await Bun.file(file).arrayBuffer()
  return createHash("sha256").update(new Uint8Array(bytes)).digest("hex")
}

/**
 * Builds the production OnethyCode CLI + Electron Desktop bundle and packages a
 * standalone installer in `dist/installer/`.
 */
async function main() {
  const totalStart = Date.now()
  const root = path.resolve(import.meta.dirname, "..")
  const channel = parseChannel()
  const packOnly = process.argv.includes("--pack-only")
  const skipCli = process.argv.includes("--skip-cli")
  const forceCli = process.argv.includes("--force-cli")
  const fastFlag = process.argv.includes("--fast")
  const compactFlag = process.argv.includes("--compact")
  const skipWebUi = process.argv.includes("--skip-web-ui") || fastFlag
  const useFastNsis = !compactFlag && (!process.env.CI || fastFlag)
  const timings: Array<{ label: string; ms: number }> = []

  const rootPkg: { readonly version?: string } = await Bun.file(path.join(root, "package.json")).json()
  const version = rootPkg.version ?? "2.2.3"

  const baseEnv: NodeJS.ProcessEnv = withBunOnPath({
    ...process.env,
    OPENCODE_VERSION: version,
    ONETHY_ACTIVE: "1",
    OMNICODE_ACTIVE: "1",
    OPENCODE_CLI_NAME: "onethy",
    OPENCODE_NSIS_FAST: useFastNsis ? "1" : "0",
    OPENCODE_SKIP_REBUILD: compactFlag ? "0" : "1",
    OPENCODE_FAST_BUILD: compactFlag ? "0" : "1",
    OPENCODE_INSTALLER_COMPRESSION: compactFlag
      ? "normal"
      : (process.env.OPENCODE_INSTALLER_COMPRESSION ?? "normal"),
  })

  const cliDir = path.join(root, "packages", "cli")
  const cliDistDir = path.join(cliDir, "dist")
  const cliStampPath = path.join(cliDistDir, ".onethy-cli-stamp.json")
  const cliBin = cliBinaryPath(cliDistDir)
  const desktopDir = path.join(root, "packages", "desktop")
  const desktopOut = path.join(root, "dist", "desktop")
  const installerOut = path.join(root, "dist", "installer")

  if (!packOnly && !skipCli) {
    const cliChannel = cliChannelFor(channel)
    const fingerprint = await computeCliFingerprint(root)
    const existingStamp = forceCli ? undefined : await readStamp(cliStampPath)
    const canReuseCli =
      !forceCli &&
      existingStamp?.version === version &&
      existingStamp.channel === cliChannel &&
      existingStamp.skipWebUi === skipWebUi &&
      existingStamp.fingerprint === fingerprint &&
      (await Bun.file(cliBin).exists())

    if (canReuseCli) {
      console.log(`\n==> Reusing cached OnethyCode CLI (${channel} v${version}; no backend/CLI changes)`)
    }
    if (!canReuseCli) {
      const cliArgs = [process.execPath, "run", "script/build.ts", "--single", "--skip-install"]
      if (skipWebUi) cliArgs.push("--skip-web-ui")
      const ms = await runChecked(
        cliArgs,
        cliDir,
        { ...baseEnv, OPENCODE_CHANNEL: cliChannel },
        `Building OnethyCode CLI (${channel} v${version})`,
      )
      timings.push({ label: "CLI", ms })
      await mkdir(cliDistDir, { recursive: true })
      await Bun.write(
        cliStampPath,
        JSON.stringify({ version, channel: cliChannel, skipWebUi, fingerprint } satisfies CliStamp, null, 2),
      )
    }
  }

  if (!packOnly) {
    const ms = await runChecked(
      [process.execPath, "run", "script/build.ts"],
      desktopDir,
      { ...baseEnv, OPENCODE_CHANNEL: channel },
      `Building OnethyCode Desktop (${channel} v${version})`,
    )
    timings.push({ label: "Desktop", ms })
  }

  await rm(installerOut, { recursive: true, force: true })
  await mkdir(installerOut, { recursive: true })

  if (process.platform !== "win32") {
    const ms = await runChecked(
      [process.execPath, "run", "script/pack.ts"],
      desktopDir,
      { ...baseEnv, OPENCODE_CHANNEL: channel },
      `Packaging OnethyCode Desktop (${channel})`,
    )
    timings.push({ label: "Package", ms })
    const entries = await readdir(desktopOut, { withFileTypes: true })
    await Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map((entry) => cp(path.join(desktopOut, entry.name), path.join(installerOut, entry.name))),
    )
    console.log(`\n[OK] Production installer artifacts ready in ${installerOut} (${formatDuration(Date.now() - totalStart)})`)
    return
  }

  const arch = process.arch === "arm64" ? "arm64" : "x64"
  const unpackedApp = path.join(desktopOut, "app")
  const rawExe = path.join(desktopOut, `opencode-desktop-win-${arch}.exe`)
  const versionedExe = path.join(installerOut, `OnethyCode-Setup-${version}-win-${arch}.exe`)
  const latestExe = path.join(installerOut, "OnethyCode-Setup.exe")

  if (!packOnly) {
    const ms = await runChecked(
      [process.execPath, "run", "script/pack.ts"],
      desktopDir,
      { ...baseEnv, OPENCODE_CHANNEL: channel, OPENCODE_WINDOWS_COMBINED: "1" },
      `Packing Desktop + NSIS installer in single pass (${channel} win-${arch})`,
    )
    timings.push({ label: "Package+NSIS", ms })
    await cp(rawExe, versionedExe)
    await cp(rawExe, latestExe)
  }

  if (packOnly) {
    const unpackedExe = path.join(unpackedApp, "OnethyCode.exe")
    if (!(await Bun.file(unpackedExe).exists())) {
      throw new Error(`Expected unpacked production app at ${unpackedExe}. Run without --pack-only first.`)
    }
    const stagedApp = path.join(installerOut, ".app-stage")
    await cp(unpackedApp, stagedApp, { recursive: true })
    const ms = await runChecked(
      [process.execPath, "run", "script/pack.ts"],
      desktopDir,
      { ...baseEnv, OPENCODE_CHANNEL: channel, OPENCODE_DESKTOP_APP: path.relative(desktopDir, stagedApp) },
      `Packaging standalone NSIS installer (win-${arch})`,
    )
    timings.push({ label: "NSIS", ms })
    await cp(rawExe, versionedExe)
    await cp(rawExe, latestExe)
    await rename(stagedApp, unpackedApp)
  }

  const info = await stat(versionedExe)
  const digest = await sha256(versionedExe)
  const sizeMb = (info.size / (1024 * 1024)).toFixed(2)
  const totalElapsed = formatDuration(Date.now() - totalStart)

  console.log(`\n==========================================================`)
  console.log(`  OnethyCode Production Installer (${channel} v${version})`)
  console.log(`==========================================================`)
  console.log(`  Mode:                  ${fastFlag ? "fast" : compactFlag ? "compact (LZMA)" : "balanced-fast (ZIP)"}`)
  console.log(`  Installer (versioned): ${versionedExe}`)
  console.log(`  Installer (alias):     ${latestExe}`)
  console.log(`  Desktop app (unpacked): ${path.join(unpackedApp, "OnethyCode.exe")}`)
  console.log(`  Bundled CLI:           ${path.join(unpackedApp, "resources", "opencode-cli.exe")}`)
  console.log(`  Size:                  ${sizeMb} MB`)
  console.log(`  SHA-256:               ${digest}`)
  if (timings.length > 0) {
    console.log(`  Timings:               ${timings.map((t) => `${t.label}=${formatDuration(t.ms)}`).join(", ")}`)
  }
  console.log(`  Total time:            ${totalElapsed}`)
}

await main()
