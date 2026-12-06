#!/usr/bin/env bun
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { OnethyCustomizationsBundle } from "@opencode/util/onethy-customizations-bundle"
import { resolveChannel, type Channel } from "./utils"

function parseTargetChannel(): Channel {
  const arg = process.argv.find((value) => !value.startsWith("-") && (value === "prod" || value === "beta" || value === "dev"))
  if (arg === "prod" || arg === "beta" || arg === "dev") return arg
  return resolveChannel()
}

async function resolveVersion(root: string): Promise<string> {
  if (process.env.OPENCODE_VERSION) return process.env.OPENCODE_VERSION
  const pkg: { readonly version?: string } = await Bun.file(path.join(root, "package.json")).json()
  return pkg.version ?? "0.0.0"
}

async function main() {
  const channel = parseTargetChannel()
  const force = process.argv.includes("--force")

  if (process.env.ONETHY_SKIP_CUSTOMIZATION_SYNC === "1") {
    console.log("Skipping OnethyCode customizations bundle (ONETHY_SKIP_CUSTOMIZATION_SYNC=1)")
    return
  }

  const desktopDir = path.resolve(import.meta.dir, "..")
  const rootDir = path.resolve(desktopDir, "../..")
  const version = await resolveVersion(rootDir)
  const outputFile = path.resolve(desktopDir, "resources", OnethyCustomizationsBundle.BUNDLE_FILENAME)

  if (!force) {
    const existing = await OnethyCustomizationsBundle.readManifest(outputFile)
    if (existing && existing.version === version && existing.files.length > 0) {
      console.log(
        `Reusing staged customizations bundle v${version} (${existing.files.length} files, ${existing.fingerprint.slice(0, 12)})`,
      )
      return
    }
  }

  const stagingDir = await mkdtemp(path.join(tmpdir(), "onethy-customizations-stage-"))
  try {
    const { syncOnethyCustomizations } = await import("../../cli/src/services/onethy-customizations.mjs")
    const syncReport = await syncOnethyCustomizations({
      global: true,
      globalDir: stagingDir,
      sourceDir: process.env.ONETHY_CUSTOMIZATION_SOURCE_DIR || undefined,
      install: true,
    })

    const packed = await OnethyCustomizationsBundle.packDirectory({
      sourceDir: stagingDir,
      outputFile,
      version,
    })

    const sizeMb = (packed.gzipBytes / (1024 * 1024)).toFixed(2)
    console.log(
      `Staged OnethyCode customizations bundle v${version}: ${packed.fileCount} files (sync installed=${syncReport.installed}, rejected=${syncReport.rejected}), ${sizeMb} MB gzip, sha=${packed.fingerprint.slice(0, 12)}`,
    )
  } catch (error) {
    if (channel === "prod") throw error
    console.warn(
      "Unable to stage OnethyCode customizations bundle for non-prod build:",
      error instanceof Error ? error.message : String(error),
    )
  } finally {
    await rm(stagingDir, { recursive: true, force: true })
  }
}

await main()
