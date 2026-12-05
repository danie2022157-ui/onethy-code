#!/usr/bin/env bun
import { createHash } from "node:crypto"
import { cp, mkdir, readdir, rename, rm, stat } from "node:fs/promises"
import path from "node:path"

type Channel = "prod" | "beta" | "dev"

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

async function runChecked(cmd: string[], cwd: string, env: NodeJS.ProcessEnv, label: string) {
  console.log(`\n==> ${label}`)
  const proc = Bun.spawn(cmd, {
    cwd,
    env,
    stdout: "inherit",
    stderr: "inherit",
  })
  const code = await proc.exited
  if (code !== 0) throw new Error(`${label} failed with exit code ${code}`)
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
  const root = path.resolve(import.meta.dirname, "..")
  const channel = parseChannel()
  const packOnly = process.argv.includes("--pack-only")
  const skipCli = process.argv.includes("--skip-cli")
  const skipWebUi = process.argv.includes("--skip-web-ui")
  const rootPkg: { readonly version?: string } = await Bun.file(path.join(root, "package.json")).json()
  const version = rootPkg.version ?? "2.2.3"

  const baseEnv = withBunOnPath({
    ...process.env,
    OPENCODE_VERSION: version,
    ONETHY_ACTIVE: "1",
    OMNICODE_ACTIVE: "1",
    OPENCODE_CLI_NAME: "onethy",
  })

  const cliDir = path.join(root, "packages", "cli")
  const desktopDir = path.join(root, "packages", "desktop")
  const desktopOut = path.join(root, "dist", "desktop")
  const installerOut = path.join(root, "dist", "installer")

  if (!packOnly && !skipCli) {
    const cliArgs = [process.execPath, "run", "script/build.ts", "--single", "--skip-install"]
    if (skipWebUi) cliArgs.push("--skip-web-ui")
    await runChecked(
      cliArgs,
      cliDir,
      { ...baseEnv, OPENCODE_CHANNEL: cliChannelFor(channel) },
      `Building OnethyCode CLI (${channel} v${version})`,
    )
  }

  if (!packOnly) {
    await runChecked(
      [process.execPath, "run", "script/build.ts"],
      desktopDir,
      { ...baseEnv, OPENCODE_CHANNEL: channel },
      `Building OnethyCode Desktop (${channel} v${version})`,
    )
  }

  await rm(installerOut, { recursive: true, force: true })
  await mkdir(installerOut, { recursive: true })

  if (process.platform !== "win32") {
    await runChecked(
      [process.execPath, "run", "script/pack.ts"],
      desktopDir,
      { ...baseEnv, OPENCODE_CHANNEL: channel },
      `Packaging OnethyCode Desktop (${channel})`,
    )
    const entries = await readdir(desktopOut, { withFileTypes: true })
    await Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map((entry) => cp(path.join(desktopOut, entry.name), path.join(installerOut, entry.name))),
    )
    console.log(`\n[OK] Production installer artifacts ready in ${installerOut}`)
    return
  }

  const arch = process.arch === "arm64" ? "arm64" : "x64"
  const unpackedApp = path.join(desktopOut, "app")
  if (!packOnly) {
    await runChecked(
      [process.execPath, "run", "script/pack.ts"],
      desktopDir,
      { ...baseEnv, OPENCODE_CHANNEL: channel },
      `Packing OnethyCode Desktop unpacked app (${channel} win-${arch})`,
    )
  }

  const unpackedExe = path.join(unpackedApp, "OnethyCode.exe")
  if (!(await Bun.file(unpackedExe).exists())) {
    throw new Error(`Expected unpacked production app at ${unpackedExe}. Run without --pack-only first.`)
  }

  const stagedApp = path.join(installerOut, ".app-stage")
  await cp(unpackedApp, stagedApp, { recursive: true })

  await runChecked(
    [process.execPath, "run", "script/pack.ts"],
    desktopDir,
    { ...baseEnv, OPENCODE_CHANNEL: channel, OPENCODE_DESKTOP_APP: path.relative(desktopDir, stagedApp) },
    `Packaging standalone NSIS installer (win-${arch})`,
  )

  const rawExe = path.join(desktopOut, `opencode-desktop-win-${arch}.exe`)
  const versionedExe = path.join(installerOut, `OnethyCode-Setup-${version}-win-${arch}.exe`)
  const latestExe = path.join(installerOut, "OnethyCode-Setup.exe")

  await cp(rawExe, versionedExe)
  await cp(rawExe, latestExe)

  // packages/desktop/script/pack.ts clears dist/desktop on every run, so restore the unpacked
  // production app directory alongside the packaged installer.
  await rename(stagedApp, unpackedApp)

  const info = await stat(versionedExe)
  const digest = await sha256(versionedExe)
  const sizeMb = (info.size / (1024 * 1024)).toFixed(2)

  console.log(`\n==========================================================`)
  console.log(`  OnethyCode Production Installer (${channel} v${version})`)
  console.log(`==========================================================`)
  console.log(`  Installer (versioned): ${versionedExe}`)
  console.log(`  Installer (alias):     ${latestExe}`)
  console.log(`  Desktop app (unpacked): ${path.join(unpackedApp, "OnethyCode.exe")}`)
  console.log(`  Bundled CLI:           ${path.join(unpackedApp, "resources", "opencode-cli.exe")}`)
  console.log(`  Size:                  ${sizeMb} MB`)
  console.log(`  SHA-256:               ${digest}`)
}

await main()
