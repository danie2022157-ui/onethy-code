import { Navigate, useSearchParams } from "@solidjs/router"
import { createEffect, createMemo, ErrorBoundary, Show, type ParentProps } from "solid-js"
import { CommentsProvider } from "@/composer/comments"
import { FileProvider } from "@/workspaces/files/model"
import { useGlobal } from "@/runtime/server/runtime"
import { LocationProvider } from "@/workspaces/location"
import { ModelsProvider } from "@/providers/models/models"
import { ComposerPersistenceProvider } from "@/composer/persistence"
import { ServerProvider, useServer } from "@/runtime/server/current"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useLayout } from "@/shell/state/layout"
import { useTabs, type DraftTab } from "@/shell/tabs/tabs"
import { useWorkbench } from "@/workbench/state"
import { SessionUIProvider } from "@/shell/routes/session-ui-provider"
import NewSession from "@/new-session/screen"
import { ServerUnavailablePanel } from "@/session/server-unavailable-panel"
import { ErrorPage } from "@/shell/errors/error"
import { SessionPanelFrame, SessionRouteFrame } from "@/session/session-frame"

export function HomeChatRoute() {
  const servers = useServers()
  const global = useGlobal()
  const layout = useLayout()
  const tabs = useTabs()
  const workbench = useWorkbench()
  const syncedLocation = new Set<string>()
  let opening = false

  createEffect(() => {
    if (opening || !tabs.ready() || !layout.ready()) return

    const conn =
      workbench.activeServer() ?? servers.visible.find((item) => servers.current(item)) ?? servers.visible[0] ?? servers.list[0]

    if (!conn) return

    const serverKey = ServerConnection.key(conn)
    const ctx = global.ensureServerCtx(conn)
    const directory =
      workbench.activeDirectory() ||
      ctx.projects.last()?.worktree ||
      ctx.projects.used()[0]?.worktree ||
      ctx.projects.list()[0]?.worktree ||
      ctx.data.location.default().directory

    if (!directory) {
      if (ctx.sdk.connection.status() === "connected" && !syncedLocation.has(serverKey)) {
        syncedLocation.add(serverKey)
        void ctx.data.location.syncInfo().catch(() => {
          syncedLocation.delete(serverKey)
        })
      }

      return
    }

    const existing = tabs.store.find(
      (tab): tab is DraftTab => tab.type === "draft" && tab.server === serverKey && tab.directory === directory,
    )

    opening = true

    if (existing) {
      tabs.select(existing, { replace: true })

      return
    }

    void tabs.newDraft({ server: serverKey, directory }, "", undefined, { replace: true }).catch(() => {
      opening = false
    })
  })

  return <div data-component="home-chat-redirect" class="flex min-h-0 flex-1 bg-v2-background-bg-base" />
}

export function DraftRoute() {
  const [search] = useSearchParams<{ draftId?: string }>()
  const tabs = useTabs()

  return (
    <Show
      when={tabs.store.find((tab): tab is DraftTab => tab.type === "draft" && tab.draftID === search.draftId)}
      keyed
      fallback={tabs.ready() && <Navigate href="/" />}
    >
      {(draft) => <ResolvedDraftRoute draft={draft} />}
    </Show>
  )
}

function ResolvedDraftRoute(props: { draft: DraftTab }) {
  const global = useGlobal()
  const conn = createMemo(() => global.servers.list().find((item) => ServerConnection.key(item) === props.draft.server))

  return (
    <Show when={`${props.draft.server}\0${props.draft.directory}`} keyed>
      <Show when={conn()} keyed>
        {(conn) => (
          <ServerProvider conn={conn}>
            <ResolvedDraftContent draft={props.draft} />
          </ServerProvider>
        )}
      </Show>
    </Show>
  )
}

function ResolvedDraftContent(props: { draft: DraftTab }) {
  const server = useServer()
  const tabs = useTabs()

  return (
    <Show
      when={!server.health?.incompatible}
      fallback={
        <SessionRouteFrame padded>
          <SessionPanelFrame raised>
            <ServerUnavailablePanel
              reason="incompatible"
              onClose={() => {
                const index = tabs.store.findIndex((tab) => tab.type === "draft" && tab.draftID === props.draft.draftID)

                if (index !== -1) tabs.closeTab(index)
              }}
            />
          </SessionPanelFrame>
        </SessionRouteFrame>
      }
    >
      <ErrorBoundary
        fallback={(error, reset) => (
          <SessionRouteFrame padded>
            <SessionPanelFrame raised>
              <ErrorPage error={error} onRetry={reset} />
            </SessionPanelFrame>
          </SessionRouteFrame>
        )}
      >
        <ModelsProvider directory={props.draft.directory}>
          <LocationProvider directory={props.draft.directory}>
            <SessionUIProvider directory={props.draft.directory} server={props.draft.server}>
              <DraftProviders>
                <NewSession draftId={props.draft.draftID} />
              </DraftProviders>
            </SessionUIProvider>
          </LocationProvider>
        </ModelsProvider>
      </ErrorBoundary>
    </Show>
  )
}

// The draft page only renders the prompt composer.
// FileProvider and CommentsProvider stay because Composer uses file search and comment context.
function DraftProviders(props: ParentProps) {
  return (
    <FileProvider>
      <ComposerPersistenceProvider>
        <CommentsProvider>{props.children}</CommentsProvider>
      </ComposerPersistenceProvider>
    </FileProvider>
  )
}
