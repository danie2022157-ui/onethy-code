import { MediaGetEndpoint } from "./media.js"
import { MemoryEndpoints } from "./memory.js"
import { PersistentPtyGroup } from "./persistent-pty.js"
import { ScheduleEndpoints } from "./schedule.js"
import { TerminalEndpoints } from "./terminals.js"

/** `server.experimental`: routes under /api/experimental, without compatibility guarantees. */
export const ExperimentalGroup = PersistentPtyGroup.add(
  MediaGetEndpoint,
  ...MemoryEndpoints,
  ...ScheduleEndpoints,
  ...TerminalEndpoints,
)
