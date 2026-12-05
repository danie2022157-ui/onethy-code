import type { BuiltinMainStorage } from "@opencode/plugin/gui/builtin"
import { Schema } from "effect"

export const DEFAULT_PROFILE_ID = "default"
export const DEFAULT_PROFILE_PARTITION = "persist:onethy-browser-default"

export const BrowserProfile = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  partition: Schema.String,
  createdAt: Schema.Finite,
})

export type BrowserProfile = typeof BrowserProfile.Type

const StoredProfiles = Schema.Struct({
  activeProfileID: Schema.String,
  profiles: Schema.Array(BrowserProfile),
})

export type StoredProfiles = typeof StoredProfiles.Type

const initialProfiles = (): StoredProfiles => ({
  activeProfileID: DEFAULT_PROFILE_ID,
  profiles: [
    {
      id: DEFAULT_PROFILE_ID,
      name: "Default",
      partition: DEFAULT_PROFILE_PARTITION,
      createdAt: 0,
    },
  ],
})

export type KeyValueStore<T> = {
  readonly value: T
  readonly set: (next: T) => void
}

/** Manages persistent Electron browser partitions and ephemeral incognito partitions. */
export function createProfileStore(store?: KeyValueStore<StoredProfiles>) {
  let state = ensureDefault(store ? store.value : initialProfiles())

  const commit = (next: StoredProfiles) => {
    state = ensureDefault(next)
    store?.set(state)
  }

  return {
    list(): readonly BrowserProfile[] {
      return state.profiles
    },
    active(): BrowserProfile {
      return state.profiles.find((profile) => profile.id === state.activeProfileID) ?? state.profiles[0]!
    },
    get(id: string): BrowserProfile | undefined {
      return state.profiles.find((profile) => profile.id === id)
    },
    setActive(id: string): BrowserProfile {
      const target = state.profiles.find((profile) => profile.id === id)
      if (!target) throw new Error(`Unknown browser profile: ${id}`)
      commit({ ...state, activeProfileID: target.id })
      return target
    },
    create(name: string): BrowserProfile {
      const clean = name.trim()
      if (!clean) throw new Error("Profile name cannot be empty.")
      const id = uniqueProfileID(clean, state.profiles)
      const created: BrowserProfile = {
        id,
        name: clean,
        partition: `persist:onethy-browser-profile-${id}`,
        createdAt: Date.now(),
      }
      commit({ activeProfileID: created.id, profiles: [...state.profiles, created] })
      return created
    },
    remove(id: string): boolean {
      if (id === DEFAULT_PROFILE_ID) return false
      const remaining = state.profiles.filter((profile) => profile.id !== id)
      if (remaining.length === state.profiles.length) return false
      const activeProfileID = state.activeProfileID === id ? DEFAULT_PROFILE_ID : state.activeProfileID
      commit({ activeProfileID, profiles: remaining })
      return true
    },
    incognitoPartition(): string {
      return `opencode-browser-incognito-${crypto.randomUUID()}`
    },
  }
}

export function createBrowserProfileStorage(storage: BuiltinMainStorage) {
  const store = storage.store("profiles", {
    schema: StoredProfiles,
    initial: initialProfiles(),
  })
  return createProfileStore(store)
}

function ensureDefault(input: StoredProfiles): StoredProfiles {
  const hasDefault = input.profiles.some((profile) => profile.id === DEFAULT_PROFILE_ID)
  const profiles = hasDefault
    ? input.profiles
    : [{ id: DEFAULT_PROFILE_ID, name: "Default", partition: DEFAULT_PROFILE_PARTITION, createdAt: 0 }, ...input.profiles]
  const activeProfileID = profiles.some((profile) => profile.id === input.activeProfileID)
    ? input.activeProfileID
    : DEFAULT_PROFILE_ID
  return { activeProfileID, profiles }
}

function uniqueProfileID(name: string, existing: readonly BrowserProfile[]) {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "profile"
  if (!existing.some((item) => item.id === base)) return base
  let suffix = 2
  while (existing.some((item) => item.id === `${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}
