# Approval jobs contract

Status: staging for tick_40abeea435ab4573b3f1. The live trees stay read-only; this directory is a
copy an operator applies.

## Goal

A red door verb is not executed by the caller after an approval. The door executes it, once, when a
person clicks. The tool returns the link immediately and nothing waits in the agent process. That
makes one path for every red verb and lets a self-recreate finish even though the caller is the
container being recreated.

## Door: staging response

Every red verb with no live lease and no `x-door-slip` returns `403` immediately. Keep the existing
fields for one release and add one envelope:

```json
{
  "ok": false,
  "error": "approval-required",
  "challenge": { "id": "sl_...", "nonce": "...", "expires_at": "2026-12-10T...Z" },
  "approve_url": "https://door.aianvil.app/approve/<nonce>",
  "approval": {
    "id": "sl_...",
    "operation_id": "op_...",
    "verb": "compose_recreate",
    "subject": "opencode2",
    "url": "https://door.aianvil.app/approve/<nonce>",
    "expires_at": "2026-12-10T...Z",
    "args_hash": "<sha256 hex>"
  }
}
```

`operation_id` is generated when the challenge is staged and is the id the operation log will use.
It lets the caller ask for the result before the click.

## Door: slip state

A challenge must store the exact arguments it was staged with, alongside the existing `args_hash`.
Only red verbs reach this code, and their arguments are names, stack names, service names, digests
and paths — not credentials. `container_create` is amber and never stored. Enforce a small size cap
(for example 16 KiB) and refuse a challenge whose args are not JSON-serialisable.

The approval that `resolve()` mints carries the same `args`, `args_hash` and `operation_id`. The
`spend()` check stays exactly as it is: live, same principal, same verb, same subject, and
`hashArgs(args) === row.args_hash`. Door-side execution calls `spend()` with the stored args, so the
hash is the proof the person approved what runs.

Leases keep their current meaning. A lease is standing permission and is **not** executed when it is
minted; the caller still spends it. Only a one-shot approval executes on the click.

## Door: approval click

`POST /v1/approve` verifies the Cloudflare Access JWT, resolves the challenge, then:

1. If the choice minted a lease, return the existing confirmation and do not execute.
2. For a one-shot approval, call a new `executeApproved(slip)` owned by `createServer`:
   - Re-check `requiresApproval(verb, subject)`. A verb that is no longer red refuses.
   - Re-check `grants.allows(slip.principal, slip.verb)`. A revoked or expired grant refuses and
     records a refused operation end (start already written).
   - Re-run `preflight(verb, args)`. A refusal records the reason and does not run the handler.
   - `slips.spend({ id, principal, verb, subject, args })`. A failed spend refuses; do not execute.
   - Write the operation start line synchronously with the stored `operation_id` and
     `authority: { kind: "approval", id: slip.id }`, then launch the handler asynchronously.
   - Return the operation id to the approve page. The page says "Approved; the door is running it"
     (or the refusal reason) and can be closed. The handler's end line is written when it finishes.
   - A refusal revokes the approval. The page said nothing ran, so the same slip must not remain
     spendable by the legacy `x-door-slip` path.
3. A second click on the same nonce fails with the existing "already answered" reason and executes
   nothing.

The end line carries a bounded `meta.result` (the handler's return value as JSON), because the caller
no longer receives that value. It is the source `pc_door_operation` reads for a container name or a
build summary.

The start line must be written **before** the handler is launched. If the process dies mid-run, the
start without an end is the honest record, exactly as it is today.

`perform()` and `respond()` stay the one place that writes the end line and the audit line. Pass the
stored `operation_id` and approval id through so the log keeps its two-line shape.

## Door: result read

Add `GET /v1/operations/:id`. It returns one joined operation by id (the same shape as a row from
`/v1/operations`), or `404` when the id is unknown. It is bearer-authenticated and scoped to the
caller's own operations (match `principal`); the existing `/v1/operations` is deliberately grant-free,
so no verb is attached to this read either.

`/v1/operations` keeps working unchanged.

## Door: approve page

Update the confirmation copy: approved means the door is running it, not that the caller will. If
execution was refused synchronously (grant gone, bad hash, preflight), say that and why. The page
must never claim the action succeeded; the operation log is the result.

## Plugin: change tools

`change()` must not poll, spend, or wait. It calls the verb once:

- `ok` → return the data as today.
- `approval-required` with an envelope → return immediately:

```text
Approval needed for <verb>. Nothing has run yet.

[Approve <verb> <subject>](<url>)

The door runs it when you click. It expires at <iso> (about <n> minutes). No need to call again.
Use pc_door_operation with id <operation_id> to see the result.
```

Metadata: `{ approval_required: true, approval_url, approval_id, operation_id, expires_at }`.
A bare URL is not enough: the link must be Markdown so it is clickable and survives the chat.

Delete `waitForApproval`, the `since`/`slips` lookup and the spend-and-retry path from the tools. The
client may keep `slips()` but no tool uses it. The tool descriptions change from "opens an approval
and waits" to "opens an approval and returns the link; the door runs it".

## Plugin: operation read

Add a read tool `pc_door_operation`:

- input: `{ id: string }` or `{ limit?: number }`
- calls `GET /v1/operations/:id` or `/v1/operations?limit=`
- returns the joined operation text, including `outcome`, `detail`, `duration_ms` and `authority`
- description: "Read the door's operation record. After approving a change, call this with the
  operation id from the approval to see whether it ran."

It is green like the other reads and must not ask.

## Tests

Door (in the staging copy):

- A red request returns the envelope with `approval.url`, `approval.operation_id` and no execution.
- Clicking executes once; a second click does nothing; the operation has a start and an end.
- A revoked grant, a mutated args hash, and a failed preflight each refuse before the handler runs and
  leave a refused end line.
- A self-recreate simulation proves the handler is launched after the start line and the door is not
  the caller.
- Leases are still minted but not executed on the click.
- The challenge file does not store arguments for amber verbs (there is no challenge for them).

Plugin (in the staging copy):

- A red call returns immediately with a Markdown link and metadata; the fake door records exactly one
  call and no `/v1/slips` request.
- `pc_door_operation` maps the id and the list form.
- The old wait path is gone; a test that used to make an approval appear mid-wait must be rewritten
  to assert no polling.

## Security notes

- The door still cannot be approved by an agent: the only mint path is the JWT-verified approve
  route. Storing args does not change that.
- Stored args live in `slips.json` (mode 0600) and are removed by `sweep()` once spent, expired or
  revoked.
- The digest is still checked at spend; the stored args are a convenience for the door, never a
  substitute for the human's hash.
- A red verb executed from the approve route must re-check the grant and preflight. A click is not a
  standing capability.
