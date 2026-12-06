/// <reference path="./env.d.ts" />

// Load the complete preload contract before App's optional browser bridge declaration.
import {
  AppBaseProviders,
  AppInterface,
  currentRoute,
  PlatformProvider,
  preloadRoute,
  ServerConnection,
  useCommand,
  useCurrentRoute,
  usePluginServers,
  useTabs,
  useLanguage,
  type LayoutRoute,
} from "@opencode/app/desktop"
import { Button } from "@opencode/ui/button"
import { useTheme } from "@opencode/ui/theme/context"
import type { BaseRouterProps } from "@solidjs/router"
import { createEffect, createMemo, createResource, ErrorBoundary, For, lazy, onCleanup, onMount, Show, Suspense } from "solid-js"
import { createStore } from "solid-js/store"
import type { ElectronAPI } from "./api-types"
import { DesktopFirstLaunchOnboarding } from "./onboarding"
import { createDesktopPlatform } from "./platform"
import { bindDesktopMenu } from "./platform/menu"
import { createSidecarResolver, initializationData, sidecarHttp } from "./startup/initialization"
import { preloadStoredLocale } from "./startup/locale"
import { LoadingSplash } from "./startup/splash"
import { getLastActiveUrl } from "./window/route-storage"
import { DesktopMemoryRouter } from "./window/router"

const MigrationStatus = lazy(() => import("./migration-status").then((module) => ({ default: module.MigrationStatus })))

export function DesktopApp(props: { api: ElectronAPI; version: string }) {
  const windowState = { id: props.api.getWindowID(), version: props.version }
  const initialUrl = getLastActiveUrl(windowState.id)
  const url = new URL(initialUrl, "http://localhost")
  const route = currentRoute(url.pathname, url.search)

  const [startup, setStartup] = createStore({
    ready: false,
    visible: true,
    themeReady: false,
    onboardingReady: false,
    drawingReady: false,
    onboardingAttempt: 1,
    route,
  })

  // The window was created with the answers the shell gate needs; only a fresh install, which has no
  // onboarding decision yet, asks over IPC and waits for the port.
  const bootstrap = props.api.getWindowBootstrap()

  const [firstLaunch, { refetch: retryFirstLaunch }] = createResource(() =>
    bootstrap.firstLaunchPending !== undefined
      ? Promise.resolve(bootstrap.firstLaunchPending)
      : props.api.isFirstLaunchOnboardingPending(),
  )

  const platform = createDesktopPlatform(props.api, windowState)
  let reconnectSidecar = false
  const [sidecar, { mutate: setSidecar, refetch: retrySidecar }] = createResource(() =>
    reconnectSidecar ? props.api.reconnectService() : props.api.awaitInitialization(),
  )

  const [locale] = createResource(() => preloadStoredLocale(platform))

  const [initialRoute] = createResource(
    () => !firstLaunch.loading && (firstLaunch() && initialUrl === "/" ? "/new-session" : initialUrl),
    preloadRoute,
  )

  const router = (routerProps: BaseRouterProps) => <DesktopMemoryRouter {...routerProps} windowID={windowState.id} />

  const readyToReveal = () =>
    startup.ready &&
    (!import.meta.env.OPENCODE_TEST_ONBOARDING || firstLaunch.state !== "ready" || !firstLaunch() || initialUrl !== "/" || startup.drawingReady)

  const startupError = () => firstLaunch.error ?? sidecar.error

  const retryStartup = () => {
    if (sidecar.error) reconnectSidecar = true
    void Promise.all([retryFirstLaunch(), retrySidecar()]).catch(() => undefined)
    setStartup("onboardingAttempt", (value) => value + 1)
  }

  // Reveal only after the theme and the first-launch splash choice are both resolved.
  createEffect(() => {
    if (!startup.themeReady || firstLaunch.loading || startupError()) return
    void props.api.themeReady()
  })

  function ReadyApp() {
    const pluginServers = usePluginServers()
    const remote = bootstrap.remote
    const ready = createMemo(() =>
      remote?.kind === "ssh"
        ? !firstLaunch.loading && !locale.loading && pluginServers.ready()
        : !firstLaunch.loading && !sidecar.loading && !locale.loading && pluginServers.ready(),
    )

    const servers = createMemo(() => {
      if (remote?.kind === "ssh") {
        const match = pluginServers.list().find((item) => ServerConnection.key(item) === remote.serverKey)

        if (match) return [match]

        const placeholder: ServerConnection.Plugin = {
          type: "plugin",
          key: remote.serverKey,
          plugin: "ssh",
          displayName: remote.hostLabel,
          label: "SSH",
          http: { url: "http://127.0.0.1:0" },
          state: "stopped",
          connecting: true,
          authenticationRequired: false,
          managed: true,
        }

        return [placeholder]
      }

      const data = initializationData(sidecar)
      const list: ServerConnection.Any[] = []

      if (data) {
        list.push({
          type: "sidecar",
          variant: "base",
          http: sidecarHttp(data),
          reconnect: createSidecarResolver({ api: props.api, current: sidecar, update: setSidecar }),
        })
      }

      list.push(...pluginServers.list().filter((item) => item.plugin !== "ssh"))

      return list
    })

    return (
      <Show when={ready()}>
        <AppInterface servers={servers()} router={router}>
          <DesktopStartupReady
            routeReady={!initialRoute.loading && startup.onboardingReady}
            onReady={() => setStartup("ready", true)}
            onRoute={(route) => setStartup("route", route)}
          />
          <ErrorBoundary
            fallback={(error, reset) => {
              setStartup("ready", true)
              return (
                <StartupFailure
                  error={error}
                  onRetry={() => {
                    setStartup("onboardingReady", false)
                    setStartup("onboardingAttempt", (value) => value + 1)
                    reset()
                  }}
                />
              )
            }}
          >
            <For each={[startup.onboardingAttempt]}>
              {() => (
                <DesktopFirstLaunchOnboarding
                  api={props.api}
                  initialUrl={initialUrl}
                  pending={firstLaunch() ?? false}
                  onReady={() => setStartup("onboardingReady", true)}
                />
              )}
            </For>
          </ErrorBoundary>
          <DesktopEffects api={props.api} />
          <Suspense fallback={null}>
            <Show when={initializationData(sidecar)} keyed>
              {(server) => <MigrationStatus server={server} />}
            </Show>
          </Suspense>
        </AppInterface>
      </Show>
    )
  }

  return (
    <PlatformProvider value={platform}>
      <AppBaseProviders
        title={bootstrap.remote?.kind === "ssh" ? `OnethyCode (SSH: ${bootstrap.remote.hostLabel})` : undefined}
        locale={locale.latest}
        onNativeTranslations={(bundle) => void props.api.setNativeTranslations(bundle).catch(() => undefined)}
        onThemeApplied={(mode, scheme) => {
          void props.api.setTitlebar({ mode, scheme })
          setStartup("themeReady", true)
        }}
      >
        <Show when={startupError()} keyed fallback={<ReadyApp />}>
          {(error) => <StartupFailure error={error} onRetry={retryStartup} />}
        </Show>
        <Show when={!firstLaunch.loading && !startupError() && startup.visible}>
          <div
            data-component="startup-overlay"
            class="fixed inset-0 z-[100] transition-opacity duration-300 ease-out"
            classList={{ "pointer-events-none opacity-0": readyToReveal() }}
            onTransitionEnd={(event) => {
              if (event.target !== event.currentTarget || !readyToReveal()) return
              setStartup("visible", false)
            }}
          >
            <LoadingSplash
              firstLaunch={firstLaunch.state === "ready" && !!firstLaunch() && initialUrl === "/"}
              deep={startup.route.type === "draft"}
              platform={platform}
              preview={import.meta.env.OPENCODE_TEST_ONBOARDING}
              onDrawEnd={() => setStartup("drawingReady", true)}
            />
          </div>
        </Show>
      </AppBaseProviders>
    </PlatformProvider>
  )
}

function DesktopStartupReady(props: {
  routeReady: boolean
  onReady: () => void
  onRoute: (route: LayoutRoute) => void
}) {
  const tabs = useTabs()
  const route = useCurrentRoute()
  createEffect(() => props.onRoute(route()))
  createEffect(() => {
    if (!props.routeReady || !tabs.ready() || !tabs.infoReady()) return
    props.onReady()
  })

  return null
}

function StartupFailure(props: { error: unknown; onRetry: () => void }) {
  const language = useLanguage()

  return (
    <div class="flex h-full w-full flex-col items-center justify-center gap-4 p-8 text-center">
      <div class="text-16-medium text-text">{language.t("common.requestFailed")}</div>
      <div class="text-13-regular text-text-weak max-w-md">
        {props.error instanceof Error ? props.error.message : language.t("common.requestFailed")}
      </div>
      <Button size="large" onClick={props.onRetry}>
        {language.t("common.retry")}
      </Button>
    </div>
  )
}

function DesktopEffects(props: { api: ElectronAPI }) {
  const command = useCommand()
  bindDesktopMenu((id) => command.trigger(id))
  const theme = useTheme()

  createEffect(() => {
    theme.themeId()
    theme.mode()
    const background = getComputedStyle(document.documentElement).getPropertyValue("--background-base").trim()

    if (background) void props.api.setBackgroundColor(background)
  })

  onMount(() => {
    const onOpenSshWindow = (event: Event) => {
      const detail = (event as CustomEvent<{ serverId?: string; hostLabel?: string }>).detail

      if (!detail?.serverId) return
      event.preventDefault()
      void props.api.openSshWindow({ serverId: detail.serverId, hostLabel: detail.hostLabel || detail.serverId })
    }

    const requestDestinations = (destinations: string[]) => {
      for (const destination of destinations) {
        window.dispatchEvent(new CustomEvent("onethy:ssh-open-destination", { detail: { destination } }))
      }
    }

    window.addEventListener("onethy:ssh-open-window", onOpenSshWindow)
    const offSshRequested = props.api.onSshHostRequested(requestDestinations)
    void props.api.consumeInitialSshHosts().then(requestDestinations).catch(() => undefined)

    onCleanup(() => {
      window.removeEventListener("onethy:ssh-open-window", onOpenSshWindow)
      offSshRequested()
    })
  })

  return null
}
