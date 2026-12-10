export * as ShellClassify from "./classify.js"

import { Effect } from "effect"

// Branch names whose remote side is shared: a push there is not a local, revertible change.
export const PROTECTED_BRANCHES = new Set(["main", "master", "production", "prod", "release"])

export const isProtectedBranch = (ref: string | undefined) => {
  if (!ref) return false
  const name = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref
  return PROTECTED_BRANCHES.has(name)
}

/** A simple local push. `branches` are the destination branches; empty means the current branch. */
export type Push = {
  /** The directory from `git -C <dir>`, relative to the command's cwd when not absolute. */
  readonly directory?: string
  /** The remote word after `push`: a name, a URL, or a path. Absent for a bare `git push`. */
  readonly remote?: string
  /** True when no refspec was given, so the current branch is the destination. */
  readonly bare: boolean
  readonly branches: ReadonlyArray<string>
}

/** Only the configured origin is a push this classifier treats as the user's own repo. */
const SAFE_REMOTE = "origin"
/** A push is only recoverable when it goes to the user's GitHub remote or a local path. */
const GITHUB_PUSH_URL = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/
const safePushUrl = (url: string) =>
  GITHUB_PUSH_URL.test(url) ||
  url.startsWith("file://") ||
  url.startsWith("/") ||
  url.startsWith("./") ||
  url.startsWith("../")

// Conservative branch names: a refspec that needs quoting, a wildcard, a range, or Git's looser
// syntax stays `shell`, where the configured rules can decide.
const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/

/** The destination branch for one refspec, or undefined when it is not one simple branch. */
const destination = (refspec: string) => {
  if (!refspec || refspec.startsWith("+") || refspec.startsWith("-")) return undefined
  if (refspec.includes("*")) return undefined
  const colon = refspec.indexOf(":")
  const source = colon === -1 ? refspec : refspec.slice(0, colon)
  const target = colon === -1 ? refspec : refspec.slice(colon + 1)
  // `:dst` deletes and `src:` also deletes the remote side; neither is a revertible push.
  if (!target) return undefined
  if (source === "") return undefined
  // A tag or any non-branch ref is not a branch push.
  if (target.startsWith("refs/") && !target.startsWith("refs/heads/")) return undefined
  const name = target.startsWith("refs/heads/") ? target.slice("refs/heads/".length) : target
  if (name === "HEAD" || !BRANCH.test(name)) return undefined
  return name
}

/**
 * Parse a local `git push` into its cwd override and destination branches. Anything that is not a
 * plain push returns undefined so the caller leaves the statement as `shell` and the policy decides.
 */
export function push(words: readonly string[]): Push | undefined {
  if (words[0] !== "git") return undefined
  let index = 1
  let directory: string | undefined
  // Only `-C` is understood before the subcommand. `-c`, `--git-dir`, and `--work-tree` can change
  // which repository or config runs, so they stay on the configured shell rules.
  while (index < words.length && words[index]?.startsWith("-")) {
    if (words[index] !== "-C" || words[index + 1] === undefined) return undefined
    directory = words[index + 1]
    index += 2
  }
  if (words[index] !== "push") return undefined
  const args = words.slice(index + 1)
  // Any option after `push` (including an unknown one) stays `shell`; this classifier only covers a
  // bare ref push, so a policy rule such as `git push *--all*` keeps its say.
  if (args.some((arg) => arg.startsWith("-"))) return undefined
  if (args.length === 0) return { directory, bare: true, branches: [] }
  const remote = args[0]
  const refspecs = args.slice(1)
  if (refspecs.length === 0) return { directory, remote, bare: true, branches: [] }
  const branches: string[] = []
  for (const refspec of refspecs) {
    const branch = destination(refspec)
    if (!branch) return undefined
    branches.push(branch)
  }
  return { directory, remote, bare: false, branches }
}

const READ_SUBCOMMANDS: Record<string, ReadonlySet<string>> = {
  auth: new Set(["status"]),
  repo: new Set(["view"]),
  pr: new Set(["view", "list", "status", "checks", "diff"]),
  issue: new Set(["view", "list"]),
  run: new Set(["view", "list"]),
  release: new Set(["view", "list"]),
}

const GET = /^(?:GET|HEAD)$/i

/** True when a `gh api` call only reads: no mutating method and no request body. */
const apiRead = (args: readonly string[]) => {
  let method: string | undefined
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === "-X" || arg === "--method") {
      method = args[++index]
      if (!method || !GET.test(method)) return false
      continue
    }
    if (arg.startsWith("--method=")) {
      method = arg.slice("--method=".length)
      if (!GET.test(method)) return false
      continue
    }
    if (arg.startsWith("-X") && arg.length > 2) {
      method = arg.slice(2)
      if (!GET.test(method)) return false
      continue
    }
    // `-f/--field/-F/--input` send a body, which makes even a "GET" endpoint a mutation.
    if (
      arg === "-f" ||
      arg === "--field" ||
      arg === "--raw-field" ||
      arg === "-F" ||
      arg === "--input" ||
      arg.startsWith("--field=") ||
      arg.startsWith("--raw-field=") ||
      arg.startsWith("--input=") ||
      (arg.startsWith("-f") && arg.length > 2) ||
      (arg.startsWith("-F") && arg.length > 2)
    )
      return false
  }
  return true
}

/** True for the read-only `gh` surface; every other subcommand stays `shell`. */
export function read(words: readonly string[]): boolean {
  if (words[0] !== "gh") return false
  if (words[1] === "search") return true
  if (words[1] === "api") return apiRead(words.slice(2))
  // `gh auth status --show-token` prints the credential; it is a credential read, not a status.
  if (words[1] === "auth") {
    if (words[2] !== "status") return false
    return !words
      .slice(3)
      .some((arg) => arg === "--show-token" || arg === "-t" || arg.startsWith("--show-token="))
  }
  const allowed = READ_SUBCOMMANDS[words[1] ?? ""]
  return allowed !== undefined && allowed.has(words[2] ?? "")
}

/** A scratch path the live policy already allows deleting; it stays `delete`, not `delete_tracked`. */
export const scratch = (resource: string) => resource.endsWith(".tmp")

type GitResult = { readonly exitCode: number; readonly stdout: string }
type Git = (cwd: string, args: readonly string[]) => Effect.Effect<GitResult>

/**
 * The action for one parsed statement. `local` is false on a remote target: the classifier must not
 * run git or assume a local path there, so the statement keeps its original `shell` action.
 */
export const action = (input: {
  readonly words: readonly string[]
  readonly local: boolean
  readonly cwd: string
  readonly resolve: (directory: string) => string
  readonly git: Git
}): Effect.Effect<"shell" | "shell_push" | "shell_read"> =>
  Effect.gen(function* () {
    if (!input.local) return "shell"
    if (read(input.words)) return "shell_read"
    const plan = push(input.words)
    if (!plan) return "shell"
    const cwd = plan.directory ? input.resolve(plan.directory) : input.cwd
    const head = yield* input.git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"])
    const current = head.exitCode === 0 ? head.stdout.trim() : undefined
    if (!current) return "shell"

    // A bare push inherits the branch's upstream remote. An unknown upstream is not a revertible
    // local change this classifier can vouch for, so it stays `shell`.
    let remote = plan.remote
    if (!remote) {
      const upstream = yield* input.git(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
      const value = upstream.exitCode === 0 ? upstream.stdout.trim() : ""
      const slash = value.indexOf("/")
      if (slash <= 0) return "shell"
      remote = value.slice(0, slash)
    }
    // Only the configured origin is the user's repo. A URL or an added remote is a new destination
    // and gets the policy card instead of an allow.
    if (remote !== SAFE_REMOTE) return "shell"
    const url = yield* input.git(cwd, ["remote", "get-url", remote])
    if (url.exitCode !== 0 || !safePushUrl(url.stdout.trim())) return "shell"

    const branches = plan.bare || plan.branches.length === 0 ? [current] : plan.branches
    // A protected current branch is as dangerous as a protected target: the push inherits it.
    return [current, ...branches].some(isProtectedBranch) ? "shell" : "shell_push"
  })
