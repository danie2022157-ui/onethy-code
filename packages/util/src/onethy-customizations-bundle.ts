import { createHash, randomUUID } from "node:crypto"
import type { Stats } from "node:fs"
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { OmniCode } from "./omnicode.js"

export const BUNDLE_FILENAME = "onethy-customizations.json.gz"
export const STAMP_FILENAME = ".onethy-bundle-stamp.json"

export interface BundleFile {
  readonly path: string
  readonly content: string
  readonly encoding: "utf8" | "base64"
}

export interface BundleManifest {
  readonly format: 1
  readonly version: string
  readonly fingerprint: string
  readonly files: readonly BundleFile[]
}

export interface PackResult {
  readonly outputFile: string
  readonly version: string
  readonly fingerprint: string
  readonly fileCount: number
  readonly rawBytes: number
  readonly gzipBytes: number
}

export type InstallResult =
  | {
      readonly skipped: true
      readonly reason: "opt-out" | "missing-bundle" | "up-to-date"
      readonly target?: string
      readonly version?: string
      readonly fingerprint?: string
    }
  | {
      readonly skipped: false
      readonly target: string
      readonly version: string
      readonly fingerprint: string
      readonly installed: number
      readonly existing: number
      readonly rejected: number
    }

interface BundleStamp {
  readonly format: 1
  readonly version: string
  readonly fingerprint: string
  readonly installed: number
  readonly existing: number
  readonly rejected: number
  readonly syncedAt: string
}

const IGNORED_DIRS = new Set([".git", "node_modules"])

export async function packDirectory(options: {
  readonly sourceDir: string
  readonly outputFile: string
  readonly version: string
}): Promise<PackResult> {
  const sourceRoot = path.resolve(options.sourceDir)
  const outputFile = path.resolve(options.outputFile)
  const relPaths = (await collectFiles(sourceRoot, sourceRoot)).toSorted((a, b) => a.localeCompare(b))
  const hash = createHash("sha256")
  hash.update(`format:1\0version:${options.version}\0`)

  const files: BundleFile[] = []
  for (const rel of relPaths) {
    if (rel === STAMP_FILENAME) continue
    const abs = path.join(sourceRoot, ...rel.split("/"))
    const raw = await readFile(abs)
    const encoded = encodeContent(raw)
    hash.update(`file:${rel}\0${encoded.encoding}\0`)
    hash.update(raw)
    hash.update("\0")
    files.push({
      path: rel,
      content: encoded.content,
      encoding: encoded.encoding,
    })
  }

  const fingerprint = hash.digest("hex")
  const manifest: BundleManifest = {
    format: 1,
    version: options.version,
    fingerprint,
    files,
  }
  const rawBuffer = Buffer.from(JSON.stringify(manifest), "utf8")
  const gzipBuffer = gzipSync(rawBuffer, { level: 9 })

  await atomicWriteBuffer(outputFile, gzipBuffer)

  return {
    outputFile,
    version: options.version,
    fingerprint,
    fileCount: files.length,
    rawBytes: rawBuffer.byteLength,
    gzipBytes: gzipBuffer.byteLength,
  }
}

export async function readManifest(bundleFile: string): Promise<BundleManifest | undefined> {
  const meta = await statNoFollow(path.resolve(bundleFile))
  if (!meta || meta.isSymbolicLink() || !meta.isFile()) return undefined

  const raw = await readFile(bundleFile).catch(() => undefined)
  if (!raw) return undefined

  try {
    const json = gunzipSync(raw).toString("utf8")
    const parsed: unknown = JSON.parse(json)
    return parseManifest(parsed)
  } catch {
    return undefined
  }
}

export async function installFromBundle(options: {
  readonly bundleFile: string
  readonly targetDir?: string
  readonly env?: Readonly<Record<string, string | undefined>>
}): Promise<InstallResult> {
  const env = options.env ?? process.env
  if (env.ONETHY_SKIP_CUSTOMIZATION_SYNC === "1") {
    return { skipped: true, reason: "opt-out" }
  }

  const bundlePath = path.resolve(options.bundleFile)
  const manifest = await readManifest(bundlePath)
  if (!manifest) {
    return { skipped: true, reason: "missing-bundle" }
  }

  const destination = path.resolve(
    options.targetDir ??
      OmniCode.paths({
        platform: process.platform,
        home: homedir(),
        env,
      }).config,
  )

  const stampPath = path.join(destination, STAMP_FILENAME)
  const existingStamp = await readStamp(stampPath)
  if (existingStamp?.fingerprint === manifest.fingerprint) {
    return {
      skipped: true,
      reason: "up-to-date",
      target: destination,
      version: manifest.version,
      fingerprint: manifest.fingerprint,
    }
  }

  const counts = {
    installed: 0,
    existing: 0,
    rejected: 0,
  }

  for (const entry of manifest.files) {
    const out = resolveSafeTarget(destination, entry.path)
    if (!out || !(await safeAncestors(destination, out))) {
      counts.rejected += 1
      continue
    }

    const targetMeta = await statNoFollow(out)
    if (targetMeta) {
      if (targetMeta.isSymbolicLink() || !targetMeta.isFile()) {
        counts.rejected += 1
        continue
      }
      counts.existing += 1
      continue
    }

    await mkdir(path.dirname(out), { recursive: true })
    const bytes = decodeContent(entry)
    const status = await writeExclusive(out, bytes)
    if (status === "written") counts.installed += 1
    if (status === "existing") counts.existing += 1
  }

  const stampMeta = await statNoFollow(stampPath)
  const canWriteStamp =
    (!stampMeta || (!stampMeta.isSymbolicLink() && stampMeta.isFile())) && (await safeAncestors(destination, stampPath))

  if (canWriteStamp) {
    const stamp: BundleStamp = {
      format: 1,
      version: manifest.version,
      fingerprint: manifest.fingerprint,
      installed: counts.installed,
      existing: counts.existing,
      rejected: counts.rejected,
      syncedAt: new Date().toISOString(),
    }
    await atomicWriteBuffer(stampPath, Buffer.from(JSON.stringify(stamp, null, 2) + "\n", "utf8"))
  }

  return {
    skipped: false,
    target: destination,
    version: manifest.version,
    fingerprint: manifest.fingerprint,
    installed: counts.installed,
    existing: counts.existing,
    rejected: counts.rejected,
  }
}

async function collectFiles(root: string, directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const collected: string[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue
      const nested = await collectFiles(root, full)
      collected.push(...nested)
      continue
    }
    if (entry.isFile()) {
      const rel = path.relative(root, full).split(path.sep).join("/")
      collected.push(rel)
    }
  }
  return collected
}

function encodeContent(raw: Buffer): { readonly content: string; readonly encoding: "utf8" | "base64" } {
  if (raw.includes(0)) {
    return { content: raw.toString("base64"), encoding: "base64" }
  }
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(raw)
    return { content: decoded, encoding: "utf8" }
  } catch {
    return { content: raw.toString("base64"), encoding: "base64" }
  }
}

function decodeContent(entry: BundleFile): Buffer {
  return entry.encoding === "base64" ? Buffer.from(entry.content, "base64") : Buffer.from(entry.content, "utf8")
}

function parseManifest(input: unknown): BundleManifest | undefined {
  if (!isRecord(input)) return undefined
  if (input.format !== 1) return undefined
  if (typeof input.version !== "string" || input.version.length === 0) return undefined
  if (typeof input.fingerprint !== "string" || input.fingerprint.length === 0) return undefined
  if (!Array.isArray(input.files)) return undefined

  const files: BundleFile[] = []
  for (const item of input.files) {
    if (!isRecord(item)) return undefined
    if (typeof item.path !== "string" || typeof item.content !== "string") return undefined
    if (item.encoding !== "utf8" && item.encoding !== "base64") return undefined
    files.push({
      path: item.path,
      content: item.content,
      encoding: item.encoding,
    })
  }

  return {
    format: 1,
    version: input.version,
    fingerprint: input.fingerprint,
    files,
  }
}

async function readStamp(stampPath: string): Promise<BundleStamp | undefined> {
  const meta = await statNoFollow(stampPath)
  if (!meta || meta.isSymbolicLink() || !meta.isFile()) return undefined

  const raw = await readFile(stampPath, "utf8").catch(() => undefined)
  if (!raw) return undefined

  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return undefined
    if (parsed.format !== 1) return undefined
    if (typeof parsed.fingerprint !== "string" || parsed.fingerprint.length === 0) return undefined
    if (typeof parsed.version !== "string") return undefined
    return {
      format: 1,
      version: parsed.version,
      fingerprint: parsed.fingerprint,
      installed: typeof parsed.installed === "number" ? parsed.installed : 0,
      existing: typeof parsed.existing === "number" ? parsed.existing : 0,
      rejected: typeof parsed.rejected === "number" ? parsed.rejected : 0,
      syncedAt: typeof parsed.syncedAt === "string" ? parsed.syncedAt : "",
    }
  } catch {
    return undefined
  }
}

function resolveSafeTarget(destination: string, entryPath: string): string | undefined {
  if (!entryPath || entryPath.startsWith("/") || entryPath.includes("\\") || entryPath.includes(":")) {
    return undefined
  }
  const segments = entryPath.split("/")
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return undefined
  }
  const resolved = path.resolve(destination, ...segments)
  const rel = path.relative(destination, resolved)
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return undefined
  }
  return resolved
}

async function safeAncestors(destination: string, out: string): Promise<boolean> {
  const parent = path.dirname(out)
  const relParent = path.relative(destination, parent)
  const segments = relParent ? relParent.split(path.sep).filter(Boolean) : []
  const chain = [destination]
  for (const segment of segments) {
    chain.push(path.join(chain[chain.length - 1], segment))
  }

  for (const candidate of chain) {
    const meta = await statNoFollow(candidate)
    if (!meta) continue
    if (meta.isSymbolicLink() || !meta.isDirectory()) return false
  }
  return true
}

async function statNoFollow(target: string): Promise<Stats | undefined> {
  try {
    return await lstat(target)
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return undefined
    throw error
  }
}

async function writeExclusive(target: string, bytes: Buffer): Promise<"written" | "existing"> {
  try {
    await writeFile(target, bytes, { flag: "wx" })
    return "written"
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") return "existing"
    throw error
  }
}

async function atomicWriteBuffer(target: string, bytes: Buffer): Promise<void> {
  const dir = path.dirname(target)
  await mkdir(dir, { recursive: true })
  const temp = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, bytes, { flag: "wx" })
    await rename(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error
}

export * as OnethyCustomizationsBundle from "./onethy-customizations-bundle.js"
