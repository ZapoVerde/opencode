# OpenCode Security Principles — Local Patch

This document patches `SECURITY.md` for this deployment. Upstream treats the permission system as a UX feature and explicitly not a sandbox. Here it is part of the boundary: the agent runs against real data, real containers, and a door, and the policy is expected to hold when the agent is wrong or compromised. Where the two disagree, this document governs the local deployment.

The door's own invariants are in `pc-door/docs/door_principles.md`. This is the cross-cutting view between OpenCode, the door, and the deploy. It does not repeat the door's principles; it says how the two authorities meet.

This is also the central area for security decisions. When a new operation is found, it is added to the register here before it is implemented. The document is the *why*; the register is the *what*; the deviations are the *where the code is still short*.

---

## What a Principle Is

**A principle is an enduring statement of design intent.** It says what must be true and why it matters — not how it is currently implemented. A principle should survive a complete rewrite: if the same property can be achieved another way, the principle still holds.

**A principle is not:** a description of functions or paths, a code recipe, a rule syntax, a static analysis check, or a status report. When a principle names a system, that system illustrates the principle; it is not the principle.

If you find yourself writing "call X" or "put the rule in Y", move that detail into code comments or documentation. If you find yourself writing "we do not do this yet", that is a ticket, not a principle.

---

## The Unit is the Operation

An asset is what can be lost. An **operation** is what can be done. Sensitivity is a property of the operation: what it touches, what happens if it is wrong, whether it can be undone.

A sensitive operation is not automatically protected. A protective posture is chosen, and the choice is recorded:

- **prevent** — remove the capability: no socket, no exec, no host bind, a closed schema, a deny.
- **gate** — a person answers: a red request, an irreversible action, a secret read.
- **scope** — a grant or a session covers this exact subject: a root, a directory, a file, a command.
- **allow + record** — it runs on the grant, with an audit line.
- **recover** — a backup, an old volume, a rollback exists.
- **accept** — no measure; this is a risk decision, written down.

Sensitive without a posture is a wish. The register below is the record of the choices; a missing entry is unfinished, not implicitly allowed.

---

## Principles

### 1. The Governed Agent Must Not Edit the Governor

The permission policy, the grant table and its seed, the plugin that exposes tools, the token digests, and the record are operator-owned. If the agent can write them — or restart the service to apply a write — the policy is advice, not a boundary.

Changing the authority is the highest-sensitivity operation on the host. It is never granted. The test is not intent; it is whether the filesystem and the process let the governed agent change the thing that governs it.

### 2. Every Sensitive Operation Has One Chosen Posture, Written Down

The register is the central area. A new operation is added there first: what it touches, what happens if it is wrong, whether it can be undone, and the chosen posture. An operation with no entry is unclassified, and an unclassified operation is not allowed to become load-bearing by accident.

### 3. Prevent by Capability, Gate by Irreversibility, Scope by Subject, Record by Default

Prefer removing the capability to asking about it. Gate what cannot be undone through the system. Scope what can. Record everything either way.

A text match is the weakest measure. It is never the only measure for a credential: a command can mention a name without reading the file, and a path can be reached without naming it. Name lists are a fallback for a registry the door cannot see, not the primary boundary.

### 4. One Authority per Boundary

The same question must not be answered by a policy rule, a shell scanner, a risk label, and a reviewer. The decision is made once, on the resolved resource, and every display derives from it.

A compose file the caller can write is either impossible or gated with the file's identity. Key work and socket work each have one home. If two layers can disagree, the disagreement is the defect.

### 5. The Record Is Not Writable by the Governed

Audit, operations, slips, and the deploy queue are append-only and operator-owned. An agent that can edit the log has no record. A record that can be rewritten is a log with a suggestion in it.

### 6. A Grant Is Capability; an Approval Is for What Cannot Be Undone

Reversible work runs on a scope. Irreversible work gets a person. Approval fatigue is worse than no prompt, because it looks like a control.

A session grant is bounded to its subject and dies with the session. A lease is the deliberate way to amortise an approval; it is not a way to stop asking.

### 7. Read Secrets by Content, Not by a Name in a Command

Ciphertext may be read; plaintext and keys are gated. A command that mentions a file is not a read; a path that resolves to a secret is. The decision belongs to the resolved resource, not the text that happened to contain it.

An encrypted file is not a plaintext leak. A file named `.env` is configuration; a decrypted `.env` is a secret. The content and location decide, not the suffix alone.

### 8. The Boundary Spans OpenCode, the Door, and the Deploy

No layer may claim a property it does not enforce. When documentation and code disagree, the code is the deviation.

The deploy's key work and socket work are separate homes. A script that needs both is a seam, not a boundary. A sandbox that has the key but not the socket, and a door that has the socket but not the key, is a deliberate split — provided the handoff is explicit.

### 9. Recovery Is a Measure

Backups, old volumes, and the old stack are part of protection, not an afterthought. An operation that cannot be undone needs a route back. The backup's age is a security fact, not an operational nicety.

### 10. A Deviation Is a Ticket, Not a Softened Principle

When the code cannot meet a principle, the principle stays and the gap is a ticket. The register records the chosen posture; the deviations record where the implementation is short. The principles are not edited to accommodate a deviation; if they are, the next reader has no way to tell which sentence is true.

### 11. Autonomy Is the Default; Gate Only the Worst Outcome

The agent exists to act. A card is a cost paid by the person, not a safety property: a prompt for a reversible mistake teaches the person to click through, and that habit is what fails on the one card that matters.

The policy therefore asks only when the outcome is one of:

- irreversible loss of unique data — a live volume or database, untracked work with no backup, rewritten history, a deleted remote;
- credential exposure — plaintext keys, tokens, or secret contents leaving their boundary;
- a change to the authority — policy, grants, plugin, record, or the path that deploys them;
- an unrecoverable remote side effect — force push, protected branch, publish, remote delete;
- loss of the record or the recovery path — the audit, the backups, the ability to regain control.

Everything else runs, is recorded, and is made recoverable: trash for deletes, git for tracked edits, branch scope for pushes, backups for data. A rule that cannot name one of these outcomes is not a gate; it is accident prevention, and it belongs in the allow-and-record set or behind a recovery mechanism.

This is the test for every rule: name the worst outcome, or remove the ask.

---

## The Register — Seed

The chosen posture for the operations identified so far. This is policy, not a recipe; the implementation lives in the door and the OC policy.

| operation | posture | why |
|---|---|---|
| Read host data (documents, photos) | scope | privacy; a root, not a prompt |
| Read a plaintext secret or key | gate | a leak cannot be undone |
| Read ciphertext or a config `.env` | allow + record | encrypted or non-secret; the key is the boundary |
| Write config, spec or compose | prevent or gate | the file is a capability |
| Create / run a container | prevent the dangerous vocabulary; scope | flags are the boundary |
| Compose build / run | allow on the file's own terms | a declared service, no caller command |
| Compose recreate | gate | it starts a file the caller may write |
| Stop / remove / restart | allow; the authority itself gated | reversible, except when it removes the ability to undo |
| Delete | scope by blast radius; recover | scratch and `.tmp` are cheap; tracked work is git-restorable; live data is not |
| Exec / daemon socket | prevent | host root |
| Read GitHub state | allow + record | read-only; it changes nothing remote |
| Push commits | scope by branch; gate protected | a feature branch is revertible; main, force, delete and mirror are not |
| Publish / mutate GitHub | gate | merges, publishes and remote deletes are visible and hard to undo |
| DB migration / restore | gate + recover | schema and data |
| Change the authority (policy, grants, plugin, record) | prevent; operator-only | the governor |
| Approve / issue a grant | operator-only | the authority |
| Read the audit | allow | the record |
| Write the audit | prevent | the record |

## Deviations — Tracked

These are violations of the principles, not principles. Each is a ticket; the principles are not softened to match.

- `tick_402504233dc0410aa3a2` — the OC server still runs from agent-writable source; a self-restart can apply a rewrite. The door remains the boundary; OC’s own permissions are advisory until the server is pinned or its source is read-only.
- `tick_cbaa974c8ae243ecb14b` — `compose_recreate` is red but its approval is not digest-bound; it obeys whatever file is on disk at execution.
- `tick_f0107c111a444bd0a28b` — the deploy needs a terminal because key and socket work are coupled.
- `tick_5c44797ce3bf42059bd1` — the door holds the daemon socket for compose; the gate is defence in depth, not the only holder.

## Presenting a Red Action

A red action is only a control if the person can answer it. When one is required:

- The tool returns the door's approval URL and operation id immediately. Put the URL in the message as a **normal clickable link**, not a code block and not a bare paste. A link that has to be copied is a link that gets missed.
- Say in one sentence what it authorizes and what will change. The link answers the action; the sentence tells the person what they are answering.
- The door runs the stored action once when the person clicks. Do not start a watcher, poll for the approval, spend a slip, or call the verb again. Read the result with `pc_door_operation` using the operation id from the approval. If the challenge expires, offer a fresh link and say plainly that nothing ran. Never imply the action ran before the operation record says so.
- A grant is capability, not approval. When someone asks “do you have a grant?”, the answer is yes for the verb and no for the red action; the click is still required.

## Maintaining This Document

- **New operation:** add a row to the register with a posture. If the measure does not exist, open a ticket; if the risk is accepted, say so and why.
- **New verb or rule:** cite the operation class. A verb or rule with no class is unfinished.
- **New ask:** name the worst outcome from Principle 11 that it prevents. If it cannot, the ask is a bug in the policy, not a principle.
- **New deviation:** add it with a ticket. Do not weaken a principle to make the code look compliant.
- **When the register grows:** move it to a machine-readable file and have the door and the OC policy tests cite the same IDs. Until then, this table is the source of truth.

The point of the document is not to describe the system. It is to make the next decision — which operation to protect, and how — a deliberate one.
