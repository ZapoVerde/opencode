# Approval jobs: apply and verify

This directory stages ticket `tick_40abeea435ab4573b3f1`. The live trees are mounted read-only to
the agent, so nothing here is applied. The operator applies the door source, rebuilds the door, then
updates the plugin and restarts `opencode2`.

## What changed

A red verb no longer hands the approval back to the caller. The door stores the exact arguments with
the challenge, returns an approval envelope immediately, and on the verified click runs the stored
request once, writing the existing operation start/end pair. That is what lets a self-recreate finish
after the caller's container is gone.

The plugin returns the link immediately and stops polling. A new green `pc_door_operation` reads the
door's operation record, including the handler result on the end line.

Full contract: `CONTRACT.md`.

## Staging commits

| part | location | commits |
|---|---|---|
| door | `pc-door/`, branch `approval-jobs` | `4c9d92c`, `e5049a3` on `8273b69` |
| plugin | `opencode2-pc-door/`, branch `master` | `d552fd8`, `24e33bd`, `79b934f` on `d5dbcf5` |

Patches are `pc-door.patch` and `opencode2-pc-door.patch`. Tests at staging:

- door: `bun test` 197 pass, 0 fail; `bun run typecheck` clean
- plugin: `bun test` 9 pass, 0 fail; `bun run typecheck` clean

`verify.sh` reruns both suites.

## Apply (operator, on the host)

One command on the host does the source updates, the door rebuild and the `opencode2` restart:

```bash
bash /home/ubuntu/appdata/vscfiles/vscode-config/workspace/approval-jobs/apply.sh
```

It refuses if either live tree is read-only, backs up the door HEAD and the three plugin files, and
waits for `pc-door` to be healthy before restarting `opencode2`. The manual steps below are the same
work, for review.

### Break-glass without a host terminal

If you would rather use dsh, ask it to run the source-only script (it has the writable workspace):

```bash
bash /config/workspace/approval-jobs/apply-source.sh
```

Then from opencode2 call `pc_door_deploy_self` (red link) to let the door's deployer rebuild from the
patched source, and `pc_door_restart opencode2` (amber) to load the plugin. Do not call a red verb in
between.

Do the two source updates first, then the door rebuild and the `opencode2` restart back-to-back. The
old plugin waits for a slip the new door will already have spent, so a red call between the two is a
stuck call.

### 1. Back up and update the door source

```bash
cd /opt/stacks/pc-door
git rev-parse HEAD > /tmp/pc-door-pre-approval-jobs.rev
cp -a compose.yaml /tmp/pc-door-compose.pre-approval-jobs.yaml

git fetch /home/ubuntu/appdata/vscfiles/vscode-config/workspace/approval-jobs/pc-door approval-jobs
git merge --ff-only FETCH_HEAD
git log --oneline -3
```

If `--ff-only` refuses because the live branch moved, apply the patch instead:

```bash
git apply --check /home/ubuntu/appdata/vscfiles/vscode-config/workspace/approval-jobs/pc-door.patch
git apply /home/ubuntu/appdata/vscfiles/vscode-config/workspace/approval-jobs/pc-door.patch
```

### 2. Update the plugin source

The plugin directory is not a git repo, so copy the three changed files (a backup first):

```bash
cd /home/ubuntu/appdata/vscfiles/vscode-config/workspace/opencode2-pc-door
cp -a src/tools.ts /tmp/opencode2-pc-door-tools.ts.pre-approval-jobs
cp -a src/client.ts /tmp/opencode2-pc-door-client.ts.pre-approval-jobs
cp -a test/tools.test.ts /tmp/opencode2-pc-door-tools.test.ts.pre-approval-jobs

cp /home/ubuntu/appdata/vscfiles/vscode-config/workspace/approval-jobs/opencode2-pc-door/src/tools.ts src/tools.ts
cp /home/ubuntu/appdata/vscfiles/vscode-config/workspace/approval-jobs/opencode2-pc-door/src/client.ts src/client.ts
cp /home/ubuntu/appdata/vscfiles/vscode-config/workspace/approval-jobs/opencode2-pc-door/test/tools.test.ts test/tools.test.ts
```

Or apply `opencode2-pc-door.patch` with `patch -p1` / `git apply`.

### 3. Rebuild the door

Door-native path, from the agent once the source is merged:

```text
pc_door_deploy_self   → red link → click → the deployer runs build.sh and compose up -d --no-build
```

Host path:

```bash
cd /opt/stacks/pc-door
./build.sh
docker compose up -d --no-build
```

The deployer restarts the door. `opencode2` keeps running.

### 4. Restart `opencode2` to load the plugin

From the agent (amber, no link), or on the host:

```bash
pc_door_restart opencode2     # agent tool
docker restart opencode2      # host equivalent
```

The session drops and reconnects. This also loads the committed `tick_8a` permission audit.

### 5. Align the central rule

In `/home/ubuntu/appdata/vscfiles/vscode-config/workspace/opencode2/SECURITY-PRINCIPLES.md`,
“Presenting a Red Action” currently says the call waits for the click. After this change:

- the tool returns the door's `approval.url` and `operation_id` immediately;
- the person gets a Markdown link, never a code block and never a hand-rolled watcher;
- the door runs the stored request on the click;
- the result is read with `pc_door_operation`, not by re-calling the verb.

## Verify

Static:

```bash
/config/workspace/approval-jobs/verify.sh
```

Live, in order:

1. `pc_door_describe` still answers; the grant is unchanged.
2. `pc_door_compose_recreate { "stack": "door-probe" }` returns **immediately** with:
   - `Approval needed for compose_recreate. Nothing has run yet.`
   - `[Approve compose_recreate door-probe](https://door.aianvil.app/approve/...)`
   - `Use pc_door_operation with id op_... to see the result.`
   It must not wait or poll. Nothing has run yet.
3. Click the link. The page says “Approved; the door is running it (op_...)”.
4. `pc_door_operation { "id": "op_..." }` shows `outcome: "ok"`, a start and an end, and
   `meta.result`. The `door-probe` container is recreated.
5. Optional self-recreate: `pc_door_compose_recreate { "stack": "opencode2" }` returns the link and
   the session drops when clicked. After reconnect, `pc_door_operation` shows the result. This is
   the case the change exists for.

## Rollback

Door:

```bash
cd /opt/stacks/pc-door
git reset --hard "$(cat /tmp/pc-door-pre-approval-jobs.rev)"
./build.sh && docker compose up -d --no-build
```

Plugin: copy the three `/tmp/opencode2-pc-door-*.pre-approval-jobs` files back, then
`docker restart opencode2`. A pending challenge loads as expired after a door restart; nothing runs.

## Residuals

- Leases are still standing permission and are spent by the caller; the click mints them but does not
  execute them.
- `GET /v1/operations/:id` is bearer-authenticated and principal-scoped, with no verb grant, matching
  the existing `/v1/operations`.
- `compose_recreate` is still not digest-bound (`tick_cbaa974c8ae243ecb14b`).
- The door still executes `compose_up` on its own stack if a person approves it; that can restart the
  executor mid-operation. The start line without an end is the honest record.
