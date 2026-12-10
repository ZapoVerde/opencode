# Autonomy pass contract

Ticket: `tick_e89d050b40564e2ea7d8`. First pass only. The trash/restore path is a separate ticket
(`tick_...` for trash) and is **not** in this build; an untracked non-scratch delete still asks.

## Goal

Stop asking about actions whose worst outcome is recoverable, while keeping the card for the five
worst outcomes in `SECURITY-PRINCIPLES.md` Principle 11. The decision belongs in the shell plugin,
on the resolved command/targets, not in a new glob list.

## New actions and meaning

The shell plugin may classify one shell statement into a narrower action. The policy's first rule is
`* * allow`, so these are allowed unless a later explicit rule names them; that is deliberate. The
classifier is the boundary.

| action | when | why |
|---|---|---|
| `delete_tracked` | every delete target is a git-tracked file in the target repo | `git restore` is the undo; no data is lost |
| `shell_push` | `git push` to a non-protected branch, no force/delete/mirror/no-verify, local target | revertible remote change |
| `shell_read` | a read-only `gh` invocation (see below), local target | changes nothing remote |

Everything else keeps its current action: `shell` for mutations/unclassifiable commands, `delete`
for untracked or `.tmp` paths (`.tmp` is already allowed by policy), `read`/`edit` for paths.

## Invariants

1. **Deny before allow.** For every classified request, run `assertNotDenied` with the original
   action first. A `delete` deny must block a `delete_tracked`; a `shell` deny must block a
   `shell_push`. A deny is never bypassed by a narrower allow.
2. **`shell_read` is the deliberate exception for the read-only GitHub surface.** A `shell gh *`
   deny (the subagent sandbox) must not block `gh auth status` or a GET `gh api`; mutations stay
   `shell`, so the same deny blocks them. State this in the code comment and test it.
3. **Tracked means git-tracked in the target working tree.** Run `git -C <cwd> ls-files
   --error-unmatch -- <path>` for local targets only. If git is unavailable, the target is remote,
   the path is outside a repo, or any target is untracked, the set is not `delete_tracked`; it is
   `delete` (which still allows `.tmp` by policy and asks otherwise).
4. **Push classification is conservative.** Protected branch names: `main`, `master`, `production`,
   `prod`, `release`. A push whose target ref (the remote side, not just the current branch) is
   protected, or whose command carries `--force`, `-f`, `--delete`, `--mirror`, `--no-verify`, or a
   refspec that cannot be parsed, stays `shell` (ask/deny). A bare `git push` with a protected
   current branch stays `shell`. A feature branch is `shell_push`.
5. **`gh` reads are an allow-list.** Reads: `gh auth status`, `gh repo view`, `gh pr view|list|status|checks|diff`,
   `gh issue view|list`, `gh run view|list`, `gh release view|list`, `gh search`, and `gh api` with
   no mutation flag. `gh api` is a mutation when it carries `-X`/`--method` with anything other than
   GET/HEAD, or `-f`/`--field`/`-F`/`--input`. Everything else is `shell`.
6. **Remote targets keep the ask.** The classifier never runs git or assumes a local path for a
   remote machine target.
7. **One decision, recorded.** The classified action is what the permission log records; the app
   label can default. No second classifier in the UI.

## Where to work

- `packages/core/src/tool/plugin/shell.ts`: classify the parsed statements before the
  `assertNotDenied`/`assert` passes. The parsed `requests` and the local `namedByCommand`/`deletes`
  give the command and targets.
- A new pure module under `packages/core/src/shell/` for the classifiers if that keeps the plugin
  readable; no Effect needed for the pure parts.
- Tests in `packages/core/test/tool-shell.test.ts` and a focused classifier test. Use a temp git
  repo for tracked/untracked and branch cases; fake the permission service as the existing tests do.
- Do not edit the live policy (`/config/workspace/stacks/opencode2/data/config/opencode`), the door,
  the plugin source under `/config/workspace/opencode2-pc-door`, or the app labels. Do not commit,
  push, restart, or rebuild.

## Tests to add

- tracked file `rm` → one `delete_tracked` allow; no card.
- untracked non-`.tmp` file `rm` → `delete` ask (still a card).
- `.tmp` file `rm` → `delete` allow (the live rule; no card).
- mixed tracked + untracked → tracked part allowed, untracked asks; no double card.
- a `delete` deny blocks a tracked delete (`assertNotDenied`).
- feature-branch `git push` → `shell_push` allow; protected `main` → `shell` ask; `--force` →
  `shell` (ask or deny per policy); `--delete`/`--mirror` → `shell` (deny per policy).
- a `shell` push deny blocks `shell_push` in a subagent.
- `gh auth status` and a GET `gh api` → `shell_read` allow even with a `shell gh *` deny; `gh api -X
  POST` and `gh pr merge` → `shell` (ask/deny).
- remote target: no git run, no narrower action.

Run `cd packages/core && bun run test test/tool-shell.test.ts` and the classifier test, plus
`bun run typecheck:tsc`; report exact counts and any deviation.

## Out of scope

- Trash/restore for untracked deletes (separate ticket).
- Changing the live policy or the general agent's `gh *` deny; the `shell_read` action is the scoped
  read path. If the subagent's `shell gh *` deny still blocks reads because `assertNotDenied` is
  called with `shell`, fix it by using `shell_read` for the deny pass or document why not.
- Protected branch names are a constant for now; do not add a UI.
