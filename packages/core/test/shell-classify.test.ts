import { describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { ShellClassify } from "@opencode/core/shell/classify"

const words = (command: string) => command.split(" ")

describe("ShellClassify.push", () => {
  it("reads a feature push with or without -C", () => {
    expect(ShellClassify.push(words("git push origin feature"))).toEqual({
      directory: undefined,
      remote: "origin",
      bare: false,
      branches: ["feature"],
    })
    expect(ShellClassify.push(words("git -C /repo push origin feature"))).toEqual({
      directory: "/repo",
      remote: "origin",
      bare: false,
      branches: ["feature"],
    })
  })

  it("uses the current branch for a bare or remote-only push", () => {
    expect(ShellClassify.push(words("git push"))).toEqual({ directory: undefined, bare: true, branches: [] })
    expect(ShellClassify.push(words("git push origin"))).toEqual({
      directory: undefined,
      remote: "origin",
      bare: true,
      branches: [],
    })
  })

  it("parses refspec destinations", () => {
    expect(ShellClassify.push(words("git push origin HEAD:refs/heads/feature"))?.branches).toEqual(["feature"])
    expect(ShellClassify.push(words("git push origin feature:other"))?.branches).toEqual(["other"])
  })

  it("leaves force, delete, mirror, no-verify, and unknown options as shell", () => {
    for (const command of [
      "git push --force origin feature",
      "git push -f origin feature",
      "git push --force-with-lease origin feature",
      "git push --delete origin feature",
      "git push origin --delete feature",
      "git push --mirror origin",
      "git push --no-verify origin feature",
      "git push --all origin",
      "git push origin +feature",
      "git push origin :feature",
      "git push origin feature:",
      "git push origin refs/tags/v1",
      "git push --porcelain origin feature",
      "git -c core.hooksPath=/tmp push origin feature",
      "git --git-dir=/tmp/repo push origin feature",
      "git push origin wild*",
    ])
      expect({ command, push: ShellClassify.push(words(command)) }).toEqual({ command, push: undefined })
  })

  it("is not a push for anything but git push", () => {
    expect(ShellClassify.push(words("git status"))).toBeUndefined()
    expect(ShellClassify.push(words("npm push origin feature"))).toBeUndefined()
  })

  it("keeps protected branches protected", () => {
    for (const branch of ["main", "master", "production", "prod", "release"])
      expect(ShellClassify.isProtectedBranch(branch)).toBe(true)
    expect(ShellClassify.isProtectedBranch("feature")).toBe(false)
    expect(ShellClassify.isProtectedBranch("refs/heads/main")).toBe(true)
    expect(ShellClassify.isProtectedBranch(undefined)).toBe(false)
  })
})

describe("ShellClassify.read", () => {
  it("allows the read-only gh surface", () => {
    for (const command of [
      "gh auth status",
      "gh auth status --hostname github.com",
      "gh repo view openai/opencode",
      "gh pr view 12",
      "gh pr list",
      "gh pr status",
      "gh pr checks 12",
      "gh pr diff 12",
      "gh issue view 1",
      "gh issue list",
      "gh run view 1",
      "gh run list",
      "gh release view v1",
      "gh release list",
      "gh search prs --owner=openai",
      "gh api repos/openai/opencode",
      "gh api -X GET repos/openai/opencode",
      "gh api --method=HEAD repos/openai/opencode",
    ])
      expect({ command, read: ShellClassify.read(words(command)) }).toEqual({ command, read: true })
  })

  it("keeps mutations and unknown subcommands as shell", () => {
    for (const command of [
      "gh api -X POST repos/openai/opencode/issues",
      "gh api --method DELETE repos/openai/opencode",
      "gh api -XPOST repos/openai/opencode/issues",
      "gh api -f title=x repos/openai/opencode/issues",
      "gh api --field=title=x repos/openai/opencode/issues",
      "gh api --raw-field title=x repos/openai/opencode/issues",
      "gh api -F title=@file repos/openai/opencode/issues",
      "gh api --input body.json repos/openai/opencode/issues",
      "gh auth status --show-token",
      "gh auth status -t",
      "gh api -X",
      "gh pr merge 12",
      "gh pr create",
      "gh repo clone openai/opencode",
      "gh release create v1",
      "gh auth login",
    ])
      expect({ command, read: ShellClassify.read(words(command)) }).toEqual({ command, read: false })
  })

  it("is not a read for anything but gh", () => {
    expect(ShellClassify.read(words("git status"))).toBe(false)
  })
})

describe("ShellClassify.scratch", () => {
  it("only treats the .tmp suffix as scratch", () => {
    expect(ShellClassify.scratch("notes.tmp")).toBe(true)
    expect(ShellClassify.scratch(".tmp")).toBe(true)
    expect(ShellClassify.scratch("notes.txt")).toBe(false)
    expect(ShellClassify.scratch("tmp/notes")).toBe(false)
  })
})

describe("ShellClassify.action", () => {
  const decide = (input: Parameters<typeof ShellClassify.action>[0]) => Effect.runSync(ShellClassify.action(input))
  const gitFor =
    (current: string, url = "https://github.com/ZapoVerde/repo.git", upstream?: string) =>
    (_cwd: string, args: readonly string[]) => {
      if (args[0] === "symbolic-ref") return Effect.succeed({ exitCode: 0, stdout: `${current}\n` })
      if (args[0] === "remote") return Effect.succeed({ exitCode: 0, stdout: `${url}\n` })
      if (args[0] === "rev-parse")
        return upstream
          ? Effect.succeed({ exitCode: 0, stdout: `${upstream}\n` })
          : Effect.succeed({ exitCode: 1, stdout: "" })
      return Effect.succeed({ exitCode: 1, stdout: "" })
    }

  it("never runs git or narrows a remote target", () => {
    let calls = 0
    const action = decide({
      words: words("git push origin feature"),
      local: false,
      cwd: "/repo",
      resolve: (directory) => directory,
      git: () => {
        calls++
        return Effect.die("git must not run for a remote target")
      },
    })
    expect(action).toBe("shell")
    expect(calls).toBe(0)
  })

  it("reads a local gh command without touching git", () => {
    let calls = 0
    const action = decide({
      words: words("gh auth status"),
      local: true,
      cwd: "/repo",
      resolve: (directory) => directory,
      git: () => {
        calls++
        return Effect.die("git must not run for a read")
      },
    })
    expect(action).toBe("shell_read")
    expect(calls).toBe(0)
  })

  it("classifies a feature push and refuses a protected current branch or target", () => {
    const base = { words: words("git push origin feature"), local: true, cwd: "/repo", resolve: (d: string) => d }
    expect(decide({ ...base, git: gitFor("feature") })).toBe("shell_push")
    expect(decide({ ...base, git: gitFor("main") })).toBe("shell")
    expect(decide({ ...base, words: words("git push origin main"), git: gitFor("feature") })).toBe("shell")
    expect(decide({ ...base, words: words("git push"), git: gitFor("main") })).toBe("shell")
    expect(decide({ ...base, words: words("git push"), git: gitFor("feature", undefined, "origin/feature") })).toBe(
      "shell_push",
    )
  })

  it("does not narrow a URL remote, a non-origin remote, or a non-GitHub origin", () => {
    const base = { words: words("git push origin feature"), local: true, cwd: "/repo", resolve: (d: string) => d }
    expect(
      decide({ ...base, words: words("git push https://evil.example/x feature"), git: gitFor("feature") }),
    ).toBe("shell")
    expect(decide({ ...base, words: words("git push upstream feature"), git: gitFor("feature") })).toBe("shell")
    expect(decide({ ...base, git: gitFor("feature", "https://gitlab.com/ZapoVerde/repo.git") })).toBe("shell")
    expect(decide({ ...base, git: gitFor("feature", "/tmp/remote.git") })).toBe("shell_push")
    expect(decide({ ...base, words: words("git push"), git: gitFor("feature", undefined, "upstream/feature") })).toBe(
      "shell",
    )
  })

  it("stays shell when the current branch cannot be read", () => {
    const action = decide({
      words: words("git push origin feature"),
      local: true,
      cwd: "/repo",
      resolve: (directory) => directory,
      git: () => Effect.succeed({ exitCode: 128, stdout: "" }),
    })
    expect(action).toBe("shell")
  })

  it("resolves a -C directory and passes it to git", () => {
    const seen = new Set<string>()
    const action = decide({
      words: words("git -C sub push origin feature"),
      local: true,
      cwd: "/repo",
      resolve: (directory) => `/repo/${directory}`,
      git: (cwd, args) => {
        seen.add(cwd)
        return gitFor("feature")(cwd, args)
      },
    })
    expect(action).toBe("shell_push")
    expect([...seen]).toEqual(["/repo/sub"])
  })
})
