import { expect, test } from "bun:test"
import { createBookmarkStore, type StoredBookmarks } from "./bookmarks"

test("bookmark store scopes by project, toggles without duplicates, and removes entries", () => {
  let saved: StoredBookmarks | undefined

  const backing: { value: StoredBookmarks; set: (next: StoredBookmarks) => void } = {
    value: { items: [] },
    set(next) {
      this.value = next
      saved = next
    },
  }

  const store = createBookmarkStore(backing)

  const added = store.toggle({ url: "http://localhost:5173/", title: "Vite App", scope: "/repo/a" })

  expect(added).toBe(true)
  expect(store.has("/repo/a", "http://localhost:5173/")).toBe(true)
  expect(store.list("/repo/a").length).toBe(1)
  expect(store.list("/repo/b").length).toBe(0)
  expect(saved?.items.length).toBe(1)

  const globalAdded = store.toggle({ url: "https://example.com/docs", title: "Docs", scope: "global" })

  expect(globalAdded).toBe(true)
  expect(store.list("/repo/b").length).toBe(1)

  const removedOnToggle = store.toggle({ url: "http://localhost:5173/", title: "Vite App", scope: "/repo/a" })

  expect(removedOnToggle).toBe(false)
  expect(store.has("/repo/a", "http://localhost:5173/")).toBe(false)

  const docID = store.list("/repo/b")[0]!.id

  expect(store.remove(docID)).toBe(true)
  expect(store.list("/repo/b").length).toBe(0)
})
