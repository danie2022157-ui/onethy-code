export * as Git from "./git.js"

import { Schema } from "effect"
import { NonNegativeInt, optional } from "./schema.js"

export const FileCode = Schema.Literals(["M", "A", "D", "R", "C", "U", "!"]).annotate({
  identifier: "Git.FileCode",
})
export type FileCode = typeof FileCode.Type

export const FileEntry = Schema.Struct({
  path: Schema.String,
  originalPath: optional(Schema.String),
  indexStatus: Schema.String,
  worktreeStatus: Schema.String,
  code: FileCode,
  staged: Schema.Boolean,
  untracked: Schema.Boolean,
  conflicted: Schema.Boolean,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
}).annotate({ identifier: "Git.FileEntry" })
export interface FileEntry extends Schema.Schema.Type<typeof FileEntry> {}

export const Summary = Schema.Struct({
  isRepo: Schema.Boolean,
  root: optional(Schema.String),
  branch: optional(Schema.String),
  detached: Schema.Boolean,
  unborn: Schema.Boolean,
  upstream: optional(Schema.String),
  ahead: NonNegativeInt,
  behind: NonNegativeInt,
  merging: Schema.Boolean,
  rebasing: Schema.Boolean,
  staged: Schema.Array(FileEntry),
  unstaged: Schema.Array(FileEntry),
  conflicted: Schema.Array(FileEntry),
  stashCount: NonNegativeInt,
}).annotate({ identifier: "Git.Summary" })
export interface Summary extends Schema.Schema.Type<typeof Summary> {}

export const FileDiff = Schema.Struct({
  file: Schema.String,
  staged: Schema.Boolean,
  patch: Schema.String,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  binary: Schema.Boolean,
  truncated: Schema.Boolean,
}).annotate({ identifier: "Git.FileDiff" })
export interface FileDiff extends Schema.Schema.Type<typeof FileDiff> {}

export const CommitEntry = Schema.Struct({
  hash: Schema.String,
  shortHash: Schema.String,
  parents: Schema.Array(Schema.String),
  authorName: Schema.String,
  authorEmail: Schema.String,
  date: Schema.Number,
  subject: Schema.String,
  body: optional(Schema.String),
  refs: Schema.Array(Schema.String),
}).annotate({ identifier: "Git.CommitEntry" })
export interface CommitEntry extends Schema.Schema.Type<typeof CommitEntry> {}

export const CommitFileStat = Schema.Struct({
  path: Schema.String,
  status: Schema.String,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
}).annotate({ identifier: "Git.CommitFileStat" })
export interface CommitFileStat extends Schema.Schema.Type<typeof CommitFileStat> {}

export const CommitDetail = Schema.Struct({
  commit: CommitEntry,
  files: Schema.Array(CommitFileStat),
  patch: Schema.String,
  truncated: Schema.Boolean,
}).annotate({ identifier: "Git.CommitDetail" })
export interface CommitDetail extends Schema.Schema.Type<typeof CommitDetail> {}

export const BranchInfo = Schema.Struct({
  name: Schema.String,
  current: Schema.Boolean,
  remote: Schema.Boolean,
  upstream: optional(Schema.String),
  ahead: NonNegativeInt,
  behind: NonNegativeInt,
  lastCommitHash: optional(Schema.String),
  lastCommitSubject: optional(Schema.String),
  lastCommitDate: optional(Schema.Number),
}).annotate({ identifier: "Git.BranchInfo" })
export interface BranchInfo extends Schema.Schema.Type<typeof BranchInfo> {}

export const StashEntry = Schema.Struct({
  index: NonNegativeInt,
  ref: Schema.String,
  branch: Schema.String,
  message: Schema.String,
  date: Schema.Number,
}).annotate({ identifier: "Git.StashEntry" })
export interface StashEntry extends Schema.Schema.Type<typeof StashEntry> {}

export const RemoteInfo = Schema.Struct({
  name: Schema.String,
  fetchUrl: Schema.String,
  pushUrl: Schema.String,
}).annotate({ identifier: "Git.RemoteInfo" })
export interface RemoteInfo extends Schema.Schema.Type<typeof RemoteInfo> {}

export const ActionResult = Schema.Struct({
  ok: Schema.Literal(true),
  summary: optional(Schema.String),
  output: optional(Schema.String),
  commitHash: optional(Schema.String),
}).annotate({ identifier: "Git.ActionResult" })
export interface ActionResult extends Schema.Schema.Type<typeof ActionResult> {}
