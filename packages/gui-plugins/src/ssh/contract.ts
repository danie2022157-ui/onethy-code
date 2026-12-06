import { Schema } from "effect"
import { Ipc } from "@opencode/plugin/gui"

export const SshConfig = Schema.Struct({
  id: Schema.String,
  target: Schema.String,
  name: Schema.String,
  configFile: Schema.optional(Schema.String),
})

export type SshConfig = typeof SshConfig.Type

export const SshConfigHost = Schema.Struct({
  alias: Schema.String,
  hostName: Schema.optional(Schema.String),
  user: Schema.optional(Schema.String),
  port: Schema.optional(Schema.Number),
  identityFile: Schema.optional(Schema.String),
  proxyJump: Schema.optional(Schema.String),
  configFile: Schema.String,
})

export type SshConfigHost = typeof SshConfigHost.Type

export const SshConfigHostInput = Schema.Struct({
  configFile: Schema.optional(Schema.String),
  alias: Schema.String,
  hostName: Schema.String,
  user: Schema.optional(Schema.String),
  port: Schema.optional(Schema.Number),
  identityFile: Schema.optional(Schema.String),
  proxyJump: Schema.optional(Schema.String),
})

export const SshConfigList = Schema.Struct({
  configFile: Schema.String,
  defaultConfigFile: Schema.String,
  hosts: Schema.Array(SshConfigHost),
  exists: Schema.Boolean,
  error: Schema.optional(Schema.String),
})

export type SshConfigList = typeof SshConfigList.Type

export const SshHttp = Schema.Struct({ url: Schema.String, password: Schema.String })

export type SshHttp = typeof SshHttp.Type

export const SshStage = Schema.Literals([
  "disconnected",
  "connecting",
  "checking",
  "downloading",
  "uploading",
  "starting",
  "ready",
  "authentication",
  "incompatible",
  "failed",
])

export const SshPrompt = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  confirm: Schema.Boolean,
})

export const SshItem = Schema.Struct({
  config: SshConfig,
  saved: Schema.Boolean,
  destination: Schema.optional(Schema.String),
  stage: SshStage,
  http: Schema.optional(SshHttp),
  prompt: Schema.optional(SshPrompt),
  authenticatingElsewhere: Schema.optional(Schema.Boolean),
  detail: Schema.String,
  error: Schema.optional(
    Schema.Literals([
      "connection",
      "input",
      "platform",
      "version",
      "install",
      "service",
      "host-key",
      "ssh-missing",
      "unpublished",
    ]),
  ),
})

export type SshItem = typeof SshItem.Type

/** `revision` grows with every push, so a caller can wait for the state that follows its request. */
export const SshState = Schema.Struct({
  servers: Schema.Array(SshItem),
  revision: Schema.Number,
  hiddenHosts: Schema.optional(Schema.Array(Schema.String)),
})

export type SshState = typeof SshState.Type

export const SshStart = Schema.Struct({
  id: Schema.String,
  target: Schema.String,
  name: Schema.String,
  configFile: Schema.optional(Schema.String),
  replace: Schema.optional(Schema.Boolean),
  background: Schema.optional(Schema.Boolean),
})

export type SshStart = typeof SshStart.Type

const Id = Schema.Struct({ id: Schema.String })

/** SSH connections, owned by the main process. Prompts reach only the window that started the attempt. */
export const Ssh = Ipc.define({
  id: "ssh",
  state: SshState,
  methods: {
    /** Resolves with the state revision that includes the admitted attempt. */
    start: { input: SshStart, output: Schema.Number },
    resolve: { input: Id, output: Schema.NullOr(SshHttp) },
    respond: { input: Schema.Struct({ id: Schema.String, prompt: Schema.String, value: Schema.String }) },
    cancel: { input: Id },
    forget: { input: Id },
    stopRemote: { input: Id },
    listConfig: { input: Schema.Struct({ configFile: Schema.optional(Schema.String) }), output: SshConfigList },
    saveConfigHost: {
      input: SshConfigHostInput,
      output: Schema.Struct({ ok: Schema.Boolean, configFile: Schema.optional(Schema.String), error: Schema.optional(Schema.String) }),
    },
    chooseConfigFile: { input: Schema.Struct({}), output: Schema.NullOr(Schema.String) },
    setHiddenHosts: { input: Schema.Struct({ keys: Schema.Array(Schema.String) }), output: Schema.Array(Schema.String) },
  },
})
