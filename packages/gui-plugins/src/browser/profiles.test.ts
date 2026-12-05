import { expect, test } from "bun:test"
import { DEFAULT_PROFILE_ID, DEFAULT_PROFILE_PARTITION, createProfileStore, type StoredProfiles } from "./profiles"

test("profile store defaults to persistent default profile and manages named + incognito partitions", () => {
  let saved: StoredProfiles | undefined
  const backing: { value: StoredProfiles; set: (next: StoredProfiles) => void } = {
    value: {
      activeProfileID: DEFAULT_PROFILE_ID,
      profiles: [{ id: DEFAULT_PROFILE_ID, name: "Default", partition: DEFAULT_PROFILE_PARTITION, createdAt: 0 }],
    },
    set(next) {
      this.value = next
      saved = next
    },
  }

  const store = createProfileStore(backing)
  expect(store.active().id).toBe("default")
  expect(store.active().partition).toBe("persist:onethy-browser-default")

  const work = store.create("Work Account")
  expect(work.id).toBe("work-account")
  expect(work.partition).toBe("persist:onethy-browser-profile-work-account")
  expect(store.active().id).toBe("work-account")
  expect(saved?.profiles.length).toBe(2)

  const duplicate = store.create("Work Account")
  expect(duplicate.id).toBe("work-account-2")

  expect(store.remove("default")).toBe(false)
  expect(store.remove("work-account-2")).toBe(true)
  expect(store.active().id).toBe("default")

  const incogA = store.incognitoPartition()
  const incogB = store.incognitoPartition()
  expect(incogA.startsWith("opencode-browser-incognito-")).toBe(true)
  expect(incogA.startsWith("persist:")).toBe(false)
  expect(incogA).not.toBe(incogB)
})
