import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Permission } from "@opencode/core/permission"

const shell = (resources: string[]) => ({ action: "shell", resources })

describe("permission session scope", () => {
  test("groups a command into the narrowest safe family", () => {
    expect(Permission.scope(shell(["git status --porcelain"]))).toMatchObject({
      id: "git-read",
      label: "read-only git",
    })
    expect(Permission.scope(shell(["git status", "git diff --stat"]))).toMatchObject({ id: "git-read" })
    expect(Permission.scope(shell(["bun test src/date.test.ts"]))).toMatchObject({ id: "test" })
    expect(Permission.scope(shell(["bun run lint"]))).toMatchObject({ id: "lint" })
    expect(Permission.scope(shell(["tsc --noEmit"]))).toMatchObject({ id: "build" })
  })

  test("offers a risky command as an exact session grant, never a prefix", () => {
    expect(Permission.scope(shell(["npm publish"]))).toEqual({
      id: "command",
      label: "this command",
      resources: ["npm publish"],
    })
    expect(Permission.scope(shell(["git push origin dev"]))).toEqual({
      id: "command",
      label: "this command",
      resources: ["git push origin dev"],
    })
    expect(Permission.scope(shell(["rm -rf build"]))).toEqual({
      id: "command",
      label: "this command",
      resources: ["rm -rf build"],
    })
    expect(Permission.scope(shell(["docker compose up -d"]))).toEqual({
      id: "command",
      label: "this command",
      resources: ["docker compose up -d"],
    })
    // A batch that reaches scope directly names both statements; the shell tool now asks per
    // statement, so this is only the shape a caller can still produce.
    expect(Permission.scope(shell(["git status", "npm publish"]))).toEqual({
      id: "command",
      label: "these commands",
      resources: ["git status", "npm publish"],
    })
  })

  test("grants package installs as their own family", () => {
    expect(Permission.scope(shell(["bun install"]))).toMatchObject({
      id: "install",
      label: "package installs",
    })
  })

  test("scopes a web fetch to the site", () => {
    expect(Permission.scope({ action: "webfetch", resources: ["https://example.com/docs"] })).toEqual({
      id: "site",
      label: "this site",
      resources: ["https://example.com/*"],
    })
  })

  test("scopes a secret read to the directory that asked, never a system tree", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "opencode-read-scope-"))
    try {
      mkdirSync(path.join(directory, "bigbrain-secrets"), { recursive: true })
      writeFileSync(path.join(directory, "bigbrain-secrets", "secrets.enc.env"), "")
      mkdirSync(path.join(directory, ".secrets"), { recursive: true })

      expect(
        Permission.scope({ action: "read", resources: ["bigbrain-secrets/secrets.enc.env"] }, { directory }),
      ).toEqual({
        id: "read",
        label: "reads in bigbrain-secrets",
        resources: ["bigbrain-secrets/*", "bigbrain-secrets/secrets.enc.env"],
      })

      // A directory resource is its own subject: do not widen to its parent.
      expect(Permission.scope({ action: "read", resources: [".secrets"] }, { directory })).toEqual({
        id: "read",
        label: "reads in .secrets",
        resources: [".secrets/*", ".secrets"],
      })

      // Two files in one directory ask for that directory once.
      expect(
        Permission.scope(
          {
            action: "read",
            resources: ["/tmp/opencode/oldsecret/a.env", "/tmp/opencode/oldsecret/b.env"],
          },
          { directory },
        ),
      ).toEqual({
        id: "read",
        label: "reads in oldsecret",
        resources: ["/tmp/opencode/oldsecret/*", "/tmp/opencode/oldsecret/a.env", "/tmp/opencode/oldsecret/b.env"],
      })

      // A bare file name has no narrower directory, so it is granted exactly.
      expect(Permission.scope({ action: "read", resources: [".env"] }, { directory })).toEqual({
        id: "read",
        label: "these files",
        resources: [".env"],
      })

      // A system directory is not offered as a session subject; the exact file still is.
      expect(Permission.scope({ action: "read", resources: ["/etc/passwd"] }, { directory })).toEqual({
        id: "read",
        label: "these files",
        resources: ["/etc/passwd"],
      })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }

    // No session directory means no filesystem boundary to grant.
    expect(Permission.scope({ action: "read", resources: [".env"] })).toBeUndefined()
  })

  test("keeps helper and tool scopes exact", () => {
    expect(Permission.scope({ action: "subagent", resources: ["explore"] })).toEqual({
      id: "helper",
      label: "this helper",
      resources: ["explore"],
    })
    expect(Permission.scope({ action: "mcp", resources: ["github:*"] })).toEqual({
      id: "tool",
      label: "this tool",
      resources: ["github:*"],
    })
  })

  test("scopes an unrecognised command to its exact statement on the first ask", () => {
    expect(Permission.scope(shell(['echo "=== board ==="']))).toEqual({
      id: "command",
      label: "this command",
      resources: ['echo "=== board ==="'],
    })
    expect(Permission.scope(shell(["cat a.txt", "tail -3"]))).toEqual({
      id: "command",
      label: "these commands",
      resources: ["cat a.txt", "tail -3"],
    })
  })

  test("leaves commands whose text would read as a wildcard a one-time decision", () => {
    expect(Permission.scope(shell(["rm -rf build/*"]))).toBeUndefined()
    expect(Permission.scope(shell(["cat file?.txt"]))).toBeUndefined()
  })

  test("scopes external directory work to the paths that asked", () => {
    expect(Permission.scope({ action: "external_directory", resources: ["/dev/*"] })).toEqual({
      id: "external",
      label: "external access",
      resources: ["/dev/*"],
    })
    expect(Permission.scope({ action: "external_directory", resources: ["/dev/*", "/tmp/*"] })).toEqual({
      id: "external",
      label: "external access",
      resources: ["/dev/*", "/tmp/*"],
    })
  })

  test("scopes an edit at the nearest project directory, never the worktree root", () => {
    const root = mkdtempSync(path.join(tmpdir(), "opencode-permission-scope-"))
    try {
      mkdirSync(path.join(root, "orchestrator", "src", "io"), { recursive: true })
      writeFileSync(path.join(root, "package.json"), "{}")
      writeFileSync(path.join(root, "orchestrator", "package.json"), "{}")
      mkdirSync(path.join(root, "plugins", "irc", "src"), { recursive: true })
      writeFileSync(path.join(root, "plugins", "irc", "package.json"), "{}")
      mkdirSync(path.join(root, "docs"), { recursive: true })
      writeFileSync(path.join(root, "README.md"), "")

      const edit = (resources: string[], directory = root) =>
        Permission.scope({ action: "edit", resources }, { directory, root })

      expect(edit(["orchestrator/src/io/types.ts"])).toEqual({
        id: "project",
        label: "edits in orchestrator",
        resources: ["orchestrator/*"],
      })
      expect(edit(["plugins/irc/src/client.ts"])).toEqual({
        id: "project",
        label: "edits in plugins/irc",
        resources: ["plugins/irc/*"],
      })
      // A directory without a project marker is still a directory grant, not a file grant.
      expect(edit(["docs/guide.md"])).toEqual({
        id: "project",
        label: "edits in docs",
        resources: ["docs/*"],
      })
      // A file at the worktree root has no narrower project boundary.
      expect(edit(["README.md"])).toBeUndefined()
      expect(edit(["/etc/passwd"])).toBeUndefined()
      expect(edit(["orchestrator/src/io/types.ts", "orchestrator/src/io/model.ts"])).toEqual({
        id: "project",
        label: "edits in orchestrator",
        resources: ["orchestrator/*"],
      })
      expect(edit(["orchestrator/src/io/types.ts", "plugins/irc/src/client.ts"])).toEqual({
        id: "project",
        label: "edits in these projects",
        resources: ["orchestrator/*", "plugins/irc/*"],
      })
      // A session already rooted at the project grants its own tree as "*", not the worktree.
      expect(edit(["src/io/types.ts"], path.join(root, "orchestrator"))).toEqual({
        id: "project",
        label: "edits in orchestrator",
        resources: ["*"],
      })
      // Without a session directory there is no filesystem boundary to grant.
      expect(Permission.scope({ action: "edit", resources: ["orchestrator/src/io/types.ts"] })).toBeUndefined()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
