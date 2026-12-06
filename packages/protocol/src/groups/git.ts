import { Git } from "@opencode/schema/git"
import { Location } from "@opencode/schema/location"
import { NonNegativeInt, PositiveInt, optional } from "@opencode/schema/schema"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ConflictError, InvalidRequestError, ServiceUnavailableError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

const EXPERIMENTAL = "Experimental: may change without compatibility guarantees."
const root = "/api/experimental/git"
const gitErrors = [InvalidRequestError, ConflictError, ServiceUnavailableError] as const

const annotateGit = (method: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.git.${method}`,
    summary,
    description: `${description} ${EXPERIMENTAL}`,
  })

const DiffQuery = Schema.Struct({
  ...LocationQuery.fields,
  path: Schema.String,
  staged: optional(Schema.Literals(["true", "false"])),
  context: Schema.NumberFromString.pipe(Schema.decodeTo(NonNegativeInt), Schema.optional),
})

const LogQuery = Schema.Struct({
  ...LocationQuery.fields,
  limit: Schema.NumberFromString.pipe(Schema.decodeTo(PositiveInt), Schema.optional),
  skip: Schema.NumberFromString.pipe(Schema.decodeTo(NonNegativeInt), Schema.optional),
  branch: optional(Schema.String),
  search: optional(Schema.String),
  path: optional(Schema.String),
})

const CommitQuery = Schema.Struct({
  ...LocationQuery.fields,
  hash: Schema.String,
})

const StagePayload = Schema.Struct({
  paths: Schema.optional(Schema.Array(Schema.String)),
  all: Schema.optional(Schema.Boolean),
})

const DiscardPayload = Schema.Struct({
  paths: Schema.Array(Schema.String),
  untracked: Schema.optional(Schema.Boolean),
})

const CommitPayload = Schema.Struct({
  message: Schema.String,
  amend: Schema.optional(Schema.Boolean),
})

const FetchPayload = Schema.Struct({
  remote: Schema.optional(Schema.String),
  prune: Schema.optional(Schema.Boolean),
})

const PullPayload = Schema.Struct({
  remote: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  rebase: Schema.optional(Schema.Boolean),
})

const PushPayload = Schema.Struct({
  remote: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  setUpstream: Schema.optional(Schema.Boolean),
})

const CheckoutBranchPayload = Schema.Struct({
  name: Schema.String,
  create: Schema.optional(Schema.Boolean),
  startPoint: Schema.optional(Schema.String),
})

const DeleteBranchPayload = Schema.Struct({
  name: Schema.String,
  force: Schema.optional(Schema.Boolean),
})

const RenameBranchPayload = Schema.Struct({
  oldName: Schema.String,
  newName: Schema.String,
})

const MergeBranchPayload = Schema.Struct({
  source: Schema.String,
  noFf: Schema.optional(Schema.Boolean),
})

const StashSavePayload = Schema.Struct({
  message: Schema.optional(Schema.String),
  includeUntracked: Schema.optional(Schema.Boolean),
})

const StashIndexPayload = Schema.Struct({
  index: NonNegativeInt,
})

const RemoteAddPayload = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
})

const RemoteRemovePayload = Schema.Struct({
  name: Schema.String,
})

const ClonePayload = Schema.Struct({
  url: Schema.String,
  parentDir: Schema.String,
  name: Schema.optional(Schema.String),
})

const CloneResult = Schema.Struct({
  directory: Schema.String,
})

export const GitGroup = HttpApiGroup.make("server.git")
  .add(
    HttpApiEndpoint.get("git.summary", `${root}/summary`, {
      query: LocationQuery,
      success: Location.response(Git.Summary),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("summary", "Git summary", "Get full repository status, branch, ahead/behind, and staged/unstaged/conflicted files.")),
  )
  .add(
    HttpApiEndpoint.get("git.diff", `${root}/diff`, {
      query: DiffQuery,
      success: Location.response(Git.FileDiff),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("diff", "Git file diff", "Get unified diff for a staged, unstaged, or untracked file.")),
  )
  .add(
    HttpApiEndpoint.get("git.log", `${root}/log`, {
      query: LogQuery,
      success: Location.response(Schema.Array(Git.CommitEntry)),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("log", "Git commit log", "List repository commits with optional search, branch, and path filters.")),
  )
  .add(
    HttpApiEndpoint.get("git.commit.get", `${root}/commit`, {
      query: CommitQuery,
      success: Location.response(Git.CommitDetail),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("commit.get", "Git commit detail", "Get commit metadata, file stats, and patch for a commit hash.")),
  )
  .add(
    HttpApiEndpoint.get("git.branches", `${root}/branches`, {
      query: LocationQuery,
      success: Location.response(Schema.Array(Git.BranchInfo)),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("branches", "Git branches", "List local and remote branches with tracking counts and latest commit.")),
  )
  .add(
    HttpApiEndpoint.get("git.stashes", `${root}/stashes`, {
      query: LocationQuery,
      success: Location.response(Schema.Array(Git.StashEntry)),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("stashes", "Git stashes", "List saved stashes in the repository.")),
  )
  .add(
    HttpApiEndpoint.get("git.remotes", `${root}/remotes`, {
      query: LocationQuery,
      success: Location.response(Schema.Array(Git.RemoteInfo)),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("remotes", "Git remotes", "List configured Git remotes.")),
  )
  .add(
    HttpApiEndpoint.post("git.stage", `${root}/stage`, {
      query: LocationQuery,
      payload: StagePayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("stage", "Git stage", "Stage selected file paths or all working-tree changes.")),
  )
  .add(
    HttpApiEndpoint.post("git.unstage", `${root}/unstage`, {
      query: LocationQuery,
      payload: StagePayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("unstage", "Git unstage", "Unstage selected file paths or all staged changes.")),
  )
  .add(
    HttpApiEndpoint.post("git.discard", `${root}/discard`, {
      query: LocationQuery,
      payload: DiscardPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("discard", "Git discard", "Discard working-tree changes or clean untracked files.")),
  )
  .add(
    HttpApiEndpoint.post("git.commit.create", `${root}/commit`, {
      query: LocationQuery,
      payload: CommitPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("commit.create", "Git commit", "Create or amend a commit with the provided message.")),
  )
  .add(
    HttpApiEndpoint.post("git.commit.undo", `${root}/commit/undo`, {
      query: LocationQuery,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("commit.undo", "Undo last commit", "Soft-reset HEAD~1 while keeping changes staged.")),
  )
  .add(
    HttpApiEndpoint.post("git.fetch", `${root}/fetch`, {
      query: LocationQuery,
      payload: FetchPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("fetch", "Git fetch", "Fetch updates from remotes.")),
  )
  .add(
    HttpApiEndpoint.post("git.pull", `${root}/pull`, {
      query: LocationQuery,
      payload: PullPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("pull", "Git pull", "Pull updates from the remote repository.")),
  )
  .add(
    HttpApiEndpoint.post("git.push", `${root}/push`, {
      query: LocationQuery,
      payload: PushPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("push", "Git push", "Push local commits to the remote repository.")),
  )
  .add(
    HttpApiEndpoint.post("git.branch.checkout", `${root}/branch/checkout`, {
      query: LocationQuery,
      payload: CheckoutBranchPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("branch.checkout", "Checkout or create branch", "Switch to an existing branch or create a new branch.")),
  )
  .add(
    HttpApiEndpoint.post("git.branch.delete", `${root}/branch/delete`, {
      query: LocationQuery,
      payload: DeleteBranchPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("branch.delete", "Delete branch", "Delete a local branch.")),
  )
  .add(
    HttpApiEndpoint.post("git.branch.rename", `${root}/branch/rename`, {
      query: LocationQuery,
      payload: RenameBranchPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("branch.rename", "Rename branch", "Rename an existing local branch.")),
  )
  .add(
    HttpApiEndpoint.post("git.branch.merge", `${root}/branch/merge`, {
      query: LocationQuery,
      payload: MergeBranchPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("branch.merge", "Merge branch", "Merge a source branch into the current branch.")),
  )
  .add(
    HttpApiEndpoint.post("git.stash.save", `${root}/stash/save`, {
      query: LocationQuery,
      payload: StashSavePayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("stash.save", "Save stash", "Save current working changes into a new stash entry.")),
  )
  .add(
    HttpApiEndpoint.post("git.stash.apply", `${root}/stash/apply`, {
      query: LocationQuery,
      payload: StashIndexPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("stash.apply", "Apply stash", "Apply a stash entry without removing it from the stash stack.")),
  )
  .add(
    HttpApiEndpoint.post("git.stash.pop", `${root}/stash/pop`, {
      query: LocationQuery,
      payload: StashIndexPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("stash.pop", "Pop stash", "Apply a stash entry and remove it from the stash stack.")),
  )
  .add(
    HttpApiEndpoint.post("git.stash.drop", `${root}/stash/drop`, {
      query: LocationQuery,
      payload: StashIndexPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("stash.drop", "Drop stash", "Remove a stash entry from the stash stack.")),
  )
  .add(
    HttpApiEndpoint.post("git.remote.add", `${root}/remote/add`, {
      query: LocationQuery,
      payload: RemoteAddPayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("remote.add", "Add remote", "Add a named Git remote.")),
  )
  .add(
    HttpApiEndpoint.post("git.remote.remove", `${root}/remote/remove`, {
      query: LocationQuery,
      payload: RemoteRemovePayload,
      success: Location.response(Git.ActionResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("remote.remove", "Remove remote", "Remove a configured Git remote.")),
  )
  .add(
    HttpApiEndpoint.post("git.clone", `${root}/clone`, {
      query: LocationQuery,
      payload: ClonePayload,
      success: Location.response(CloneResult),
      error: gitErrors,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(annotateGit("clone", "Clone Git repository", "Clone a Git repository into a target parent directory.")),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "git",
      description: `Experimental: location-scoped Git management endpoints. ${EXPERIMENTAL}`,
    }),
  )
