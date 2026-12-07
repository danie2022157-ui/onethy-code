import { createMemoryHistory, MemoryRouter, type BaseRouterProps } from "@solidjs/router"
import { onCleanup } from "solid-js"
import { setLastActiveUrl } from "./route-storage"

export function DesktopMemoryRouter(props: BaseRouterProps & { windowID: string }) {
  const history = createMemoryHistory()
  onCleanup(history.listen((value) => setLastActiveUrl(props.windowID, value)))

  return <MemoryRouter {...props} history={history} />
}
