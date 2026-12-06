#!/usr/bin/env bun
import { createHash } from "node:crypto"
import { cp, mkdir, rm, stat } from "node:fs/promises"
import path from "node:path"

const root = path.resolve(import.meta.dirname, "..")
const cliDir = path.join(root, "packages", "cli")
const outRoot = path.join(root, "dist", "ssh-server")
const rootPkg = (await Bun.file(path.join(root, "package.json")).json()) as { version?: string }
const version = rootPkg.version ?? "2.2.4"

const allFlag = process.argv.includes("--all")
const skipInstall = process.argv.includes("--skip-install")
const skipWebUi = process.argv.includes("--skip-web-ui")
const targetFlag = process.argv.find((arg) => arg.startsWith("--target="))?.slice("--target=".length)
const targets = allFlag
  ? ["linux-x64-baseline", "linux-arm64"]
  : [targetFlag ?? "linux-x64-baseline"]

async function sha256(filePath: string) {
  const hash = createHash("sha256")
  const stream = Bun.file(filePath).stream()
  for await (const chunk of stream) hash.update(chunk)
  return hash.digest("hex")
}

async function runChecked(cmd: string[], cwd: string, env: NodeJS.ProcessEnv, label: string) {
  console.log(`\n==> ${label}`)
  const proc = Bun.spawn(cmd, { cwd, env, stdout: "inherit", stderr: "inherit" })
  const code = await proc.exited
  if (code !== 0) throw new Error(`${label} failed with exit code ${code}`)
}

await mkdir(outRoot, { recursive: true })

for (const [index, target] of targets.entries()) {
  const buildDir = path.join(outRoot, ".build", target)
  const stageDir = path.join(outRoot, ".stage", target)
  const packageDir = path.join(stageDir, "package")
  const binDir = path.join(packageDir, "bin")
  const builtBinary = path.join(buildDir, `cli-${target}`, "bin", "opencode")
  const builtPkgJson = path.join(buildDir, `cli-${target}`, "package.json")
  const archivePath = path.join(outRoot, `onethy-server-${target}.tar.gz`)

  await rm(stageDir, { recursive: true, force: true })
  await mkdir(binDir, { recursive: true })

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    OPENCODE_CHANNEL: process.env.OPENCODE_CHANNEL ?? "latest",
    OPENCODE_VERSION: process.env.OPENCODE_VERSION ?? version,
    OPENCODE_TARGET: target,
  }

  const args = [
    process.execPath,
    "run",
    "script/build.ts",
    `--outdir=${buildDir}`,
    ...(skipInstall || index > 0 ? ["--skip-install"] : []),
    ...(skipWebUi ? ["--skip-web-ui"] : []),
  ]

  await runChecked(args, cliDir, env, `Building remote SSH server (${target})`)

  if (!(await Bun.file(builtBinary).exists())) {
    throw new Error(`Expected built binary at ${builtBinary}`)
  }

  await cp(builtBinary, path.join(binDir, "opencode"))
  if (await Bun.file(builtPkgJson).exists()) {
    await cp(builtPkgJson, path.join(packageDir, "package.json"))
  }

  await rm(archivePath, { force: true })
  await runChecked(
    ["tar", "-czf", archivePath, "-C", stageDir, "package"],
    root,
    process.env,
    `Packaging ${path.basename(archivePath)}`,
  )

  await rm(stageDir, { recursive: true, force: true })
  await rm(buildDir, { recursive: true, force: true })

  const info = await stat(archivePath)
  const digest = await sha256(archivePath)
  const sizeMb = (info.size / (1024 * 1024)).toFixed(2)
  console.log(`\n[OK] SSH Server Archive: ${archivePath}`)
  console.log(`     Size:    ${sizeMb} MB`)
  console.log(`     SHA-256: ${digest}`)
}

await rm(path.join(outRoot, ".build"), { recursive: true, force: true })
await rm(path.join(outRoot, ".stage"), { recursive: true, force: true })
