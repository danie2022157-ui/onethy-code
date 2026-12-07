interface ImportMetaEnv {
  readonly OPENCODE_CHANNEL: string
  readonly OPENCODE_VERSION?: string
  readonly ONETHY_BUILD_COMMIT?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
