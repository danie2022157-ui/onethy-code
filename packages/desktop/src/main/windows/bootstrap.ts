import { app } from "electron"
import { Predicate } from "effect"
import { windowBootstrapArgument, type WindowBootstrap, type WindowRemote } from "../../shared/window-bootstrap"
import { FIRST_LAUNCH_ONBOARDING_COMPLETE_KEY, WINDOW_REMOTES_KEY } from "../storage/keys"
import { getStore } from "../storage/store"

function readStoredRemotes(): Record<string, WindowRemote> {
  const value = getStore().get(WINDOW_REMOTES_KEY)

  if (!value || typeof value !== "object" || Array.isArray(value)) return {}

  return value as Record<string, WindowRemote>
}

export function getStoredWindowRemote(id: string): WindowRemote | undefined {
  return readStoredRemotes()[id]
}

export function setStoredWindowRemote(id: string, remote: WindowRemote | undefined) {
  const current = { ...readStoredRemotes() }

  if (remote) current[id] = remote
  else delete current[id]

  getStore().set(WINDOW_REMOTES_KEY, current)
}

// The settings store is already in memory when a window is created, so the renderer gets the
// answers its shell gate would otherwise ask for over IPC. A fresh install has no onboarding
// decision yet; the renderer asks once the layers have made one.
export function windowBootstrap(id: string, remote = getStoredWindowRemote(id)): WindowBootstrap {
  const complete = getStore().get(FIRST_LAUNCH_ONBOARDING_COMPLETE_KEY)

  return {
    id,
    firstLaunchPending: Predicate.isBoolean(complete) ? !complete : undefined,
    packaged: app.isPackaged,
    ...(remote ? { remote } : {}),
  }
}

export function windowArguments(id: string, remote?: WindowRemote) {
  return [windowBootstrapArgument(windowBootstrap(id, remote))]
}
