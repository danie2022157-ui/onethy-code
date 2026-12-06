import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { Divider } from "@opencode/ui/divider"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Loader } from "@opencode/ui/loader"
import { TextInput } from "@opencode/ui/text-input"
import { createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { createKeyed, usePlugin } from "@opencode/plugin/gui"
import type { SshConfig, SshConfigHost, SshItem } from "./contract"
import { isSshConnecting, sshName } from "./name"
import type { SshController } from "./state"

export { default as css } from "./ssh.css?inline"

export function DialogSsh(props: {
  ssh: SshController
  config?: SshConfig
  connect?: boolean
  promptOnly?: boolean
  /** Runs with the server id once it connects (or when picking a ready host). */
  onOpenProject?: (id: string) => void
  onConnected?: () => void
}) {
  const dialog = useDialog()
  const plugin = usePlugin()
  const ssh = props.ssh
  const openProject = props.onOpenProject
  let cancelButton: HTMLButtonElement | undefined

  const [state, setState] = createStore({
    activeId: props.config?.id ?? crypto.randomUUID(),
    target: props.config?.target ?? "",
    name: props.config?.name ?? "",
    configFile: props.config?.configFile,
    started: !!props.promptOnly,
    starts: 0,
    complete: false,
    showAddForm: false,
    showDetails: false,
    savingHost: false,
    saveError: undefined as string | undefined,
    formAlias: "",
    formHostName: "",
    formUser: "",
    formPort: "22",
    formIdentityFile: "",
    formProxyJump: "",
  })

  const t = (key: string, fallback: string, params?: Record<string, string>) => {
    const value = params ? plugin.t(key, params) : plugin.t(key)

    return value === key ? fallback : value
  }

  const [configList, { refetch: refetchConfig }] = createResource(
    () => (props.promptOnly ? undefined : (state.configFile ?? "")),
    async (file) => (await ssh.listConfig?.(file || undefined)) ?? null,
  )

  const item = createMemo(() => ssh.item(state.activeId))

  const error = createMemo(() => {
    if (ssh.error(state.activeId)) return plugin.t("common.requestFailed")
    const code = item()?.error

    return code ? plugin.t(`error.${code}`) : undefined
  })

  const busy = createMemo(
    () =>
      ssh.submitting(state.activeId) ||
      (state.started && !ssh.error(state.activeId) && isSshConnecting(item()?.stage ?? "connecting")),
  )

  const stageLabel = createMemo(() => {
    const stage = item()?.stage

    if (!stage || stage === "connecting") return t("stage.connecting", "Connecting over SSH…")

    if (stage === "checking") return t("stage.checking", "Checking remote host…")

    if (stage === "downloading") return t("stage.downloading", "Downloading OnethyCode server…")

    if (stage === "uploading") return t("stage.uploading", "Uploading server to host…")

    if (stage === "starting") return t("stage.starting", "Starting remote server…")

    return t("stage.connecting", "Connecting over SSH…")
  })

  const prompt = createMemo<SshItem["prompt"]>((previous) => item()?.prompt ?? (busy() ? previous : undefined))
  const challenge = createMemo(on([prompt, () => prompt()?.id], () => ({})))

  const prompted = createMemo(
    (previous: { readonly starts: number; readonly value: boolean }) => {
      const shown = !!prompt()

      return previous.starts === state.starts
        ? { starts: state.starts, value: previous.value || shown }
        : { starts: state.starts, value: shown }
    },
    { starts: 0, value: !!props.promptOnly },
  )

  const [typed, setTyped] = createSignal({ challenge: challenge(), value: "" })

  const response = () => {
    const current = typed()

    return current.challenge === challenge() ? current.value : ""
  }

  const waiting = () => busy() || ssh.answered(state.activeId)

  const hiddenSet = createMemo(() => new Set(ssh.hiddenHosts?.() ?? []))

  const recentServers = createMemo(() =>
    (ssh.items?.() ?? []).filter((entry) => entry.saved),
  )

  const visibleConfigHosts = createMemo(() => {
    const hosts = configList()?.hosts ?? []
    const hidden = hiddenSet()

    return hosts.filter((host) => !hidden.has(`${host.configFile}::${host.alias}`))
  })

  const configDisplayPath = createMemo(() => {
    const data = configList()

    if (!data) return state.configFile ?? "~/.ssh/config"

    return data.configFile
  })

  const isDefaultConfig = createMemo(() => {
    const data = configList()

    if (!data) return !state.configFile

    return data.configFile === data.defaultConfigFile
  })

  const connectWith = (input: { id?: string; target: string; name?: string; configFile?: string; replace?: boolean }) => {
    const trimmed = input.target.trim()

    if (busy() || !trimmed) return
    const nextId = input.id ?? state.activeId
    const existing = ssh.item(nextId)

    if (existing?.stage === "ready" && !input.replace) {
      setState({ activeId: nextId, complete: true })
      dialog.close()

      if (openProject) queueMicrotask(() => openProject(nextId))

      if (props.onConnected) queueMicrotask(props.onConnected)

      return
    }

    setState({
      activeId: nextId,
      target: trimmed,
      name: input.name ?? state.name,
      configFile: input.configFile ?? state.configFile,
      started: true,
      starts: state.starts + 1,
      showDetails: false,
    })

    ssh.connect(
      {
        id: nextId,
        target: trimmed,
        name: (input.name ?? state.name).trim(),
        ...(input.configFile ?? state.configFile ? { configFile: input.configFile ?? state.configFile } : {}),
      },
      { dialog: true, replace: input.replace },
    )
  }

  const start = (replace = false) => connectWith({ target: state.target, name: state.name, replace })

  const respond = () => {
    const current = item()?.prompt

    if (!current || waiting() || (!current.confirm && !response())) return
    ssh.respond(state.activeId, current.id, current.confirm ? "yes" : response())
  }

  const chooseConfigFile = async () => {
    const picked = await ssh.chooseConfigFile?.()

    if (!picked) return
    setState("configFile", picked)
  }

  const hideConfigHost = async (host: SshConfigHost) => {
    const key = `${host.configFile}::${host.alias}`
    const next = [...new Set([...(ssh.hiddenHosts?.() ?? []), key])]
    await ssh.setHiddenHosts?.(next)
  }

  const saveConfigHost = async () => {
    if (state.savingHost) return
    setState({ savingHost: true, saveError: undefined })
    const portNum = Number(state.formPort.trim() || "22")
    const result = await ssh.saveConfigHost?.({
      configFile: state.configFile,
      alias: state.formAlias,
      hostName: state.formHostName,
      user: state.formUser.trim() || undefined,
      port: Number.isInteger(portNum) ? portNum : undefined,
      identityFile: state.formIdentityFile.trim() || undefined,
      proxyJump: state.formProxyJump.trim() || undefined,
    })

    if (!result?.ok) {
      setState({ savingHost: false, saveError: result?.error ?? plugin.t("common.requestFailed") })

      return
    }

    const alias = state.formAlias.trim()
    setState({
      savingHost: false,
      showAddForm: false,
      saveError: undefined,
      target: alias,
      name: alias,
      formAlias: "",
      formHostName: "",
      formUser: "",
      formPort: "22",
      formIdentityFile: "",
      formProxyJump: "",
    })
    await refetchConfig()
  }

  createKeyed(
    () => (prompt()?.confirm ? challenge() : undefined),
    () => queueMicrotask(() => cancelButton?.focus()),
  )

  createKeyed(
    () => state.started && item()?.stage === "ready" && !ssh.submitting(state.activeId) && !state.complete,
    () => {
      setState("complete", true)
      dialog.close()

      if (openProject) queueMicrotask(() => openProject(state.activeId))

      if (props.onConnected) queueMicrotask(props.onConnected)
    },
  )

  createKeyed(
    () => props.config,
    (config) => {
      setState({
        activeId: config.id,
        target: config.target,
        name: config.name,
        configFile: config.configFile,
      })
    },
  )

  onMount(() => {
    if (props.connect) start()
  })

  onCleanup(() => {
    if (state.started && !state.complete) ssh.cancel(state.activeId)
  })

  const keyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.isComposing) return
    event.preventDefault()

    if (prompt()) return
    start(item()?.stage === "incompatible")
  }

  const showPickerLists = () =>
    !props.promptOnly && !props.connect && item()?.stage !== "incompatible" && !prompted().value

  return (
    <Dialog fit class="settings-server-dialog">
      <DialogHeader hideClose={true}>
        <DialogTitle>
          {prompted().value || props.config
            ? plugin.t("connectTo", { host: sshName(state) })
            : t("add", "Open SSH Host")}
        </DialogTitle>
      </DialogHeader>
      <Divider />
      <DialogBody class="flex w-full min-w-0 flex-1 flex-col px-4 pt-3 pb-2">
        <div class="flex w-full min-w-0 flex-col gap-4">
          <Show when={!props.promptOnly && item()?.stage !== "incompatible" && (!prompted().value || (!!error() && !prompt()))}>
            <div class="flex flex-col gap-1.5">
              <Show when={!props.config}>
                <p class="text-[12px] leading-relaxed text-v2-text-text-muted">
                  {t(
                    "subtitle",
                    "Enter [user@]host[:port], or pick a host from your SSH config. Then create the project in its window.",
                  )}
                </p>
              </Show>
              <label class="settings-server-dialog-label" for="ssh-target">
                {plugin.t("target")}
              </label>
              <div class="flex items-center gap-2">
                <TextInput
                  id="ssh-target"
                  type="text"
                  appearance="large"
                  class="!w-full flex-1"
                  dir="ltr"
                  value={state.target}
                  autofocus
                  placeholder={plugin.t("placeholder")}
                  spellcheck={false}
                  autocomplete="off"
                  disabled={busy() || !!prompt()}
                  invalid={!!error()}
                  onInput={(event) => setState("target", event.currentTarget.value)}
                  onKeyDown={keyDown}
                />
                <Show when={showPickerLists()}>
                  <Button
                    variant="contrast"
                    disabled={busy() || !state.target.trim()}
                    onClick={() => start(item()?.stage === "incompatible")}
                  >
                    {busy() ? <Loader class="size-3.5" /> : plugin.t("connect")}
                  </Button>
                </Show>
              </div>
            </div>
          </Show>

          <Show when={busy() && !prompt()}>
            <div class="flex items-center gap-2 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-02 px-3 py-2 text-[12px] text-v2-text-text-base">
              <Loader class="size-3.5 shrink-0" />
              <span class="truncate">{stageLabel()}</span>
            </div>
          </Show>

          <Show when={item()?.stage === "incompatible"}>
            <div class="flex w-full min-w-0 flex-col gap-2" role="status" aria-live="polite">
              <span class="text-14-medium text-v2-text-text-base">{plugin.t("stage.incompatible")}</span>
              <span class="text-13-regular text-v2-text-text-muted">{plugin.t("error.version")}</span>
            </div>
          </Show>

          <Show when={prompt()} keyed>
            {(currentPrompt) => (
              <div class="flex w-full min-w-0 flex-col gap-2">
                <pre id="ssh-prompt" class="ssh-prompt" dir="auto">
                  {currentPrompt.text}
                </pre>
                <Show when={!currentPrompt.confirm}>
                  <TextInput
                    id="ssh-response"
                    aria-labelledby="ssh-prompt"
                    ref={(element) =>
                      queueMicrotask(() => {
                        if (element.isConnected) element.focus()
                      })
                    }
                    type="password"
                    appearance="large"
                    class="!w-full self-stretch"
                    autofocus
                    value={response()}
                    autocomplete="off"
                    spellcheck={false}
                    disabled={waiting()}
                    onInput={(event) => setTyped({ challenge: challenge(), value: event.currentTarget.value })}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.isComposing) {
                        event.preventDefault()
                        respond()
                      }
                    }}
                  />
                </Show>
              </div>
            )}
          </Show>

          <Show when={item()?.stage !== "incompatible" && error()}>
            {(errorText) => (
              <div class="flex flex-col gap-1.5 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-02 p-2.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="settings-server-dialog-error" role="alert">
                    {errorText()}
                  </span>
                  <Show when={item()?.detail}>
                    <button
                      type="button"
                      class="shrink-0 text-[11px] font-medium text-v2-text-text-muted underline hover:text-v2-text-text-base"
                      onClick={() => setState("showDetails", !state.showDetails)}
                    >
                      {state.showDetails ? t("details.hide", "Hide Details") : t("details.show", "Show Details")}
                    </button>
                  </Show>
                </div>
                <Show when={state.showDetails && item()?.detail}>
                  <pre class="max-h-32 overflow-auto rounded bg-v2-background-bg-base p-2 font-mono text-[11px] whitespace-pre-wrap text-v2-text-text-muted select-text">
                    {item()?.detail}
                  </pre>
                </Show>
              </div>
            )}
          </Show>

          <Show when={showPickerLists()}>
            <div class="flex flex-col gap-3">
              {/* SSH Config bar */}
              <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-02 px-2.5 py-1.5">
                <div class="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px]">
                  <span class="shrink-0 font-medium text-v2-text-text-muted">{t("config.label", "SSH config:")}</span>
                  <span class="truncate font-mono text-v2-text-text-base" title={configDisplayPath()}>
                    {isDefaultConfig() ? "~/.ssh/config" : configDisplayPath()}
                  </span>
                  <Show when={isDefaultConfig()}>
                    <span class="shrink-0 text-v2-text-text-faint">{t("config.defaultTag", "(default)")}</span>
                  </Show>
                </div>
                <div class="flex shrink-0 items-center gap-1">
                  <Show when={ssh.chooseConfigFile}>
                    <Button size="small" variant="ghost-muted" onClick={() => void chooseConfigFile()}>
                      {t("config.chooseFile", "Choose File…")}
                    </Button>
                  </Show>
                  <Show when={ssh.saveConfigHost}>
                    <Button
                      size="small"
                      variant={state.showAddForm ? "neutral" : "ghost-muted"}
                      onClick={() => setState("showAddForm", !state.showAddForm)}
                    >
                      {t("config.addHost", "Add to SSH config")}
                    </Button>
                  </Show>
                </div>
              </div>

              {/* Inline Add to ~/.ssh/config form */}
              <Show when={state.showAddForm}>
                <div class="flex flex-col gap-2.5 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-02 p-3">
                  <div class="grid grid-cols-2 gap-2">
                    <div class="flex flex-col gap-1">
                      <label class="text-[11px] font-medium text-v2-text-text-muted">{t("config.alias", "Host alias")}</label>
                      <TextInput
                        type="text"
                        placeholder="vps-prod"
                        value={state.formAlias}
                        onInput={(e) => setState("formAlias", e.currentTarget.value)}
                      />
                    </div>
                    <div class="flex flex-col gap-1">
                      <label class="text-[11px] font-medium text-v2-text-text-muted">{t("config.hostName", "Host / IP")}</label>
                      <TextInput
                        type="text"
                        placeholder="23.106.45.2"
                        value={state.formHostName}
                        onInput={(e) => setState("formHostName", e.currentTarget.value)}
                      />
                    </div>
                    <div class="flex flex-col gap-1">
                      <label class="text-[11px] font-medium text-v2-text-text-muted">{t("config.user", "User")}</label>
                      <TextInput
                        type="text"
                        placeholder="root"
                        value={state.formUser}
                        onInput={(e) => setState("formUser", e.currentTarget.value)}
                      />
                    </div>
                    <div class="flex flex-col gap-1">
                      <label class="text-[11px] font-medium text-v2-text-text-muted">{t("config.port", "Port")}</label>
                      <TextInput
                        type="text"
                        placeholder="22"
                        value={state.formPort}
                        onInput={(e) => setState("formPort", e.currentTarget.value)}
                      />
                    </div>
                    <div class="flex flex-col gap-1">
                      <label class="text-[11px] font-medium text-v2-text-text-muted">
                        {t("config.identityFile", "Identity file (optional)")}
                      </label>
                      <TextInput
                        type="text"
                        placeholder="~/.ssh/id_ed25519"
                        value={state.formIdentityFile}
                        onInput={(e) => setState("formIdentityFile", e.currentTarget.value)}
                      />
                    </div>
                    <div class="flex flex-col gap-1">
                      <label class="text-[11px] font-medium text-v2-text-text-muted">
                        {t("config.proxyJump", "ProxyJump (optional)")}
                      </label>
                      <TextInput
                        type="text"
                        placeholder="bastion"
                        value={state.formProxyJump}
                        onInput={(e) => setState("formProxyJump", e.currentTarget.value)}
                      />
                    </div>
                  </div>
                  <Show when={state.saveError}>
                    <span class="settings-server-dialog-error">{state.saveError}</span>
                  </Show>
                  <div class="flex justify-end gap-2">
                    <Button size="small" variant="ghost-muted" onClick={() => setState("showAddForm", false)}>
                      {plugin.t("common.cancel")}
                    </Button>
                    <Button
                      size="small"
                      variant="contrast"
                      disabled={state.savingHost || !state.formAlias.trim() || !state.formHostName.trim()}
                      onClick={() => void saveConfigHost()}
                    >
                      {t("config.saveHost", "Save host")}
                    </Button>
                  </div>
                </div>
              </Show>

              {/* Recent SSH Hosts */}
              <Show when={recentServers().length > 0}>
                <div class="flex flex-col gap-1">
                  <span class="px-1 text-[11px] font-semibold uppercase tracking-[0.04em] text-v2-text-text-muted">
                    {t("section.recent", "Recent")}
                  </span>
                  <div class="flex max-h-36 flex-col gap-0.5 overflow-y-auto">
                    <For each={recentServers()}>
                      {(entry) => (
                        <div class="ssh-host-row">
                          <button
                            type="button"
                            class="flex min-w-0 flex-1 items-center gap-2 text-left"
                            disabled={busy()}
                            onClick={() =>
                              connectWith({
                                id: entry.config.id,
                                target: entry.config.target,
                                name: entry.config.name,
                                configFile: entry.config.configFile,
                              })
                            }
                          >
                            <span
                              class="size-2 shrink-0 rounded-full"
                              classList={{
                                "bg-emerald-500": entry.stage === "ready",
                                "bg-amber-400 animate-pulse": isSshConnecting(entry.stage),
                                "bg-red-500": entry.stage === "failed" || entry.stage === "incompatible",
                                "bg-v2-text-text-faint": entry.stage === "disconnected" || entry.stage === "authentication",
                              }}
                            />
                            <span class="truncate text-[13px] font-medium text-v2-text-text-base">
                              {sshName(entry.config)}
                            </span>
                            <span class="truncate font-mono text-[11px] text-v2-text-text-faint">
                              {entry.destination ?? entry.config.target}
                            </span>
                          </button>
                          <div class="ssh-host-row-actions flex shrink-0 items-center gap-1">
                            <Show when={entry.stage === "ready" && ssh.stopRemote}>
                              <Button
                                size="small"
                                variant="ghost-muted"
                                onClick={(e: MouseEvent) => {
                                  e.stopPropagation()
                                  void ssh.stopRemote?.(entry.config.id)
                                }}
                              >
                                {t("menu.stopRemote", "Stop SSH Server")}
                              </Button>
                            </Show>
                            <Show when={ssh.forget}>
                              <IconButton
                                size="small"
                                variant="ghost-muted"
                                icon={<Icon name="close-small" />}
                                aria-label={t("menu.removeRecent", "Remove from Recent")}
                                onClick={(e: MouseEvent) => {
                                  e.stopPropagation()
                                  void ssh.forget?.(entry.config.id)
                                }}
                              />
                            </Show>
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>

              {/* Hosts parsed from ~/.ssh/config */}
              <div class="flex flex-col gap-1">
                <div class="flex items-center justify-between px-1">
                  <span class="text-[11px] font-semibold uppercase tracking-[0.04em] text-v2-text-text-muted">
                    {t("section.config", "SSH Config")}
                  </span>
                </div>
                <Show
                  when={visibleConfigHosts().length > 0}
                  fallback={
                    <div class="rounded-md border border-dashed border-v2-border-border-muted px-3 py-3 text-[12px] text-v2-text-text-faint">
                      {configList()?.error ?? t("config.empty", "No hosts in ~/.ssh/config yet. Type one above.")}
                    </div>
                  }
                >
                  <div class="flex max-h-44 flex-col gap-0.5 overflow-y-auto">
                    <For each={visibleConfigHosts()}>
                      {(host) => {
                        const meta = [
                          host.user ? `${host.user}@${host.hostName ?? host.alias}` : host.hostName,
                          host.port && host.port !== 22 ? `:${host.port}` : "",
                        ]
                          .filter(Boolean)
                          .join("")
                        const existingRecent = () =>
                          recentServers().find(
                            (entry) =>
                              entry.config.target === host.alias &&
                              (entry.config.configFile ?? configList()?.defaultConfigFile) === host.configFile,
                          )

                        return (
                          <div class="ssh-host-row">
                            <button
                              type="button"
                              class="flex min-w-0 flex-1 items-center gap-2 text-left"
                              disabled={busy()}
                              onClick={() => {
                                const match = existingRecent()
                                connectWith({
                                  id: match?.config.id ?? crypto.randomUUID(),
                                  target: host.alias,
                                  name: host.alias,
                                  configFile: isDefaultConfig() ? undefined : host.configFile,
                                })
                              }}
                            >
                              <span class="truncate text-[13px] font-medium text-v2-text-text-base">{host.alias}</span>
                              <Show when={meta}>
                                <span class="truncate font-mono text-[11px] text-v2-text-text-faint">{meta}</span>
                              </Show>
                              <Show when={host.identityFile}>
                                <span class="hidden truncate font-mono text-[10.5px] text-v2-text-text-faint sm:inline">
                                  ({host.identityFile})
                                </span>
                              </Show>
                            </button>
                            <div class="ssh-host-row-actions flex shrink-0 items-center gap-1">
                              <IconButton
                                size="small"
                                variant="ghost-muted"
                                icon={<Icon name="close-small" />}
                                aria-label={t("menu.hideHost", "Hide from this list")}
                                onClick={(e: MouseEvent) => {
                                  e.stopPropagation()
                                  void hideConfigHost(host)
                                }}
                              />
                            </div>
                          </div>
                        )
                      }}
                    </For>
                  </div>
                </Show>
              </div>
            </div>
          </Show>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button
          ref={(element: HTMLButtonElement) => {
            cancelButton = element
          }}
          variant="neutral"
          onClick={() => dialog.close()}
        >
          {plugin.t("common.cancel")}
        </Button>
        <Show
          when={prompt()}
          fallback={
            <Show when={!showPickerLists()}>
              <Button
                variant="contrast"
                disabled={busy() || !state.target.trim()}
                onClick={() => start(item()?.stage === "incompatible")}
              >
                {busy()
                  ? stageLabel()
                  : item()?.stage === "incompatible"
                    ? plugin.t("update")
                    : props.config
                      ? plugin.t("connect")
                      : plugin.t("form.add")}
              </Button>
            </Show>
          }
        >
          {(currentPrompt) => (
            <Button variant="contrast" disabled={waiting() || (!currentPrompt().confirm && !response())} onClick={respond}>
              {waiting() ? stageLabel() : plugin.t(currentPrompt().confirm ? "trust" : "continue")}
            </Button>
          )}
        </Show>
      </DialogFooter>
    </Dialog>
  )
}
