import { createResource } from "solid-js"
import type { ElectronAPI } from "../api-types"

export function DesktopFirstLaunchOnboarding(props: {
  api: ElectronAPI
  initialUrl: string
  pending: boolean
  onReady: () => void
}) {
  const [completed] = createResource(async () => {
    await runFirstLaunchOnboarding()

    return null
  })

  async function runFirstLaunchOnboarding() {
    try {
      if (!props.pending) return

      await props.api.finishFirstLaunchOnboarding(false)
    } finally {
      props.onReady()
    }
  }

  // Let startup failures reach the app's recovery screen, including its splash boundary.
  return <>{completed()}</>
}
