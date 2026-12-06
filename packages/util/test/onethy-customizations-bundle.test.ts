import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { gzipSync } from "node:zlib"
import { BUNDLE_FILENAME, installFromBundle, packDirectory, readManifest } from "../src/onethy-customizations-bundle.js"

const tempDirs: string[] = []

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("OnethyCustomizationsBundle", () => {
  test("packs nested text and binary files and installs idempotently", async () => {
    const root = await makeTempDir("onethy-bundle-test-")
    const source = path.join(root, "source")
    const target = path.join(root, "target")
    const bundleFile = path.join(root, BUNDLE_FILENAME)

    await mkdir(path.join(source, "skills", "a"), { recursive: true })
    await mkdir(path.join(source, "mcp", "onethy"), { recursive: true })
    await writeFile(path.join(source, "skills", "a", "SKILL.md"), "---\nname: a\n---\nHello\n", "utf8")
    await writeFile(path.join(source, "mcp", "onethy", "local-tools.json"), '{"mcpServers":{}}\n', "utf8")
    const binaryAsset = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x42])
    await writeFile(path.join(source, "skills", "a", "asset.bin"), binaryAsset)

    const packed = await packDirectory({ sourceDir: source, outputFile: bundleFile, version: "2.2.5" })
    expect(packed.fileCount).toBe(3)
    expect(packed.gzipBytes).toBeGreaterThan(0)

    const manifest = await readManifest(bundleFile)
    expect(manifest?.files.find((file) => file.path === "skills/a/asset.bin")?.encoding).toBe("base64")
    expect(manifest?.files.find((file) => file.path === "skills/a/SKILL.md")?.encoding).toBe("utf8")

    const first = await installFromBundle({ bundleFile, targetDir: target, env: {} })
    expect(first).toMatchObject({ skipped: false, installed: 3, existing: 0, rejected: 0 })
    expect(await readFile(path.join(target, "skills", "a", "SKILL.md"), "utf8")).toBe("---\nname: a\n---\nHello\n")
    expect(await readFile(path.join(target, "skills", "a", "asset.bin"))).toEqual(binaryAsset)

    const second = await installFromBundle({ bundleFile, targetDir: target, env: {} })
    expect(second).toMatchObject({ skipped: true, reason: "up-to-date" })
  })

  test("preserves existing user files when bundle updates with new files", async () => {
    const root = await makeTempDir("onethy-bundle-preserve-")
    const source = path.join(root, "source")
    const target = path.join(root, "target")
    const bundleFile = path.join(root, BUNDLE_FILENAME)

    await mkdir(path.join(source, "commands"), { recursive: true })
    await writeFile(path.join(source, "commands", "custom.md"), "original bundle\n", "utf8")
    await packDirectory({ sourceDir: source, outputFile: bundleFile, version: "2.2.5" })
    await installFromBundle({ bundleFile, targetDir: target, env: {} })

    // Simulate user customization
    await writeFile(path.join(target, "commands", "custom.md"), "user edited\n", "utf8")

    // Updated bundle changes custom.md and adds extra.md
    await writeFile(path.join(source, "commands", "custom.md"), "updated bundle\n", "utf8")
    await writeFile(path.join(source, "commands", "extra.md"), "new command\n", "utf8")
    await packDirectory({ sourceDir: source, outputFile: bundleFile, version: "2.2.6" })

    const updated = await installFromBundle({ bundleFile, targetDir: target, env: {} })
    expect(updated).toMatchObject({ skipped: false, installed: 1, existing: 1, rejected: 0 })
    expect(await readFile(path.join(target, "commands", "custom.md"), "utf8")).toBe("user edited\n")
    expect(await readFile(path.join(target, "commands", "extra.md"), "utf8")).toBe("new command\n")
  })

  test("rejects path traversal entries and symlinked ancestor directories", async () => {
    const root = await makeTempDir("onethy-bundle-safety-")
    const target = path.join(root, "target")
    const outside = path.join(root, "outside")
    const bundleFile = path.join(root, BUNDLE_FILENAME)

    await mkdir(target, { recursive: true })
    await mkdir(outside, { recursive: true })

    let symlinkCreated = false
    try {
      await symlink(outside, path.join(target, "linked"), process.platform === "win32" ? "junction" : "dir")
      symlinkCreated = true
    } catch {
      symlinkCreated = false
    }

    const files = [
      { path: "../escape.txt", content: "bad", encoding: "utf8" },
      { path: "linked/inside-link.txt", content: "bad", encoding: "utf8" },
      { path: "agents/safe.md", content: "ok\n", encoding: "utf8" },
    ]
    const payload = gzipSync(
      Buffer.from(
        JSON.stringify({
          format: 1,
          version: "2.2.5",
          fingerprint: "safety-test-fingerprint",
          files,
        }),
        "utf8",
      ),
    )
    await writeFile(bundleFile, payload)

    const result = await installFromBundle({ bundleFile, targetDir: target, env: {} })
    expect(result).toMatchObject({
      skipped: false,
      installed: symlinkCreated ? 1 : 2,
      rejected: symlinkCreated ? 2 : 1,
    })
    expect(await readFile(path.join(target, "agents", "safe.md"), "utf8")).toBe("ok\n")
    await expect(readFile(path.join(root, "escape.txt"), "utf8")).rejects.toThrow()
    if (symlinkCreated) {
      await expect(readFile(path.join(outside, "inside-link.txt"), "utf8")).rejects.toThrow()
    }
  })

  test("honors ONETHY_SKIP_CUSTOMIZATION_SYNC=1 opt-out", async () => {
    const root = await makeTempDir("onethy-bundle-optout-")
    const source = path.join(root, "source")
    const target = path.join(root, "target")
    const bundleFile = path.join(root, BUNDLE_FILENAME)

    await mkdir(source, { recursive: true })
    await writeFile(path.join(source, "sample.md"), "hello\n", "utf8")
    await packDirectory({ sourceDir: source, outputFile: bundleFile, version: "2.2.5" })

    const skipped = await installFromBundle({
      bundleFile,
      targetDir: target,
      env: { ONETHY_SKIP_CUSTOMIZATION_SYNC: "1" },
    })
    expect(skipped).toEqual({ skipped: true, reason: "opt-out" })
    await expect(readFile(path.join(target, "sample.md"), "utf8")).rejects.toThrow()
  })
})
