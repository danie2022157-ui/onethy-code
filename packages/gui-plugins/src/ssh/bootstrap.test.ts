import { expect, test } from "bun:test"
import { binaryPath, parseRegistration } from "./bootstrap"
import { RemoteCli } from "./remote-cli"

test("ignores stopped services and registrations that do not match the healthy endpoint", () => {
  const registration = { url: "http://127.0.0.1:1234", password: "secret", version: "2.0.0", pid: 42 }
  const frame = `OPENCODE_SSH_REGISTRATION_BEGIN\n${JSON.stringify(registration)}\nOPENCODE_SSH_REGISTRATION_END\n`
  expect(parseRegistration(`OPENCODE_SSH_STATUS=stopped\n${frame}`)).toBeUndefined()
  expect(parseRegistration(`OPENCODE_SSH_STATUS=http://127.0.0.1:9999\n${frame}`)).toBeUndefined()
  expect(
    parseRegistration(
      `OPENCODE_SSH_STATUS=${registration.url}\nOPENCODE_SSH_REGISTRATION_BEGIN\ninvalid\nOPENCODE_SSH_REGISTRATION_END\n`,
    ),
  ).toBeUndefined()
})

test("rejects unsafe versions and platforms in remote installation paths", () => {
  expect(() => binaryPath('2.0.0"; whoami')).toThrow()
  expect(RemoteCli.archiveUrl("linux-x64-baseline-musl", "2.2.4")).toBe(
    "https://github.com/danie2022157-ui/onethy-code/releases/download/v2.2.4/onethy-server-linux-x64-baseline-musl.tar.gz",
  )
  expect(RemoteCli.archiveUrl("linux-x64-baseline", "2.2.4", { latest: true })).toBe(
    "https://github.com/danie2022157-ui/onethy-code/releases/latest/download/onethy-server-linux-x64-baseline.tar.gz",
  )
  expect(RemoteCli.parseVersion("2.2.4 (OnethyCode a57cf04)\n")).toBe("2.2.4")
  expect(RemoteCli.parseVersion("opencode v2.0.0\n")).toBe("2.0.0")
  expect(() => RemoteCli.installScript({ version: '2.0.0"; whoami', source: { type: "installer" } })).toThrow()
  expect(() => RemoteCli.archiveUrl("linux-x64;whoami", "2.0.0")).toThrow()
})
