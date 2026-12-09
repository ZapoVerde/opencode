export * as Permission from "./permission.js"

import { makeLocationNode } from "@opencode/util/effect/app-node"
import { isRecord } from "@opencode/util/record"
import path from "node:path"
import { Context, Deferred, Effect, Layer, Option, Schema, Scope, Stream } from "effect"
import { Permission } from "@opencode/schema/permission"
import { PermissionLog } from "@opencode/util/permission-log"
import type { Tool } from "@opencode/schema/tool"
import { Bus } from "./bus.js"
import { Config } from "./config.js"
import { Environment } from "./environment/index.js"
import { Location } from "./location.js"
import { Machines } from "./machine/machines.js"
import { ManagedPolicy } from "./managed-policy.js"
import { Agent } from "./agent.js"
import { SessionErrors } from "./session/error.js"
import { SessionEvent } from "./session/event.js"
import { InteractionSettlement } from "./session/interaction-settlement.js"
import { SessionSchema } from "./session/schema.js"
import { SessionStore } from "./session/store.js"
import { PermissionPolicy } from "./permission/policy.js"
import { PermissionSaved } from "./permission/saved.js"
import { scope } from "./permission/scope.js"
import { PluginHooks } from "./plugin/hooks.js"
import { Wildcard } from "./util/wildcard.js"

export * as Policy from "./permission/policy.js"
const PermissionEffect = Permission.Effect
export { PermissionEffect as Effect }
export { Rule, Ruleset } from "@opencode/schema/permission"
const missingAgentPermissions: Permission.Ruleset = [{ action: "*", resource: "*", effect: "deny" }]

export const ID = Permission.ID
export type ID = typeof ID.Type

export const Source = Permission.Source
export type Source = typeof Source.Type

export const Request = Permission.Request
export type Request = typeof Request.Type

export const Reply = Permission.Reply
export type Reply = typeof Reply.Type

export const Result = Permission.Result
export type Result = typeof Result.Type

export { scope }

export interface AssertInput extends Omit<Request, "id" | "message" | "scope"> {
  readonly id?: ID
  readonly agent?: Agent.ID
}

/** The requester fields of a permission request made by a tool call. */
export const invocation = (context: Pick<Tool.Context, "sessionID" | "agent" | "messageID" | "id">) => ({
  sessionID: context.sessionID,
  agent: context.agent,
  source: { type: "tool" as const, messageID: context.messageID, id: context.id },
})

export interface ReplyInput {
  readonly requestID: ID
  readonly reply: Reply
  readonly message?: string
}

export interface AskResult {
  readonly id: ID
  readonly effect: Permission.Effect
}

export { Event } from "@opencode/schema/permission"

/**
 * Rules that settle a request which would otherwise ask, for work nobody is present to answer, such as a schedule's
 * check. A request they do not allow is denied. Configured denies still win, as they are evaluated first.
 */
export const Unattended = Context.Reference<Permission.Ruleset | undefined>("@opencode/Permission/Unattended", {
  defaultValue: () => undefined,
})

export class DeclinedError extends Schema.TaggedError<DeclinedError>()("Permission.DeclinedError", {}) {}

export class CorrectedError extends Schema.TaggedError<CorrectedError>()("Permission.CorrectedError", {
  feedback: Schema.String,
}) {
  override get message() {
    return this.feedback
  }
}

export class BlockedError extends Schema.TaggedError<BlockedError>()("Permission.BlockedError", {
  rules: Permission.Ruleset,
  permission: Schema.String,
  resources: Schema.Array(Schema.String),
  reason: Schema.String.pipe(Schema.optional),
}) {
  override get message() {
    return this.reason ?? `Permission denied: ${this.permission}`
  }
}

export class NotFoundError extends Schema.TaggedError<NotFoundError>()("Permission.NotFoundError", {
  requestID: ID,
}) {}

export class AlreadyExistsError extends Schema.TaggedError<AlreadyExistsError>()("Permission.AlreadyExistsError", {
  requestID: ID,
}) {
  override get message() {
    return `Permission request already pending: ${this.requestID}`
  }
}

export type Error = BlockedError | CorrectedError

export { type EvaluateOptions, ignoresCase, pathActions } from "./permission/policy.js"

/** Path case-sensitivity options for the enclosing Location and any paired machines. */
export const evaluateOptions = Effect.gen(function* () {
  const environment = Option.getOrUndefined(yield* Effect.serviceOption(Environment.Service))
  const location = Option.getOrUndefined(yield* Effect.serviceOption(Location.Service))
  const machines = Option.getOrUndefined(yield* Effect.serviceOption(Machines.Service))
  const isServerLocation =
    (!environment || environment.id === Environment.localID) && location?.workspaceID === undefined
  const caseInsensitive = locationCaseInsensitive(environment, location)
  const machineCaseInsensitive =
    isServerLocation && machines
      ? (machine: string) => machines.caseInsensitive(Environment.ID.make(machine))
      : undefined
  if (caseInsensitive === undefined && machineCaseInsensitive === undefined) return undefined
  return {
    ...(caseInsensitive !== undefined ? { caseInsensitive } : {}),
    ...(machineCaseInsensitive ? { machineCaseInsensitive } : {}),
  } satisfies PermissionPolicy.EvaluateOptions
})

function locationCaseInsensitive(environment?: Environment.Interface, location?: Location.Interface) {
  if (environment && !environment.local) return environment.caseInsensitive ?? environment.path === path.win32
  if (location?.workspaceID !== undefined) return false
  return environment?.caseInsensitive
}

/**
 * What "Allow always" saves for a web URL: its site, so approving one page doesn't allow every URL. Rules match the URL
 * as written, so the site is kept as written, with and without a path. The site ends where URL parsing ends it,
 * including at `\`, which parsers treat as `/`. A URL with credentials or whitespace in its site
 * (`https://opencode.ai@evil.com` goes to evil.com) saves only itself. Rules treat `*` and `?` as wildcards, so a site
 * with either, such as `https://*`, gets no pattern, and neither does an unusual URL with either: no "Allow always".
 */
export function site(url: string) {
  const origin = /^https?:\/\/[^/\\?#@\s*]+(?=[/\\?#]|$)/i.exec(url)?.[0]
  if (origin) return [origin, `${origin}/*`]
  return /[*?]/.test(url) ? [] : [url]
}

export function evaluate(action: string, resource: string, ...rulesets: Permission.Ruleset[]): Permission.Rule {
  return PermissionPolicy.evaluate(PermissionPolicy.fromRules(...rulesets), action, resource)
}

/** True when every resource for `action` is denied; trailing narrow denies preserve a blanket deny while any `allow` or `ask` keeps the action reachable. */
export function isActionDenied(action: string, ...rulesets: Permission.Ruleset[]): boolean {
  return PermissionPolicy.isActionDenied(PermissionPolicy.fromRules(...rulesets), action)
}

export function merge(...rulesets: Permission.Ruleset[]): Permission.Ruleset {
  return rulesets.flat()
}

export interface Interface {
  readonly close: Effect.Effect<void>
  readonly ask: (input: AssertInput) => Effect.Effect<AskResult, SessionErrors.NotFoundError | AlreadyExistsError>
  /**
   * Evaluates the rules and, when approval is required, waits for the reply. Resolves with what the
   * person chose: `once` is this action only; `session` carries the engine-selected scope that is
   * now granted for the agent session. A caller that keeps its own authority uses that difference to
   * decide whether to mint a grant of its own.
   */
  readonly assert: (input: AssertInput) => Effect.Effect<Permission.Result, Error | SessionErrors.NotFoundError>
  /** Fails only when the rules deny the request; never asks the user. */
  readonly assertNotDenied: (input: AssertInput) => Effect.Effect<void, BlockedError | SessionErrors.NotFoundError>
  /** True only when the rules already allow the request; never asks the user. */
  readonly allows: (input: AssertInput) => Effect.Effect<boolean, SessionErrors.NotFoundError>
  readonly reply: (input: ReplyInput) => Effect.Effect<void, NotFoundError>
  readonly get: (id: ID) => Effect.Effect<Request | undefined>
  readonly forSession: (sessionID: SessionSchema.ID) => Effect.Effect<ReadonlyArray<Request>>
  readonly list: () => Effect.Effect<ReadonlyArray<Request>>
  /**
   * Marks `call` as made by `parent`, such as a call inside a Code Mode program. It has an ID of its own but no row,
   * so until the scope closes, requests naming it as their source show on `parent`'s row.
   */
  readonly nested: (call: Tool.CallID, parent: Tool.CallID) => Effect.Effect<void, never, Scope.Scope>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Permission") {}

interface Pending {
  readonly request: Request
  readonly agent?: Agent.ID
  /** Carries the settled decision, not just "allowed": the caller may need to tell a one-time
   *  approval from a session scope. See `Permission.Result`. */
  readonly deferred: Deferred.Deferred<Permission.Result, DeclinedError | CorrectedError>
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const config = yield* Config.Service
    const location = yield* Location.Service
    const agents = yield* Agent.Service
    const sessions = yield* SessionStore.Service
    const saved = yield* PermissionSaved.Service
    const hooks = yield* PluginHooks.Service
    const options = yield* evaluateOptions
    const pending = new Map<ID, Pending>()
    // A session approval is deliberately process-local: it is stored at the root of the agent tree and
    // covers that tree, not the project, and a restart or an agent switch on the root forgets it.
    // Grants are checked after the agent and session rules, so they can widen an ask but can never
    // override an agent deny.
    const grants = new Map<SessionSchema.ID, Permission.Ruleset>()
    const unsubscribe = yield* bus.listen((event) => {
      if (event.type !== SessionEvent.AgentSelected.type) return Effect.void
      // The event type check above owns this payload shape.
      grants.delete((event.data as { sessionID: SessionSchema.ID }).sessionID)
      return Effect.void
    })
    yield* Effect.addFinalizer(() => unsubscribe)
    // Code Mode calls made by a parent call have no row of their own, so their requests show on the parent's.
    const parents = new Map<string, Tool.CallID>()
    let closed = false

    const close = Effect.gen(function* () {
      closed = true
      yield* Effect.forEach(Array.from(pending.values()), (item) =>
        bus
          .publish(Permission.Event.Replied, {
            sessionID: item.request.sessionID,
            requestID: item.request.id,
            reply: "reject",
          })
          .pipe(Effect.ensuring(Deferred.fail(item.deferred, new DeclinedError()))),
      )
      pending.clear()
    }).pipe(Effect.uninterruptible)
    yield* Effect.addFinalizer(() => close)

    const savedPolicy = Effect.fnUntraced(function* () {
      return PermissionPolicy.fromRules(
        (yield* saved.list({ projectID: location.project.id })).map(
          (item): Permission.Rule => ({
            action: item.action,
            resource: item.resource,
            effect: "allow",
          }),
        ),
      )
    })

    // The answer is already published, so a log failure is dropped rather than failing the reply.
    const logReply = (id: ID, reply: Permission.Reply) =>
      Effect.tryPromise(() => PermissionLog.reply({ id, reply })).pipe(Effect.orElseSucceed(() => undefined))

    const configured = Effect.fnUntraced(function* (sessionID: SessionSchema.ID, agentID?: Agent.ID) {
      const session = yield* sessions.get(sessionID)
      if (!session) return yield* new SessionErrors.NotFoundError({ sessionID })
      const agent = yield* agents.resolve(agentID ?? session.agent)
      return {
        agent: agent?.id,
        session,
        policy: PermissionPolicy.fromRules(agent?.permissions ?? missingAgentPermissions, session.permissions ?? []),
      }
    })

    // A session approval covers the session that gave it and the subagents that session spawns. A
    // child runs in a fresh session, so without this a "session" answer lasts only until the next
    // child asks the same question. The nearest session's grants win, so build the chain root first.
    const sessionRules = Effect.fnUntraced(function* (session: SessionSchema.Info) {
      const chain = [session]
      let current = session
      while (current.parentID) {
        const parent = yield* sessions.get(current.parentID)
        if (!parent) break
        chain.push(parent)
        current = parent
      }
      return chain.reverse().flatMap((item) => grants.get(item.id) ?? [])
    })

    // Store a session approval at the root of the agent tree so one decision covers the parent and
    // every sibling that asks the same question. The ancestry walk above makes it visible downward.
    const sessionRoot = Effect.fnUntraced(function* (sessionID: SessionSchema.ID) {
      let current = yield* sessions.get(sessionID)
      while (current?.parentID) {
        const parent = yield* sessions.get(current.parentID)
        if (!parent) break
        current = parent
      }
      return current?.id ?? sessionID
    })

    type Layer = { readonly source: "agent" | "session" | "saved"; readonly policy: PermissionPolicy.Policy }

    // Layers are ordered by precedence, so the winning rule is the last layer that matches. Every layer
    // here is a plain ruleset, so `relevant` returns its rules in order and no synthetic fallback ask is
    // mistaken for a configured one.
    function winner(action: string, resource: string, layers: ReadonlyArray<Layer>) {
      for (let index = layers.length - 1; index >= 0; index -= 1) {
        const ignoreCase = PermissionPolicy.ignoresCase(action, resource, options)
        const rule = PermissionPolicy.relevant(layers[index].policy, action).findLast((rule) =>
          Wildcard.match(resource, rule.resource, ignoreCase),
        )
        if (rule) return { rule, source: layers[index].source }
      }
      return undefined
    }

    const nested: Interface["nested"] = (call, parent) =>
      Effect.acquireRelease(
        // A call nested in a nested call shows on the row the outer one shows on.
        Effect.sync(() => void parents.set(call, parents.get(parent) ?? parent)),
        () => Effect.sync(() => void parents.delete(call)),
      )

    function row(source: AssertInput["source"]) {
      const parent = source && parents.get(source.id)
      return parent ? { ...source, id: parent } : source
    }

    interface Verdict {
      readonly effect: Permission.Effect
      readonly message?: string
      readonly policy: PermissionPolicy.Policy
      readonly agent?: Agent.ID
      readonly session: SessionSchema.Info
      readonly save?: readonly string[]
      readonly required?: boolean
      readonly cause?: PermissionLog.Cause
      readonly rule?: Permission.Rule
      readonly asker?: string
      readonly grant?: PermissionLog.Grant
    }

    const evaluateInput: (input: AssertInput) => Effect.Effect<Verdict, SessionErrors.NotFoundError> =
      Effect.fnUntraced(function* (input: AssertInput) {
        const statements = ManagedPolicy.statements(yield* config.entries())
        const configuration = yield* configured(input.sessionID, input.agent)
        const base = configuration.policy
        const notice = { agent: configuration.agent, session: configuration.session }
        if (PermissionPolicy.evaluateAll(base, input.action, input.resources, options) === "deny") {
          const rule = denyRule(input.action, input.resources, base, options)
          return {
            effect: "deny" as const,
            policy: base,
            cause: rule ? ("rule" as const) : ("default" as const),
            rule,
            ...notice,
          }
        }
        const policy = ManagedPolicy.toolPolicy(statements, input, options)
        if (policy?.effect === "deny")
          return {
            effect: "deny" as const,
            message: policy.message,
            policy: base,
            cause: "rule" as const,
            rule: { action: policy.action, resource: policy.resource, effect: "deny" as const },
            ...notice,
          }
        const saveDenied = ManagedPolicy.saveDenied(statements, input, options)
        const grants = yield* sessionRules(configuration.session)
        const saved = yield* savedPolicy()
        const overridden = PermissionPolicy.override(base, grants)
        const effective = saveDenied ? overridden : PermissionPolicy.fallback(overridden, saved)
        const layers: ReadonlyArray<Layer> = [
          { source: "agent", policy: base },
          { source: "session", policy: PermissionPolicy.fromRules(grants) },
          { source: "saved", policy: saved },
        ]
        const matched = input.resources.map((resource) => {
          const decided = winner(input.action, resource, layers)
          return { resource, rule: decided?.rule, source: decided?.source }
        })
        const effect = PermissionPolicy.evaluateAll(effective, input.action, input.resources, options)
        const event = yield* hooks.trigger("permission", "evaluate", {
          sessionID: input.sessionID,
          agent: input.agent,
          action: input.action,
          resources: input.resources,
          metadata: input.metadata,
          source: row(input.source),
          effect,
        })
        // A `*` / `*` ask is the configured fallback: it matches everything and decides nothing, so it
        // reads as the default. A request nobody's rules matched asked by default, and a request a
        // plugin turned into an ask without a configured rule asked through the plugin.
        const asking = matched.find((item) => (item.rule?.effect ?? "ask") === "ask")
        const cause: PermissionLog.Cause =
          event.effect === "ask" || policy?.effect === "ask"
            ? asking?.rule && !blanketAsk(asking.rule)
              ? "rule"
              : "default"
            : "plugin"
        // The winning allow rule is the proof a request ran. A plugin or a vacuous rule set can allow
        // without one, which is recorded as no rule rather than inventing a match.
        const allowing = matched.find((item) => item.rule?.effect === "allow")
        const allowCause: PermissionLog.Cause = allowing?.rule
          ? "rule"
          : input.resources.length === 0
            ? "default"
            : "plugin"
        // An allowed request a user grant covered is its own evidence: which rule settled it and which
        // resource needed it. Agent rules are not grants and are never recorded.
        const covered = matched.find(
          (item) => (item.source === "session" || item.source === "saved") && item.rule?.effect === "allow",
        )
        const coveredGrant: PermissionLog.Grant | undefined =
          covered?.rule && (covered.source === "session" || covered.source === "saved")
            ? { by: covered.source, rule: covered.rule }
            : undefined
        // The ask line only claims a grant when the request it records was allowed by it; a batched ask
        // can match a saved rule for one resource and still ask for another.
        const grant = effect === "allow" ? coveredGrant : undefined
        const askDetail = {
          ...notice,
          cause,
          rule: cause === "rule" ? asking?.rule : undefined,
          asker: asking?.resource ?? covered?.resource ?? input.resources[0],
          grant,
        }
        const allowDetail = {
          ...notice,
          cause: allowCause,
          rule: allowing?.rule,
          asker: covered?.resource ?? input.resources[0],
          grant: coveredGrant,
        }
        const denyDetail = (decided: PermissionPolicy.Policy, otherwise: "default" | "plugin" = "default") => {
          for (const resource of input.resources) {
            const rule = PermissionPolicy.evaluate(decided, input.action, resource, options)
            if (rule.effect === "deny") return { ...notice, cause: "rule" as const, rule, asker: resource }
          }
          return { ...notice, cause: otherwise, rule: undefined, asker: input.resources[0] }
        }
        const unattended = yield* Unattended
        if (event.effect !== "deny" && policy?.effect === "ask") {
          if (unattended === undefined)
            return { effect: "ask" as const, message: event.message, policy: effective, required: true, ...askDetail }
          return {
            effect: "deny" as const,
            message: `Permission ${input.action} needs approval, and nobody is present to give it`,
            policy: effective,
            ...askDetail,
          }
        }
        const save = saveDenied ? undefined : input.save
        if (event.effect !== "ask" || unattended === undefined)
          return {
            effect: event.effect,
            message: event.message,
            policy: effective,
            save,
            ...(event.effect === "allow"
              ? allowDetail
              : event.effect === "deny"
                ? denyDetail(effective, effect === "deny" ? "default" : "plugin")
                : askDetail),
          }
        // When an evaluate hook downgraded `allow` to `ask`, unattended rules must explicitly allow the request
        // rather than inheriting the pre-hook `allow` from `effective`.
        const settled =
          effect === "ask" ? PermissionPolicy.override(effective, unattended) : PermissionPolicy.fromRules(unattended)
        if (
          (effect === "ask" || input.resources.length > 0) &&
          PermissionPolicy.evaluateAll(settled, input.action, input.resources, options) === "allow"
        )
          return { effect: "allow" as const, policy: effective, ...allowDetail }
        return {
          effect: "deny" as const,
          message: `Permission ${input.action} needs approval, and nobody is present to give it`,
          policy: effective,
          ...askDetail,
        }
      })

    // A tool request the door asked for and nobody answered is reported with the policy that denied it.
    const blocked = (
      input: AssertInput,
      result: { readonly policy: PermissionPolicy.Policy; readonly message?: string },
    ) =>
      new BlockedError({
        rules: PermissionPolicy.relevant(result.policy, input.action),
        permission: input.action,
        resources: input.resources,
        reason: result.message,
      })

    function request(
      input: AssertInput,
      result: Pick<Verdict, "message" | "required" | "save" | "cause" | "rule">,
    ): Request {
      const base = input.metadata && withoutUndefined(input.metadata)
      const metadata = result.required ? { ...base, required: true } : base
      return {
        id: input.id ?? ID.create(),
        sessionID: input.sessionID,
        action: input.action,
        resources: input.resources,
        save: result.save,
        scope: scope(input, {
          directory: location.directory,
          root: location.project.directory,
        }),
        metadata,
        source: row(input.source),
        message: result.message,
        // The same winning rule and cause the log records, so a client can label the request from
        // the decision the engine made instead of re-deriving one from command text or paths.
        cause: result.cause,
        rule: result.rule,
      }
    }

    // One line per decision. An ask has its own record path in `create`, so this records the outcomes
    // that never stage a card: an auto-allow, a grant-settled allow, and a denial. Each carries the
    // deciding rule, cause and scope, so a refused command is findable by session instead of only as
    // the model-facing error text.
    const logDecision = (id: ID, input: AssertInput, verdict: Verdict) =>
      verdict.effect === "ask"
        ? Effect.void
        : Effect.tryPromise(() =>
            PermissionLog.record({
              id,
              session: input.sessionID,
              parent: verdict.session.parentID,
              kind: verdict.session.parentID === undefined ? undefined : "subagent",
              agent: verdict.agent ?? "unknown",
              action: input.action,
              resources: input.resources,
              scope: scope(input, {
                directory: location.directory,
                root: location.project.directory,
              }),
              outcome: verdict.effect,
              cause: verdict.cause,
              rule: verdict.rule,
              asker: verdict.asker,
              grant: verdict.grant,
            }),
          ).pipe(Effect.orElseSucceed(() => undefined))

    const create = (request: Request, agent: Agent.ID | undefined, notice: Verdict) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const deferred = yield* Deferred.make<Permission.Result, DeclinedError | CorrectedError>()
          const item = { request, agent, deferred }
          if (closed) {
            yield* Deferred.fail(deferred, new DeclinedError())
            return item
          }
          if (pending.has(request.id)) return yield* new AlreadyExistsError({ requestID: request.id })
          pending.set(request.id, item)
          yield* bus
            .publish(Permission.Event.Asked, request)
            .pipe(Effect.onError(() => Effect.sync(() => pending.delete(request.id))))
          // The request is already visible, so a log failure is dropped rather than failing the ask.
          yield* Effect.tryPromise(() =>
            PermissionLog.record({
              id: request.id,
              session: request.sessionID,
              parent: notice.session.parentID,
              kind: notice.session.parentID === undefined ? undefined : "subagent",
              agent: agent ?? "unknown",
              action: request.action,
              resources: request.resources,
              scope: request.scope,
              outcome: "ask",
              cause: notice.cause,
              rule: notice.rule,
              asker: notice.asker,
            }),
          ).pipe(Effect.orElseSucceed(() => undefined))
          return item
        }),
      )

    const ask = Effect.fn("Permission.ask")(function* (input: AssertInput) {
      if (closed) return { id: input.id ?? ID.create(), effect: "deny" as const }
      const result = yield* evaluateInput(input)
      const value = request(input, result)
      if (result.effect === "ask") yield* create(value, result.agent ?? input.agent, result)
      else yield* logDecision(value.id, input, result)
      return { id: value.id, effect: result.effect }
    })

    const assert = Effect.fn("Permission.assert")((input: AssertInput) =>
      Effect.gen(function* () {
        if (closed) return yield* Effect.die(new DeclinedError())
        const result = yield* evaluateInput(input)
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            if (result.effect === "deny") {
              yield* logDecision(input.id ?? ID.create(), input, result)
              return yield* blocked(input, result)
            }
            if (result.effect === "allow") {
              yield* logDecision(input.id ?? ID.create(), input, result)
              // Already allowed by a rule or a live grant: no scope changes hands, so this is
              // reported as a one-time allow rather than inventing one.
              return { reply: "once" as const }
            }
            const item = yield* create(request(input, result), result.agent ?? input.agent, result).pipe(
              // Internal callers never supply a request ID, so a duplicate is a defect here, not caller input.
              Effect.catchTag("Permission.AlreadyExistsError", (error) => Effect.die(error)),
            )
            return yield* restore(Deferred.await(item.deferred)).pipe(
              // Deliberate defect tunnel: leaves wrap execution in blanket `mapError`, which
              // must not convert a user's decline into model-facing tool output. The decline
              // resurfaces as a typed failure at SessionModelRequest.executeTool. A decline
              // WITH feedback (CorrectedError) intentionally stays typed so the leaf can turn
              // it into ToolFailure and the model continues.
              Effect.catchTag("Permission.DeclinedError", (error) => Effect.die(error)),
              Effect.ensuring(
                Effect.sync(() => {
                  pending.delete(item.request.id)
                }),
              ),
            )
          }),
        )
      }),
    )

    const assertNotDenied = Effect.fn("Permission.assertNotDenied")(function* (input: AssertInput) {
      const result = yield* evaluateInput(input)
      if (result.effect !== "deny") return
      // Denials are final here; an allow is left to the authoritative `assert`/`ask` that follows, so
      // a gate that checks and then asks does not record the same decision twice.
      yield* logDecision(input.id ?? ID.create(), input, result)
      return yield* blocked(input, result)
    })

    const allows = Effect.fn("Permission.allows")(function* (input: AssertInput) {
      if (closed) return false
      return (yield* evaluateInput(input)).effect === "allow"
    })

    const reply = Effect.fn("Permission.reply")((input: ReplyInput) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const existing = pending.get(input.requestID)
          if (!existing) return yield* new NotFoundError({ requestID: input.requestID })
          yield* bus.publish(Permission.Event.Replied, {
            sessionID: existing.request.sessionID,
            requestID: existing.request.id,
            reply: input.reply,
          })

          if (input.reply === "reject") {
            yield* Deferred.fail(
              existing.deferred,
              input.message ? new CorrectedError({ feedback: input.message }) : new DeclinedError(),
            )
            pending.delete(input.requestID)
            yield* logReply(existing.request.id, input.reply)
            for (const [id, item] of pending) {
              if (item.request.sessionID !== existing.request.sessionID) continue
              if (item.request.source?.messageID !== existing.request.source?.messageID) continue
              yield* bus.publish(Permission.Event.Replied, {
                sessionID: item.request.sessionID,
                requestID: item.request.id,
                reply: "reject",
              })
              // Feedback applies to the whole batch, so parallel asks don't end the step.
              yield* Deferred.fail(
                item.deferred,
                input.message ? new CorrectedError({ feedback: input.message }) : new DeclinedError(),
              )
              pending.delete(id)
              yield* logReply(item.request.id, "reject")
            }
            return
          }

          const save = existing.request.save
          if (input.reply === "always" && save?.length) {
            yield* saved.add({
              projectID: location.project.id,
              action: existing.request.action,
              resources: save,
            })
          }
          // A session approval grants the engine-selected scope, never a pattern supplied by the
          // client or invented by the reviewer. A request with no safe scope is a one-time decision.
          const sessionResources = input.reply === "session" ? (existing.request.scope?.resources ?? []) : []
          const grantRoot = sessionResources.length ? yield* sessionRoot(existing.request.sessionID) : undefined
          if (sessionResources.length && grantRoot !== undefined) {
            grants.set(
              grantRoot,
              merge(
                grants.get(grantRoot) ?? [],
                sessionResources.map((resource) => ({
                  action: existing.request.action,
                  resource,
                  effect: "allow" as const,
                })),
              ),
            )
          }
          // What the caller is told. A session reply reports the scope that is now granted, so a
          // caller keeping its own authority can mirror it instead of guessing; everything else is
          // reported as what it is. `scope` is read from the request row, never from the reply.
          const settled: Permission.Result =
            sessionResources.length && existing.request.scope
              ? { reply: "session", scope: { ...existing.request.scope, resources: [...sessionResources] } }
              : { reply: input.reply === "always" ? "always" : "once" }
          yield* Deferred.succeed(existing.deferred, settled)
          pending.delete(input.requestID)
          yield* logReply(existing.request.id, input.reply)
          if (input.reply === "once") return
          if (input.reply === "always" && !save?.length) return
          if (input.reply === "session" && !sessionResources.length) return

          for (const [id, item] of pending) {
            if (item.request.metadata?.required === true) continue
            // A session grant settles pending asks across the tree that approved it. Project-wide
            // saved rules can settle pending asks everywhere.
            if (grantRoot !== undefined && (yield* sessionRoot(item.request.sessionID)) !== grantRoot) continue
            const result = yield* evaluateInput({ ...item.request, agent: item.agent }).pipe(
              Effect.catchTag("Session.NotFoundError", () => Effect.undefined),
            )
            if (result?.effect !== "allow") continue
            yield* bus.publish(Permission.Event.Replied, {
              sessionID: item.request.sessionID,
              requestID: item.request.id,
              reply: input.reply,
            })
            yield* Deferred.succeed(
              item.deferred,
              input.reply === "session" && item.request.scope
                ? { reply: "session" as const, scope: { ...item.request.scope } }
                : { reply: input.reply === "always" ? ("always" as const) : ("once" as const) },
            )
            pending.delete(id)
            yield* logReply(item.request.id, input.reply)
          }
        }),
      ),
    )

    const list = Effect.fn("Permission.list")(function* () {
      return Array.from(pending.values(), (item) => item.request)
    })

    const get = Effect.fn("Permission.get")(function* (id: ID) {
      return pending.get(id)?.request
    })

    const forSession = Effect.fn("Permission.forSession")(function* (sessionID: SessionSchema.ID) {
      return Array.from(pending.values(), (item) => item.request).filter((request) => request.sessionID === sessionID)
    })

    // Standalone asks have no awaiting fiber, so a Session delete must reject them at the owner.
    yield* bus.subscribe(SessionEvent.Deleted).pipe(
      Stream.runForEach((event) =>
        InteractionSettlement.settle({ sessionID: event.data.sessionID, permission: { forSession, reply } }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )

    return Service.of({ ask, assert, assertNotDenied, allows, reply, get, forSession, list, nested, close })
  }),
)

// A configured `*` / `*` ask matches every resource and decides nothing, so it is the fallback in
// everything but name. Reporting it as the winning rule would hide that no specific rule applied.
function blanketAsk(rule: Permission.Rule) {
  return rule.effect === "ask" && rule.action === "*" && rule.resource === "*"
}

// The rule that actually denied `action` on one of `resources`: the effective policy's own last
// matching deny, so a denial line names the rule a person can change instead of the request text.
function denyRule(
  action: string,
  resources: readonly string[],
  policy: PermissionPolicy.Policy,
  options?: PermissionPolicy.EvaluateOptions,
) {
  for (const resource of resources) {
    const rule = PermissionPolicy.evaluate(policy, action, resource, options)
    if (rule.effect === "deny") return rule
  }
  return undefined
}

// Tools copy optional inputs straight into metadata, nested objects included; undefined values are not JSON
// and would fail the HttpApi response encoder when clients list pending requests.
function withoutUndefined(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, isRecord(value) ? withoutUndefined(value) : value]),
  )
}

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [
    Bus.node,
    Config.node,
    Environment.node,
    Location.node,
    Machines.node,
    Agent.node,
    SessionStore.node,
    PermissionSaved.node,
    PluginHooks.node,
  ],
})
