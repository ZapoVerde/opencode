import { describe, expect, test } from "bun:test"
import type { PermissionRequest } from "@opencode/client/promise"
import { permissionReviewPrompt } from "./permission-review"

// SAFETY: the fixture supplies every field the prompt reads; the cast lets each test override only
// the fields under test without restating the rest of the request shape.
const request = (overrides: Partial<PermissionRequest> = {}): PermissionRequest =>
  ({
    id: "per_1",
    sessionID: "ses_1",
    action: "read",
    resources: [".env"],
    ...overrides,
  }) as PermissionRequest

const agent = { id: "build", name: "Build" }

describe("permission review prompt", () => {
  test("includes the matched rule and keeps the reviewer out of approval", () => {
    const prompt = permissionReviewPrompt(
      request({
        cause: "rule",
        rule: { action: "read", resource: "*.env", effect: "ask" },
      }),
      agent,
    )

    expect(prompt).toContain("MATCHED RULE: read *.env ask")
    expect(prompt).toContain("You never approve or deny.")
    expect(prompt).toContain("Do not say allow or approve.")
  })

  test("says no specific rule matched when the request carries none", () => {
    expect(permissionReviewPrompt(request(), agent)).toContain("MATCHED RULE: (no specific rule matched)")
  })
})
