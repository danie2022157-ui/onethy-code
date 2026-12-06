import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { parseSshConfig, readSshConfigFile, removeSshConfigHost, upsertSshConfigHost } from "./ssh-config"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("SSH config parser and writer", () => {
  test("parses concrete Host aliases while ignoring wildcard patterns and comments", () => {
    const text = `
# Global defaults
Host *
  ServerAliveInterval 60

Host vps-prod
  HostName 23.106.45.2
  User deploy # inline comment
  Port=2222
  IdentityFile ~/.ssh/onethy_vps_deploy
  ProxyJump bastion.example.com

Host staging *.internal
  HostName 10.0.0.12
  User ubuntu
`

    expect(parseSshConfig(text, "/home/user/.ssh/config")).toEqual([
      {
        alias: "vps-prod",
        hostName: "23.106.45.2",
        user: "deploy",
        port: 2222,
        identityFile: "~/.ssh/onethy_vps_deploy",
        proxyJump: "bastion.example.com",
        configFile: "/home/user/.ssh/config",
      },
      {
        alias: "staging",
        hostName: "10.0.0.12",
        user: "ubuntu",
        configFile: "/home/user/.ssh/config",
      },
    ])
  })

  test("creates, updates, reads, and removes hosts in an ssh config file", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "onethy-ssh-config-"))
    tempDirs.push(dir)
    const file = path.join(dir, ".ssh", "config")

    const empty = await readSshConfigFile(file)
    expect(empty.exists).toBe(false)
    expect(empty.hosts).toEqual([])

    await upsertSshConfigHost({
      configFile: file,
      alias: "my-vps",
      hostName: "23.106.45.2",
      user: "root",
      port: 22,
      identityFile: "~/.ssh/onethy_vps_deploy",
    })

    await upsertSshConfigHost({
      configFile: file,
      alias: "gpu-box",
      hostName: "10.20.30.40",
      user: "ubuntu",
      port: 2222,
    })

    await upsertSshConfigHost({
      configFile: file,
      alias: "my-vps",
      hostName: "23.106.45.99",
      user: "deploy",
      port: 2200,
    })

    const loaded = await readSshConfigFile(file)
    expect(loaded.exists).toBe(true)
    expect(loaded.hosts).toEqual([
      {
        alias: "my-vps",
        hostName: "23.106.45.99",
        user: "deploy",
        port: 2200,
        configFile: file,
      },
      {
        alias: "gpu-box",
        hostName: "10.20.30.40",
        user: "ubuntu",
        port: 2222,
        configFile: file,
      },
    ])

    await removeSshConfigHost(file, "my-vps")
    const afterRemove = await readFile(file, "utf8")
    expect(afterRemove).not.toContain("my-vps")
    expect(afterRemove).toContain("Host gpu-box")
  })
})
