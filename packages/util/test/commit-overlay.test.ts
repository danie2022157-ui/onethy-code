import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { CommitOverlay } from "../src/commit-overlay.js"

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe("CommitOverlay", () => {
  test("updatesRootDir honors override and platform conventions", () => {
    const customDir = path.join(tmpdir(), "custom-updates")
    expect(
      CommitOverlay.updatesRootDir({
        env: { ONETHY_UPDATES_DIR: customDir },
        platform: "win32",
        homeDir: "/home/user",
      }),
    ).toBe(path.resolve(customDir))

    expect(
      CommitOverlay.updatesRootDir({
        env: { LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" },
        platform: "win32",
        homeDir: "C:\\Users\\Alice",
      }),
    ).toBe(path.join("C:\\Users\\Alice\\AppData\\Local", "omnicode", "updates"))

    expect(
      CommitOverlay.updatesRootDir({
        env: {},
        platform: "darwin",
        homeDir: "/Users/alice",
      }),
    ).toBe(path.join("/Users/alice", "Library", "Application Support", "omnicode", "updates"))

    expect(
      CommitOverlay.updatesRootDir({
        env: { XDG_DATA_HOME: "/xdg/data" },
        platform: "linux",
        homeDir: "/home/alice",
      }),
    ).toBe(path.join("/xdg/data", "omnicode", "updates"))
  })

  test("resolveCheckoutFromConfig reads valid onethy-config.json and rejects invalid checkouts", () => {
    const sandbox = makeTempDir("onethy-config-")
    const checkout = path.join(sandbox, "repo")
    const configPath = path.join(sandbox, "onethy-config.json")

    mkdirSync(path.join(checkout, ".git"), { recursive: true })
    mkdirSync(path.join(checkout, "packages", "tui"), { recursive: true })
    writeFileSync(configPath, JSON.stringify({ checkout }), "utf8")

    expect(CommitOverlay.resolveCheckoutFromConfig({ env: { ONETHY_CONFIG_PATH: configPath } })).toBe(checkout)

    const missingGit = path.join(sandbox, "not-a-repo")
    mkdirSync(path.join(missingGit, "packages", "tui"), { recursive: true })
    writeFileSync(configPath, JSON.stringify({ checkout: missingGit }), "utf8")
    expect(CommitOverlay.resolveCheckoutFromConfig({ env: { ONETHY_CONFIG_PATH: configPath } })).toBeUndefined()

    writeFileSync(configPath, "{ invalid json", "utf8")
    expect(CommitOverlay.resolveCheckoutFromConfig({ env: { ONETHY_CONFIG_PATH: configPath } })).toBeUndefined()
  })

  test("classifyChangedFiles distinguishes renderer, cli, shared, main/installer, deps, and docs", () => {
    expect(CommitOverlay.classifyChangedFiles(["packages/app/src/composer/composer.tsx"])).toEqual({
      renderer: true,
      cli: false,
      installDeps: false,
      needsFullInstaller: false,
    })

    expect(CommitOverlay.classifyChangedFiles(["packages/core/src/session/index.ts"])).toEqual({
      renderer: false,
      cli: true,
      installDeps: false,
      needsFullInstaller: false,
    })

    expect(CommitOverlay.classifyChangedFiles(["packages/protocol/src/groups/memory.ts"])).toEqual({
      renderer: true,
      cli: true,
      installDeps: false,
      needsFullInstaller: false,
    })

    expect(CommitOverlay.classifyChangedFiles(["packages/desktop/src/main/windows/scheme.ts"])).toEqual({
      renderer: false,
      cli: false,
      installDeps: false,
      needsFullInstaller: true,
    })

    expect(CommitOverlay.classifyChangedFiles(["package.json", "bun.lock"])).toEqual({
      renderer: false,
      cli: false,
      installDeps: true,
      needsFullInstaller: false,
    })

    expect(CommitOverlay.classifyChangedFiles(["packages/app/package.json"])).toEqual({
      renderer: true,
      cli: false,
      installDeps: true,
      needsFullInstaller: false,
    })

    expect(
      CommitOverlay.classifyChangedFiles([
        "README.md",
        "docs/updater.md",
        "packages/app/src/settings/model.test.ts",
        "packages/ui/src/button.stories.tsx",
      ]),
    ).toEqual({
      renderer: false,
      cli: false,
      installDeps: false,
      needsFullInstaller: false,
    })
  })

  test("write, read, resolve, carry forward, fallback, and prune overlays safely", () => {
    const updatesDir = makeTempDir("onethy-updates-")
    const env = { ONETHY_UPDATES_DIR: updatesDir }
    const commit1 = "1111111111111111111111111111111111111111"
    const commit2 = "2222222222222222222222222222222222222222"
    const commit3 = "3333333333333333333333333333333333333333"
    const commit4 = "4444444444444444444444444444444444444444"

    const rendererDir1 = path.join(updatesDir, commit1, "renderer")
    mkdirSync(rendererDir1, { recursive: true })
    writeFileSync(path.join(rendererDir1, "index.html"), "<html>overlay</html>", "utf8")

    const cliDir2 = path.join(updatesDir, commit2, "cli")
    mkdirSync(cliDir2, { recursive: true })
    writeFileSync(path.join(cliDir2, "opencode-cli.exe"), "MZ-fake-cli", "utf8")
    writeFileSync(path.join(cliDir2, "opencode-cli.version"), "2.2.8 (OnethyCode 2222222)\n", "utf8")

    CommitOverlay.writeActiveOverlay(
      {
        commit: commit2,
        shortCommit: "2222222",
        baseVersion: "2.2.8",
        updatedAt: new Date().toISOString(),
        rendererCommit: commit1,
        cliCommit: commit2,
      },
      { env },
    )

    const resolvedRenderer = CommitOverlay.resolveOverlayRenderer("2.2.8", { env })
    expect(resolvedRenderer).toEqual({
      root: rendererDir1,
      commit: commit2,
      shortCommit: "2222222",
      rendererCommit: commit1,
    })

    const resolvedCli = CommitOverlay.resolveOverlayCli("v2.2.8 (old)", { env, platform: "win32" })
    expect(resolvedCli).toEqual({
      binary: path.join(cliDir2, "opencode-cli.exe"),
      versionFile: path.join(cliDir2, "opencode-cli.version"),
      commit: commit2,
      shortCommit: "2222222",
      cliCommit: commit2,
    })

    // Version bump invalidates older overlays.
    expect(CommitOverlay.readActiveOverlay("2.2.9", { env })).toBeUndefined()
    expect(CommitOverlay.resolveOverlayRenderer("2.2.9", { env })).toBeUndefined()
    expect(CommitOverlay.resolveOverlayCli("2.2.9", { env, platform: "win32" })).toBeUndefined()

    // Explicit disable env bypasses overlays.
    expect(
      CommitOverlay.resolveOverlayRenderer("2.2.8", { env: { ...env, ONETHY_DISABLE_OVERLAY: "1" } }),
    ).toBeUndefined()

    // Empty files fail safety validation and fall back to bundled.
    writeFileSync(path.join(cliDir2, "opencode-cli.exe"), "", "utf8")
    expect(CommitOverlay.resolveOverlayCli("2.2.8", { env, platform: "win32" })).toBeUndefined()

    // Stale directory pruning keeps active/protected commits and maxKeep newest extras.
    const dir3 = path.join(updatesDir, commit3)
    const dir4 = path.join(updatesDir, commit4)
    mkdirSync(dir3, { recursive: true })
    mkdirSync(dir4, { recursive: true })
    utimesSync(dir3, new Date(1_700_000_000_000), new Date(1_700_000_000_000))
    utimesSync(dir4, new Date(1_700_000_100_000), new Date(1_700_000_100_000))

    const removed = CommitOverlay.pruneOldOverlays([commit2, commit1], { env, maxKeep: 1 })
    expect(removed).toEqual([commit3])
    expect(existsSync(dir4)).toBe(true)
    expect(existsSync(dir3)).toBe(false)
    expect(existsSync(path.join(updatesDir, commit1))).toBe(true)
    expect(existsSync(path.join(updatesDir, commit2))).toBe(true)

    // Corrupt current.json safely falls back to undefined.
    writeFileSync(path.join(updatesDir, "current.json"), "{broken", "utf8")
    expect(CommitOverlay.readActiveOverlay("2.2.8", { env })).toBeUndefined()
    expect(readFileSync(path.join(updatesDir, "current.json"), "utf8")).toBe("{broken")
  })
})
