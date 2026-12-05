import type { BuiltinMainStorage } from "@opencode/plugin/gui/builtin"
import { Schema } from "effect"

export const BrowserBookmark = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  title: Schema.String,
  scope: Schema.String,
  createdAt: Schema.Finite,
})

export type BrowserBookmark = typeof BrowserBookmark.Type

const StoredBookmarks = Schema.Struct({
  items: Schema.Array(BrowserBookmark),
})

export type StoredBookmarks = typeof StoredBookmarks.Type

export type BookmarkKeyValueStore = {
  readonly value: StoredBookmarks
  readonly set: (next: StoredBookmarks) => void
}

const MAX_BOOKMARKS = 50

/** Manages project-scoped browser bookmarks stored per desktop workspace or globally. */
export function createBookmarkStore(store?: BookmarkKeyValueStore) {
  let state: StoredBookmarks = store?.value ?? { items: [] }

  const commit = (next: StoredBookmarks) => {
    state = next
    store?.set(next)
  }

  return {
    list(scope: string): readonly BrowserBookmark[] {
      return state.items.filter((item) => item.scope === scope || item.scope === "global")
    },

    has(scope: string, url: string): boolean {
      const normalized = url.trim()

      return state.items.some((item) => item.scope === scope && item.url === normalized)
    },

    toggle(input: { readonly url: string; readonly title: string; readonly scope: string }): boolean {
      const url = input.url.trim()
      const scope = input.scope || "global"

      if (!url || url === "about:blank") return false

      const existing = state.items.find((item) => item.scope === scope && item.url === url)

      if (existing) {
        commit({ items: state.items.filter((item) => item.id !== existing.id) })

        return false
      }

      const nextItem: BrowserBookmark = {
        id: crypto.randomUUID(),
        url,
        title: (input.title || url).trim().slice(0, 160),
        scope,
        createdAt: Date.now(),
      }

      const filtered = state.items.filter((item) => !(item.scope === scope && item.url === url))
      commit({ items: [nextItem, ...filtered].slice(0, MAX_BOOKMARKS) })

      return true
    },

    remove(id: string): boolean {
      const remaining = state.items.filter((item) => item.id !== id)

      if (remaining.length === state.items.length) return false

      commit({ items: remaining })

      return true
    },
  }
}

export function createBrowserBookmarkStorage(storage: BuiltinMainStorage) {
  const store = storage.store("bookmarks", {
    schema: StoredBookmarks,
    initial: { items: [] },
  })

  return createBookmarkStore(store)
}
