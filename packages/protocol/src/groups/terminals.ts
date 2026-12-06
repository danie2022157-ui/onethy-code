import { Location } from "@opencode/schema/location"
import { PersistentPty } from "@opencode/schema/persistent-pty"
import { Pty } from "@opencode/schema/pty"
import { Shell } from "@opencode/schema/shell"
import { Schema } from "effect"
import { HttpApiEndpoint, OpenApi } from "effect/http-api"

const EXPERIMENTAL = "Experimental: may change without compatibility guarantees."

export const TerminalProfileSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  command: Schema.String,
  args: Schema.Array(Schema.String),
  isDefault: Schema.Boolean,
}).annotate({ identifier: "Terminal.Profile" })
export type TerminalProfile = typeof TerminalProfileSchema.Type

export const LocationPtySchema = Schema.Struct({
  location: Location.PublicRef,
  info: Pty.Info,
}).annotate({ identifier: "Terminal.LocationPty" })

export const LocationShellSchema = Schema.Struct({
  location: Location.PublicRef,
  info: Shell.Info,
}).annotate({ identifier: "Terminal.LocationShell" })

export const TerminalsInventorySchema = Schema.Struct({
  ptys: Schema.Array(LocationPtySchema),
  persistentPtys: Schema.Array(PersistentPty.Info),
  shells: Schema.Array(LocationShellSchema),
}).annotate({ identifier: "Terminal.Inventory" })
export type TerminalsInventory = typeof TerminalsInventorySchema.Type

const annotations = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.terminals.${identifier}`,
    summary,
    description: `${description} ${EXPERIMENTAL}`,
    transform: (operation) => ({ ...operation, tags: ["experimental"] }),
  })

/** Lives in the `server.experimental` group (see `groups/experimental.ts`). */
export const TerminalEndpoints = [
  HttpApiEndpoint.get("terminals.list", "/api/experimental/terminals", {
    success: Schema.Struct({ data: TerminalsInventorySchema }),
  }).annotateMerge(
    annotations(
      "list",
      "List all terminals and agent shells",
      "List interactive PTYs across loaded workspaces, persistent session PTYs, and recent AI agent shell processes.",
    ),
  ),
  HttpApiEndpoint.get("terminals.profiles", "/api/experimental/terminals/profiles", {
    success: Schema.Struct({ data: Schema.Array(TerminalProfileSchema) }),
  }).annotateMerge(
    annotations(
      "profiles",
      "List detected shell profiles",
      "Detect interactive shell executables available on this host (PowerShell, CMD, Git Bash, WSL, Bash, Zsh, etc.).",
    ),
  ),
] as const
