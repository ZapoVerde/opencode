# Autonomy pass

The principle: **the agent acts by default; a card is reserved for the worst outcomes.** This
directory stages the first rule change and records the next ticket.

## Principles

`/config/workspace/opencode2/SECURITY-PRINCIPLES.md` now has Principle 11: Autonomy Is the Default;
Gate Only the Worst Outcome. The register rows for deletes, reads, and pushes were updated; the
resolved audit deviation (`tick_8a`) was removed.

## Rule: `.tmp` deletes

The live policy still asks on every delete through `delete *`; the only delete allows are
`/tmp/opencode/*`, the release/baseline/coldstart/dibmigrate stack prefixes, and `*node_modules*`.

`opencode.json` here is the patched policy; `opencode.policy.patch` is the one-rule diff:

```json
{ "action": "delete", "resource": "*.tmp", "effect": "allow" }
```

It is appended, so it wins the last-match policy over `delete *`.

### Apply (where the policy is writable — dsh, or host with POLICY)

```bash
RESTART=1 bash /config/workspace/autonomy/apply-policy.sh
```

The script backs the policy up beside itself, adds the rule once, validates the JSON, and (with
`RESTART=1`) restarts `opencode2` so the session reconnects with the rule loaded. Without
`RESTART=1`, restart it yourself with `pc_door_restart opencode2` (amber).

### Verify

```bash
cd /config/workspace/opencode2
bun /config/workspace/autonomy/verify-policy.ts /config/workspace/autonomy/opencode.json
```

Expected: the three `.tmp` paths and `/tmp/opencode/scratch` are `allow`; the door source, door
state, and `src/index.ts` are still `ask`. The script prints `RESULT PASS`.

### Rollback

Restore the `.bak-<stamp>` file the apply script printed, then restart `opencode2`.

## Next ticket

`tick_e89d050b40564e2ea7d8` — recoverable deletes and scoped pushes:

- `.tmp`/scratch and git-tracked deletes run; untracked non-scratch deletes go to a trash path with a
  restore command, or ask when no trash exists.
- Feature-branch pushes run and are recorded; main/protected, force, delete and mirror are gated or
  denied.
- Read-only `gh` commands run; mutating GitHub calls are scoped and recorded.

The tests must show no ask for a `.tmp` delete or a feature-branch push, and still gate a force push
and a main-branch push.
