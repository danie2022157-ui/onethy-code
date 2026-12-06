import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { parseSshConfig, parseSshTarget, readSshConfigFile, upsertSshConfigHost } from "../src/services/ssh"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("CLI SSH helpers", () => {
  test("parses SSH targets including aliases, user@host:port, and ssh:// URIs", () => {
    expect(parseSshTarget("vps-prod")).toEqual({ host: "vps-prod", args: [] })
    expect(parseSshTarget("root@23.106.45.2:2222")).toEqual({ host: "root@23.106.45.2", args: ["-p", "2222"] })
    expect(parseSshTarget("ssh://ubuntu@example.com:2200")).toEqual({ host: "ubuntu@example.com", args: ["-p", "2200"] })
    expect(() => parseSshTarget("host whoami")).toThrow()
    expect(() => parseSshTarget("ssh -o RemoteCommand=id host")).toThrow()
  })

  test("parses and writes SSH config hosts", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "onethy-cli-ssh-"))
    tempDirs.push(dir)
    const configFile = path.join(dir, ".ssh", "config")

    await upsertSshConfigHost({
      configFile,
      alias: "my-vps",
      hostName: "23.106.45.2",
      user: "root",
      port: 2222,
      identityFile: "~/.ssh/onethy_vps_deploy",
    })

    const read = await readSshConfigFile(configFile)
    expect(read.exists).toBe(true)
    expect(read.hosts).toEqual([
      {
        alias: "my-vps",
        hostName: "23.106.45.2",
        user: "root",
        port: 2222,
        identityFile: "~/.ssh/onethy_vps_deploy",
        configFile,
      },
    ])

    expect(parseSshConfig("Host *\n  User ignored\n\nHost vps\n  HostName 1.2.3.4\n", configFile)).toEqual([
      { alias: "vps", hostName: "1.2.3.4", configFile },
    ])
  })
})
