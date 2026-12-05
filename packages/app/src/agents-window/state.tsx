import { batch } from "solid-js"
import { createStore } from "solid-js/store"
import { Schema } from "effect"
import { createSimpleContext } from "@opencode/ui/context"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { Persistence } from "@/runtime/persistence/schema"

export type CustomizationSectionId =
  | "overview"
  | "plugins"
  | "mcp"
  | "skills"
  | "instructions"
  | "canvases"
  | "agents"
  | "hooks"
  | "tools"
  | "extensions"

export const CUSTOMIZATION_SECTION_IDS: readonly CustomizationSectionId[] = [
  "overview",
  "plugins",
  "mcp",
  "skills",
  "instructions",
  "canvases",
  "agents",
  "hooks",
  "tools",
  "extensions",
]

export function isCustomizationSection(value: string | undefined): value is CustomizationSectionId {
  if (!value) return false

  return (CUSTOMIZATION_SECTION_IDS as readonly string[]).includes(value)
}

export type SessionFilterMode = "all" | "running" | "attention" | "done" | "archived"

export type BuiltinAuxTabId = "changes" | "files" | "browser" | "terminal" | "logs" | "details"

export type AuxTabId = BuiltinAuxTabId | `file:${string}`

export function isFileAuxTab(tab: AuxTabId): tab is `file:${string}` {
  return tab.startsWith("file:")
}

export function filePathFromAuxTab(tab: AuxTabId): string | undefined {
  if (!isFileAuxTab(tab)) return undefined

  return tab.slice(5)
}

export function clampLeftSidebarWidth(width: number) {
  return Math.max(220, Math.min(420, Math.round(width)))
}

export function clampAuxWidth(width: number) {
  return Math.max(320, Math.min(760, Math.round(width)))
}

const agentsWindowSchema = Persistence.struct({
  leftSidebarOpen: Schema.Boolean,
  leftSidebarWidth: Schema.Finite,
  customizationsExpanded: Schema.Boolean,
  sessionFilter: Schema.Literals(["all", "running", "attention", "done", "archived"]),
  showArchived: Schema.Boolean,
  auxOpen: Schema.Boolean,
  auxWidth: Schema.Finite,
  auxMaximized: Schema.Boolean,
  auxTabs: Persistence.array(Schema.String),
  auxActiveTab: Schema.String,
  browserUrl: Schema.String,
  browserHistory: Persistence.array(Schema.String),
  collapsedGroups: Persistence.record(Schema.Boolean),
  hiddenProjects: Persistence.record(Schema.Boolean),
})

export type AgentsWindowStoredState = typeof agentsWindowSchema.Type

export const INITIAL_AGENTS_WINDOW_STATE: AgentsWindowStoredState = {
  leftSidebarOpen: true,
  leftSidebarWidth: 258,
  customizationsExpanded: true,
  sessionFilter: "all",
  showArchived: false,
  auxOpen: false,
  auxWidth: 440,
  auxMaximized: false,
  auxTabs: ["changes"],
  auxActiveTab: "changes",
  browserUrl: "",
  browserHistory: [],
  collapsedGroups: { done: true },
  hiddenProjects: {},
}

export function normalizeAuxTab(value: string): AuxTabId {
  if (
    value === "changes" ||
    value === "files" ||
    value === "browser" ||
    value === "terminal" ||
    value === "logs" ||
    value === "details"
  ) {
    return value
  }

  if (value.startsWith("file:") && value.length > 5) return value as AuxTabId

  return "changes"
}

export function appendAuxTab(current: readonly string[], tab: AuxTabId): AuxTabId[] {
  const normalized = current.map(normalizeAuxTab)

  if (normalized.includes(tab)) return normalized

  return [...normalized, tab]
}

export function removeAuxTab(
  current: readonly string[],
  active: string,
  target: AuxTabId,
): { tabs: AuxTabId[]; active: AuxTabId; open: boolean } {
  const normalized = current.map(normalizeAuxTab)
  const next = normalized.filter((item) => item !== target)

  if (next.length === 0) {
    return { tabs: ["changes"], active: "changes", open: false }
  }

  if (normalizeAuxTab(active) !== target) {
    return { tabs: next, active: normalizeAuxTab(active), open: true }
  }

  const removedIndex = normalized.indexOf(target)
  const fallback = next[Math.min(removedIndex, next.length - 1)] ?? next[0]

  return { tabs: next, active: fallback, open: true }
}

export const { use: useAgentsWindow, provider: AgentsWindowProvider } = createSimpleContext({
  name: "AgentsWindow",
  init: () => {
    const [stored, setStored] = persisted(
      Persist.global("onethy.agents-window.v1"),
      agentsWindowSchema,
      INITIAL_AGENTS_WINDOW_STATE,
    )

    const [ephemeral, setEphemeral] = createStore<{
      sessionSearchOpen: boolean
      sessionSearchQuery: string
      fileJump: { path: string; line?: number; nonce: number } | undefined
      filesMode: "tree" | "search"
    }>({
      sessionSearchOpen: false,
      sessionSearchQuery: "",
      fileJump: undefined,
      filesMode: "tree",
    })

    const auxTabs = () => {
      const list = stored.auxTabs.map(normalizeAuxTab)

      return list.length > 0 ? list : (["changes"] as AuxTabId[])
    }

    const auxActiveTab = () => normalizeAuxTab(stored.auxActiveTab)

    const openAuxTab = (tab: AuxTabId) => {
      batch(() => {
        setStored("auxTabs", appendAuxTab(stored.auxTabs, tab))
        setStored("auxActiveTab", tab)
        setStored("auxOpen", true)
      })
    }

    const closeAuxTab = (tab: AuxTabId) => {
      const next = removeAuxTab(stored.auxTabs, stored.auxActiveTab, tab)
      batch(() => {
        setStored("auxTabs", next.tabs)
        setStored("auxActiveTab", next.active)
        setStored("auxOpen", next.open)
        if (!next.open) setStored("auxMaximized", false)
      })
    }

    const toggleAuxTab = (tab: AuxTabId) => {
      if (stored.auxOpen && auxActiveTab() === tab) {
        batch(() => {
          setStored("auxOpen", false)
          setStored("auxMaximized", false)
        })

        return
      }

      openAuxTab(tab)
    }

    const openAuxFile = (path: string, line?: number) => {
      const tab: AuxTabId = `file:${path}`
      batch(() => {
        setEphemeral("fileJump", { path, line, nonce: Date.now() })
        setStored("auxTabs", appendAuxTab(stored.auxTabs, tab))
        setStored("auxActiveTab", tab)
        setStored("auxOpen", true)
      })
    }

    const openFilesSearch = () => {
      batch(() => {
        setEphemeral("filesMode", "search")
        setStored("auxTabs", appendAuxTab(stored.auxTabs, "files"))
        setStored("auxActiveTab", "files")
        setStored("auxOpen", true)
      })
    }

    const recordBrowserUrl = (rawUrl: string) => {
      const trimmed = rawUrl.trim()

      if (!trimmed) return
      const normalized = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`

      batch(() => {
        setStored("browserUrl", normalized)
        const nextHistory = [normalized, ...stored.browserHistory.filter((item) => item !== normalized)].slice(0, 30)
        setStored("browserHistory", nextHistory)
      })
    }

    const isGroupCollapsed = (groupId: string) => Boolean(stored.collapsedGroups[groupId])

    const toggleGroupCollapsed = (groupId: string) => {
      setStored("collapsedGroups", groupId, !stored.collapsedGroups[groupId])
    }

    const setGroupCollapsed = (groupId: string, collapsed: boolean) => {
      setStored("collapsedGroups", groupId, collapsed)
    }

    const isProjectHidden = (key: string) => Boolean(stored.hiddenProjects[key])

    const hideProject = (key: string) => {
      setStored("hiddenProjects", key, true)
    }

    const unhideProject = (key: string) => {
      setStored("hiddenProjects", key, false)
    }

    return {
      leftSidebarOpen: () => stored.leftSidebarOpen,
      setLeftSidebarOpen: (open: boolean) => setStored("leftSidebarOpen", open),
      toggleLeftSidebar: () => setStored("leftSidebarOpen", !stored.leftSidebarOpen),
      leftSidebarWidth: () => clampLeftSidebarWidth(stored.leftSidebarWidth),
      setLeftSidebarWidth: (width: number) => setStored("leftSidebarWidth", clampLeftSidebarWidth(width)),

      customizationsExpanded: () => stored.customizationsExpanded,
      toggleCustomizationsExpanded: () => setStored("customizationsExpanded", !stored.customizationsExpanded),

      sessionFilter: () => stored.sessionFilter as SessionFilterMode,
      setSessionFilter: (filter: SessionFilterMode) => setStored("sessionFilter", filter),
      showArchived: () => stored.showArchived,
      toggleShowArchived: () => setStored("showArchived", !stored.showArchived),
      sessionSearchOpen: () => ephemeral.sessionSearchOpen,
      toggleSessionSearch: () => {
        const next = !ephemeral.sessionSearchOpen
        batch(() => {
          setEphemeral("sessionSearchOpen", next)
          if (!next) setEphemeral("sessionSearchQuery", "")
        })
      },
      sessionSearchQuery: () => ephemeral.sessionSearchQuery,
      setSessionSearchQuery: (query: string) => setEphemeral("sessionSearchQuery", query),

      isGroupCollapsed,
      toggleGroupCollapsed,
      setGroupCollapsed,

      isProjectHidden,
      hideProject,
      unhideProject,

      auxOpen: () => stored.auxOpen,
      setAuxOpen: (open: boolean) =>
        batch(() => {
          setStored("auxOpen", open)
          if (!open) setStored("auxMaximized", false)
        }),
      toggleAuxOpen: () =>
        batch(() => {
          const next = !stored.auxOpen
          setStored("auxOpen", next)
          if (!next) setStored("auxMaximized", false)
        }),
      auxWidth: () => clampAuxWidth(stored.auxWidth),
      setAuxWidth: (width: number) => setStored("auxWidth", clampAuxWidth(width)),
      auxMaximized: () => stored.auxMaximized,
      toggleAuxMaximized: () => setStored("auxMaximized", !stored.auxMaximized),
      auxTabs,
      auxActiveTab,
      openAuxTab,
      closeAuxTab,
      toggleAuxTab,
      openAuxFile,
      fileJump: () => ephemeral.fileJump,
      filesMode: () => ephemeral.filesMode,
      setFilesMode: (mode: "tree" | "search") => setEphemeral("filesMode", mode),
      openFilesSearch,

      browserUrl: () => stored.browserUrl,
      setBrowserUrl: (url: string) => setStored("browserUrl", url),
      browserHistory: () => stored.browserHistory,
      recordBrowserUrl,
      clearBrowserHistory: () => setStored("browserHistory", []),
    }
  },
})
