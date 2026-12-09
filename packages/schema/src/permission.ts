export * as Permission from "./permission.js"

import { Schema } from "effect"
import { optional } from "./schema.js"
import { ephemeral, inventory } from "./event.js"
import { ascending } from "./identifier.js"
import { SessionID } from "./session-id.js"
import { statics } from "./schema.js"

export const ID = Schema.String.check(Schema.isStartingWith("per")).pipe(
  Schema.brand("Permission.ID"),
  Schema.annotate({ identifier: "Permission.ID" }),
  statics((schema) => ({ create: (id?: string) => schema.make(id ?? "per_" + ascending()) })),
)
export type ID = typeof ID.Type

export const Source = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("tool"),
    messageID: Schema.String,
    id: Schema.String,
  }),
]).annotate({ identifier: "Permission.Source" })
export type Source = typeof Source.Type

export interface Scope extends Schema.Schema.Type<typeof Scope> {}
export const Scope = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  resources: Schema.Array(Schema.String),
}).annotate({ identifier: "Permission.Scope" })

export const Effect = Schema.Literals(["allow", "deny", "ask"]).annotate({ identifier: "Permission.Effect" })
export type Effect = typeof Effect.Type

export interface Rule extends Schema.Schema.Type<typeof Rule> {}
export const Rule = Schema.Struct({
  action: Schema.String,
  resource: Schema.String,
  effect: Effect,
}).annotate({ identifier: "Permission.Rule" })

export const Ruleset = Schema.Array(Rule).annotate({ identifier: "Permission.Ruleset" })
export type Ruleset = typeof Ruleset.Type

/**
 * Why the engine asked instead of allowing the request. `rule` means a configured rule matched a
 * resolved resource; `default` means no specific rule did; `plugin` means a hook turned the request
 * into an ask. Carried on the live request so the label a person reads is derived from the same
 * decision, not a second classifier.
 */
export const Cause = Schema.Literals(["default", "rule", "plugin"]).annotate({ identifier: "Permission.Cause" })
export type Cause = typeof Cause.Type

const RequestFields = {
  sessionID: SessionID,
  action: Schema.String,
  resources: Schema.Array(Schema.String),
  save: Schema.Array(Schema.String).pipe(optional),
  scope: Scope.pipe(optional),
  metadata: Schema.Record(Schema.String, Schema.Unknown).pipe(optional),
  source: Source.pipe(optional),
  message: Schema.String.pipe(optional),
  /** Why the request asked. Optional so payloads from a server that predates it still decode. */
  cause: Cause.pipe(optional),
  /** The configured rule that asked, when `cause` is `rule`. Nullable for every other cause. */
  rule: Rule.pipe(optional),
}

export const Request = Schema.Struct({
  id: ID,
  ...RequestFields,
}).annotate({ identifier: "Permission.Request" })
export interface Request extends Schema.Schema.Type<typeof Request> {}

export const Reply = Schema.Literals(["once", "session", "always", "reject"]).annotate({
  identifier: "Permission.Reply",
})
export type Reply = typeof Reply.Type

/**
 * What a settled request resolved to, reported back to the caller that asked.
 *
 * `assert` used to return `void`, so a tool could only learn "allowed" or "declined". That is not
 * enough to distinguish *Allow once* from *Allow this scope for the agent*, and the difference
 * matters to a caller that keeps its own authority: a door that answers to a remote service has to
 * know whether the person approved one action or a scope, because only the second may become a
 * standing grant on its side.
 *
 * `scope` is present exactly when `reply` is `session`, and it is the engine-selected scope that
 * was granted — never a pattern supplied by the caller. `AssertInput` omits `scope`, so a caller
 * cannot manufacture one; settlement reads it from the request row the engine built.
 */
export const Result = Schema.Struct({
  reply: Reply,
  scope: Scope.pipe(optional),
}).annotate({ identifier: "Permission.Result" })
export type Result = typeof Result.Type

const Asked = ephemeral({ type: "permission.asked", schema: Request.fields })
const Replied = ephemeral({
  type: "permission.replied",
  schema: {
    sessionID: SessionID,
    requestID: ID,
    reply: Reply,
  },
})
export const Event = { Asked, Replied, Definitions: inventory(Asked, Replied) }
