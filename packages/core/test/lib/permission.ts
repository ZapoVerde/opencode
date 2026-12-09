import { Permission } from "@opencode/core/permission"
import { Effect, Layer } from "effect"

export const permissionLayer = (overrides: Partial<Permission.Interface> = {}) =>
  Layer.mock(Permission.Service, {
    close: Effect.void,
    nested: () => Effect.void,
    // The shell tool checks hard denies across the batch before staging any ask. A stub that only
    // overrides `assert` must still settle that pre-pass as "not denied".
    assertNotDenied: () => Effect.void,
    ...overrides,
  })

export const permissionService = (overrides: Partial<Permission.Interface> = {}) =>
  Effect.runSync(
    Effect.gen(function* () {
      return yield* Permission.Service
    }).pipe(Effect.provide(permissionLayer(overrides))),
  )

/**
 * A settled decision for a test stub. `assert` resolves with the reply the person gave, so a fake
 * has to pick one; defaulting to `once` keeps the existing "it was allowed" expectation and makes
 * a test that cares about a granted scope say so explicitly with `session(...)`.
 */
export const allowed = (reply: Permission.Result["reply"] = "once"): Permission.Result => ({ reply })

/** A settled decision that carries the scope a `session` reply grants. */
export const session = (scope: NonNullable<Permission.Result["scope"]>): Permission.Result => ({
  reply: "session",
  scope,
})
