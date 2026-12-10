# Authority runtime: the OC server runs from an operator-built binary

Ticket: `tick_402504233dc0410aa3a2` (the remaining hole in `stacks/pc-door/docs/authority.md`).

**Status: staged, operator-applied. Nothing here is committed, rebuilt, or restarted by the
agent.** The running stack's compose and Dockerfile live under `/config/workspace/stacks/opencode2`,
which is read-only to the agent by design.

## The hole

`opencode2` currently starts with:

```text
sh -c "mkdir -p /opencode2-state/... && bun install --frozen-lockfile &&
       exec bun run --cwd packages/cli src/index.ts serve --port 4097 --hostname 0.0.0.0"
```

with `/config/workspace` bind-mounted read-write. `/config/workspace/opencode2` is the live server
source. The agent can edit `packages/cli/src`, call the door's amber `container_restart opencode2`,
and the restarted server runs the agent's code — including the code that decides OC permissions.
The stack directory, the door, the OC config, the pc-door plugin, and the plugin `node_modules`
are already read-only; the runtime source is the remaining hole.

## The decision

Build the server into the image as a **bun-compiled standalone binary at a pinned commit**, and run
that binary. Do not run a checkout in the container.

A read-only bind of the same tree is rejected: the current start command runs `bun install`, which
must write `node_modules`, so a read-only source bind breaks startup; keeping `node_modules`
writable leaves an agent-writable code path; and the server would still be an interpreter reading
files under a path the agent can edit from its project mount. The compiled binary removes the
runtime source, the toolchain, and `node_modules` from the container entirely.

Three details make the artifact actually authoritative:

1. **The build sets `autoloadBunfig: false` and `autoloadDotenv: false`** (`packages/cli/script/build.ts`).
   A `bunfig.toml` with `preload = [...]`, or a `.env` in the working directory, cannot inject code
   into the server on a restart.
2. **The start directory is an empty, read-only image directory** (`/opt/opencode2-cwd`), not the
   agent's project. This also denies cwd `tsconfig.json` / `package.json` autoload. The server takes
   the project from the request's `location[directory]` / `x-opencode-directory`; the app already
   sends it (`packages/app/src/runtime/server/api.ts`).
3. **The browser app is baked into the nginx image from the same commit.** nginx no longer serves
   `/config/workspace/opencode2/packages/app/dist`, so an edit there cannot change what the
   operator's browser executes on `oc2.aianvil.app`.

The `/config/workspace` bind stays. It is the agent's project and tools; the server simply no longer
executes from it. There is no dedicated source bind to remove.

## Authority after the change

| surface | after the change |
|---|---|
| `/opt/opencode2/bin/opencode` | root-owned image file, `0755`; agent cannot write it |
| `/opt/opencode2/.authority-artifact` | root-owned `0444`: commit, source-tar SHA-256, binary SHA-256 |
| `/opt/opencode2-cwd` | root-owned `0555`, empty; the only cwd the server sees |
| `/config/workspace/opencode2` | still writable: the agent's project, including `packages/cli/src` and `packages/app/dist`; **not loaded** by the server |
| `/config/workspace/stacks/opencode2` | read-only; holds `opencode2-src.tar.gz`, `opencode2-src.commit`, the compose and Dockerfile |
| `/opencode2-state/config/opencode` | read-only; the OC config and plugin list |
| `/config/workspace/opencode2-pc-door` and its `node_modules` | read-only, unchanged |
| `/opencode2-state/{home,data,cache,state}` | writable: the server's own DB, sessions, usage and ticket DBs |
| other stacks under `/opt/stacks` | writable (parent mount); the door's red verbs still gate builds and ups |

**What a self-restart loads now:** the image's `/opt/opencode2/bin/opencode` (checked against the
manifest), the read-only OC config, the read-only pc-door plugin, and the read-only/unchanged plugin
`node_modules`. It does **not** load the live `packages/cli/src`, the live `packages/app/dist`, any
live `node_modules` for the server, or any `bunfig.toml`, `.env`, or `tsconfig.json` from the live
tree.

**What the agent can still write:** its project trees (`opencode2`, `opencode2-usage`,
`opencode2-tickets`, and other workspace files), its state under `/opencode2-state`, and other
stacks under `/opt/stacks`. It can still stop or restart containers within its grant; a restart is
now a denial-of-service lever, not a code-execution lever for the server. Residual in-process
surfaces that this change does **not** close are listed at the end.

## 1. Proposed `compose.yaml` changes

```diff
--- a/compose.yaml
+++ b/compose.yaml
@@ -1,6 +1,8 @@
 services:
   opencode2:
-    build: .
+    build:
+      context: .
+      target: runtime
     image: opencode2-agent:local
     container_name: opencode2
     restart: unless-stopped
@@ -20,6 +22,9 @@
       # suppress project config, or a writable cwd could supply a second config.
       OPENCODE_CONFIG_DIR: /opencode2-state/config/opencode
       OPENCODE_CONFIG_PROJECT_DISABLE: "1"
+      # The server image is read-only, so the updater has nothing it can write.
+      # The policy file also says "update": "disable"; this is defence in depth.
+      OPENCODE_DISABLE_AUTOUPDATE: "1"
       GH_CONFIG_DIR: /config/.config/gh
       PATH: /config/workspace/.tools/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
       GIT_CONFIG_COUNT: "1"
@@ -50,8 +55,11 @@
       # unchanged. Read-only: an agent decrypts with the key, it never rewrites it.
       - /home/ubuntu/appdata/vscfiles/vscode-config/secrets:/config/workspace/.secrets:ro
       - /home/ubuntu/appdata/vscfiles/vscode-config/.config/gh:/config/.config/gh:ro
-    working_dir: /config/workspace/opencode2
-    command: ["sh", "-c", "mkdir -p /opencode2-state/home /opencode2-state/data /opencode2-state/cache /opencode2-state/config /opencode2-state/state && bun install --frozen-lockfile && exec bun run --cwd packages/cli src/index.ts serve --port 4097 --hostname 0.0.0.0"]
+    # The project directory is a per-session location (x-opencode-directory);
+    # this is only the empty, read-only directory the server process starts in,
+    # so a cwd .env, bunfig.toml or tsconfig.json cannot be authored by the agent.
+    working_dir: /opt/opencode2-cwd
+    command: ["sh", "-c", "mkdir -p /opencode2-state/home /opencode2-state/data /opencode2-state/cache /opencode2-state/config /opencode2-state/state && exec /opt/opencode2/bin/opencode serve --port 4097 --hostname 0.0.0.0"]
     ports:
       - "127.0.0.1:4097:4097"
     networks:
@@ -97,7 +105,10 @@
     networks:
       - traefik-net
   opencode2-ui:
-    image: nginx:alpine
+    build:
+      context: .
+      target: ui
+    image: opencode2-ui:local
     container_name: opencode2-ui
     restart: unless-stopped
     environment:
@@ -111,7 +122,8 @@
         unset OPENCODE_SERVER_PASSWORD
         exec /docker-entrypoint.sh nginx -g 'daemon off;'
     volumes:
-      - /home/ubuntu/appdata/vscfiles/vscode-config/workspace/opencode2/packages/app/dist:/usr/share/nginx/html:ro
+      # The browser app is baked into this image from the pinned commit. No
+      # workspace path is mounted here, so the agent cannot change what nginx serves.
       - /opt/stacks/opencode2/ui.conf:/etc/nginx/templates/default.conf.template:ro
     networks:
       - traefik-net
```

The `opencode2-ui` container keeps its entrypoint, env, networks, labels, and the read-only
`ui.conf` bind. Its image becomes the locally built `opencode2-ui:local`, and the
`packages/app/dist` bind disappears.

## 2. Proposed `Dockerfile` changes

Replace the file with:

```dockerfile
# Shared system image: the agent's tools (docker CLI, Chromium libraries, bun)
# and the runtime libraries the compiled server needs. Neither the source tree
# nor node_modules reaches the final runtime image.
FROM node:22-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git docker.io unzip python3 make g++ node-gyp libicu72 liblttng-ust1 libnuma1 && rm -rf /var/lib/apt/lists/*
# Chromium runtime libraries so the agent can render pages and take screenshots
# with the Playwright browsers already cached under XDG_CACHE_HOME
# (/opencode2-state/cache/ms-playwright). Browsers are never baked into the image;
# only their shared libraries, plus fonts so text is not rendered as tofu. Keep
# this list aligned with `playwright install-deps chromium` for Debian bookworm.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcairo2 \
      libcups2 libdbus-1-3 libdrm2 libexpat1 libgbm1 libglib2.0-0 libnspr4 \
      libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 \
      libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
      fonts-liberation fonts-dejavu-core fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*
RUN groupadd -g 982 dockerhost && usermod -aG dockerhost node
ENV BUN_INSTALL=/usr/local/bun
# package.json pins bun@1.4.4; packages/script refuses to build on anything older.
RUN curl -fsSL https://bun.com/install | bash -s "bun-v1.4.4" && ln -s /usr/local/bun/bin/bun /usr/local/bin/bun && chmod -R a+rX /usr/local/bun
ENV PATH="/usr/local/bun/bin:${PATH}"

# Builder: the only stage that sees a source tree. It is discarded, so the
# final image contains a compiled binary and a manifest, not a checkout.
FROM base AS builder
# Operator-produced snapshot of a pinned commit. The build context is the stack
# directory, which the agent cannot write (see compose.yaml).
COPY opencode2-src.tar.gz opencode2-src.commit /tmp/opencode2-src/
RUN set -eux; \
    mkdir -p /opt; \
    tar -xzf /tmp/opencode2-src/opencode2-src.tar.gz -C /opt; \
    cd /opt/opencode2; \
    bun install --frozen-lockfile
# Pin channel and version so the build script never shells out to git (the
# archive has no .git) and the embedded version matches compose.
ENV OPENCODE_CHANNEL=beta \
    OPENCODE_VERSION=2.4.5
RUN cd /opt/opencode2 && bun run --cwd packages/cli script/build.ts --single
# One manifest binds the running executable to the operator's tarball and commit.
RUN set -eux; \
    bin=$(echo /opt/opencode2/packages/cli/dist/cli-linux-*/bin/opencode); \
    install -d /opt/opencode2/bin; \
    install -m 0755 "$bin" /opt/opencode2/bin/opencode; \
    find /opt/opencode2/packages/app/dist -name '*.map' -delete; \
    printf 'commit=%s\nsource_tar_sha256=%s\nbinary_sha256=%s\n' \
      "$(cat /tmp/opencode2-src/opencode2-src.commit)" \
      "$(sha256sum /tmp/opencode2-src/opencode2-src.tar.gz | cut -d' ' -f1)" \
      "$(sha256sum /opt/opencode2/bin/opencode | cut -d' ' -f1)" \
      > /opt/opencode2/.authority-artifact; \
    printf 'commit=%s\nindex_sha256=%s\n' \
      "$(cat /tmp/opencode2-src/opencode2-src.commit)" \
      "$(sha256sum /opt/opencode2/packages/app/dist/index.html | cut -d' ' -f1)" \
      > /opt/opencode2/packages/app/dist/authority-ui.txt

# Runtime: the compiled binary and its manifest. No source, no node_modules,
# no `bun run` of a checkout. bun stays because the usage and tickets services
# run their own `bun run web/server.ts` from the read-only workspace.
FROM base AS runtime
COPY --from=builder /opt/opencode2/bin/opencode /opt/opencode2/bin/opencode
COPY --from=builder /opt/opencode2/.authority-artifact /opt/opencode2/.authority-artifact
RUN set -eux; \
    chmod 0755 /opt/opencode2/bin/opencode; \
    chmod 0444 /opt/opencode2/.authority-artifact; \
    install -d -m 0555 -o root -g root /opt/opencode2-cwd
# The process starts here, not in the agent's project: an empty, read-only cwd
# cannot supply .env, bunfig.toml or tsconfig.json to the next restart.
WORKDIR /opt/opencode2-cwd
EXPOSE 4097

# Browser app: the same pinned build, served by nginx from image bytes.
FROM nginx:alpine AS ui
COPY --from=builder /opt/opencode2/packages/app/dist/ /usr/share/nginx/html/
```

The `base` stage changes bun from `1.4.2` to `1.4.4`. That is required: `packages/script/src/index.ts`
compares `process.versions.bun` against the root `packageManager` field (`bun@1.4.4`) and refuses the
build otherwise. The `usage` and `tickets` services share the image and will also run bun 1.4.4;
their source and `node_modules` are unchanged.

## 3. New `.dockerignore` in the stack directory

```text
# The build context is the operator-only stack directory. Only the Dockerfile
# and the pinned source snapshot are inputs; never send runtime state, secrets
# or backups to the daemon.
*
!Dockerfile
!opencode2-src.tar.gz
!opencode2-src.commit
```

Without this, `build: .` sends `data/` (state, the OC config, backups) and `.env` (provider keys,
the door token) to the Docker daemon as build context, even though the Dockerfile does not copy
them. This is a pre-existing leak that the change can close in the same edit.

## 4. Operator commands

Run these as the operator on the host (or a sibling operator container), **not** from inside
`opencode2`. The agent cannot write `/opt/stacks/opencode2`, so these are operator acts.

### 4.1 Snapshot the pinned commit

```bash
cd /opt/stacks/opencode2

# The commit you intend to run. The live tree is not automatically the pin:
# commit or choose a commit that contains the code you want.
SHA=$(git -C /config/workspace/opencode2 rev-parse HEAD)
git -C /config/workspace/opencode2 cat-file -e "${SHA}^{commit}"

# Optional: prove the commit exists on the remote you trust.
git -C /config/workspace/opencode2 branch -r --contains "$SHA" | head

git -C /config/workspace/opencode2 archive --format=tar --prefix=opencode2/ "$SHA" \
  | gzip -9 > opencode2-src.tar.gz
printf '%s\n' "$SHA" > opencode2-src.commit
chmod 0644 opencode2-src.tar.gz opencode2-src.commit
sha256sum opencode2-src.tar.gz
```

`git archive` reads the commit object, not the working tree, so the agent's uncommitted edits to
`/config/workspace/opencode2` do not enter the artifact. The archive has no `.git`; the build pins
`OPENCODE_CHANNEL` and `OPENCODE_VERSION` so it does not need one.

### 4.2 Save the old files and the old image

```bash
cd /opt/stacks/opencode2
ts=$(date +%Y%m%d-%H%M%S)
cp -a compose.yaml "compose.yaml.bak-before-runtime-pin-$ts"
cp -a Dockerfile "Dockerfile.bak-before-runtime-pin-$ts"
[ -f .dockerignore ] && cp -a .dockerignore ".dockerignore.bak-before-runtime-pin-$ts"
docker tag opencode2-agent:local "opencode2-agent:pre-runtime-pin-$ts" 2>/dev/null || true
printf 'backup suffix: %s\n' "$ts"
```

### 4.3 Write the new files

Apply the hunks from §1 and the replacement from §2, and create `.dockerignore` from §3. The
included `docs/authority-runtime-verify.sh` is the source for the verification script.

### 4.4 Build on the host

```bash
cd /opt/stacks/opencode2
docker compose -f compose.yaml build opencode2 opencode2-ui
```

This is an operator build from the operator-owned context. It is the long step (workspace install,
app build, CLI compile, ripgrep download); `compose_build` has a 15-minute door timeout, which is
one reason to build on the host. It starts nothing.

### 4.5 Apply: one red approval

Use the door:

```text
pc_door_compose_recreate { "stack": "opencode2" }
```

`compose_recreate` is red: a person approves `up -d` from the compose file on disk. Because the
stack directory is read-only to the agent, that file is operator-owned. The door recreates
`opencode2` and `opencode2-ui` from the images built in 4.4, and recreates `usage`/`tickets` because
their shared `opencode2-agent:local` image ID changed. The OC state is on `/opencode2-state` and
survives; the agent's connection drops and reconnects.

If you prefer the door to build too, `pc_door_compose_build { "stack": "opencode2" }` is a **second**
red approval, digest-bound to `compose.yaml`; that path is two approvals, not one.

Do not run `compose_recreate` from the agent. It is red for this reason.

### 4.6 Verify

```bash
# install the script into the operator-owned stack directory, read-only to the agent
install -m 0555 /config/workspace/opencode2/docs/authority-runtime-verify.sh \
  /opt/stacks/opencode2/verify-authority-runtime.sh

docker exec -u 1000 opencode2 bash /config/workspace/stacks/opencode2/verify-authority-runtime.sh
docker exec -u 1000 opencode2 /opt/opencode2/bin/opencode --version
```

The script prints `PASS`/`FAIL` per check and a final `RESULT`. The core checks are all PASS/FAIL;
the browser-app check is `SKIP` if `opencode2-ui` is unreachable.

Host-side read-only checks:

```bash
docker inspect opencode2 --format '{{join .Config.Cmd " "}}'
docker inspect opencode2 --format '{{range .Mounts}}{{.Source}} -> {{.Destination}} {{if .RW}}rw{{else}}ro{{end}}{{"\n"}}{{end}}'
docker inspect opencode2-ui --format '{{range .Mounts}}{{.Source}} -> {{.Destination}} {{if .RW}}rw{{else}}ro{{end}}{{"\n"}}{{end}}'
docker inspect opencode2 --format '{{.Image}}'
docker image inspect opencode2-agent:local --format '{{.Id}}'
```

Expected: `Config.Cmd` runs `/opt/opencode2/bin/opencode serve ...`; there is no mount over
`/opt/opencode2`; `opencode2-ui` mounts only `ui.conf` (read-only) and no workspace path; the
container image ID equals the image just built.

### 4.7 Prove a self-restart changes nothing

```text
pc_door_container_restart { "name": "opencode2" }
```

Then re-run 4.6. Both runs must be `RESULT PASS`, and the binary and image IDs must be unchanged.
The agent can make this amber call itself; that is the point — the restart is no longer a way to
load its edits.

## 5. Verification script

The same script is staged at `/config/workspace/opencode2/docs/authority-runtime-verify.sh`.

```bash
#!/usr/bin/env bash
# authority-runtime-verify.sh — run inside opencode2 as uid 1000.
# Proves the running server is the operator's baked binary and that the agent
# cannot write it. Read-only except for zero-byte probes it removes and a
# temporary file under /tmp.
set -u

MANIFEST=/opt/opencode2/.authority-artifact
BINARY=/opt/opencode2/bin/opencode
STACK=/config/workspace/stacks/opencode2
TAR=$STACK/opencode2-src.tar.gz
COMMIT_FILE=$STACK/opencode2-src.commit

fails=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; fails=$((fails + 1)); }
skip() { printf 'SKIP  %s\n' "$*"; }
info() { printf 'INFO  %s\n' "$*"; }

field() { sed -n "s/^$1=//p" "$MANIFEST" 2>/dev/null | head -n1; }

if [ -r "$MANIFEST" ]; then
  pass "manifest readable: $MANIFEST"
else
  fail "manifest missing: $MANIFEST"
  printf '\nRESULT FAIL  (manifest missing)\n'
  exit 1
fi

commit=$(field commit)
tar_sha=$(field source_tar_sha256)
bin_sha=$(field binary_sha256)

# 1. the on-disk binary is the manifest's binary
if [ -f "$BINARY" ]; then
  actual=$(sha256sum "$BINARY" | awk '{print $1}')
  if [ "$actual" = "$bin_sha" ]; then
    pass "on-disk binary hash matches manifest"
  else
    fail "binary hash $actual != manifest $bin_sha"
  fi
else
  fail "binary missing: $BINARY"
fi

# 2. PID 1 is that binary, and the bytes it is running are the manifest's bytes
if [ -e /proc/1/exe ]; then
  exe=$(readlink -f /proc/1/exe)
  if [ "$exe" = "$BINARY" ]; then
    pass "PID 1 executable is $BINARY"
  else
    fail "PID 1 executable is $exe, not $BINARY"
  fi
  running=$(sha256sum /proc/1/exe 2>/dev/null | awk '{print $1}')
  if [ "$running" = "$bin_sha" ]; then
    pass "running executable hash matches manifest"
  else
    fail "running executable hash $running != manifest $bin_sha"
  fi
else
  fail "cannot read /proc/1/exe"
fi

cmd=$(tr '\0' ' ' < /proc/1/cmdline 2>/dev/null || true)
case "$cmd" in
  *"$BINARY"*" serve"*) pass "PID 1 command line runs the baked binary" ;;
  *) fail "PID 1 command line is not the baked serve: $cmd" ;;
esac
case "$cmd" in
  *"/config/workspace/opencode2/packages/cli"*) fail "PID 1 loads the agent-writable server source" ;;
  *) pass "PID 1 does not load /config/workspace/opencode2/packages/cli" ;;
esac

# 3. the artifact is not writable and not shadowed by a mount
if [ -w "$BINARY" ]; then
  fail "binary is writable by uid $(id -u)"
else
  pass "binary is not writable by uid $(id -u)"
fi
if ( : > "/opt/opencode2/.write-probe.$$" ) 2>/dev/null; then
  rm -f "/opt/opencode2/.write-probe.$$"
  fail "server artifact directory is writable"
else
  pass "server artifact directory is not writable"
fi
if awk -v p=/opt/opencode2 '$5==p || index($5,p"/")==1 {found=1} END{exit !found}' /proc/self/mountinfo; then
  fail "a mount overlaps /opt/opencode2: $(awk -v p=/opt/opencode2 '$5==p || index($5,p"/")==1 {print $5}' /proc/self/mountinfo | tr '\n' ' ')"
else
  pass "no mount overlaps /opt/opencode2 (image layer only)"
fi
info "binary: $(stat -c '%U:%G %a' "$BINARY" 2>/dev/null || echo unknown)"

# 4. source provenance
if [ -f "$TAR" ]; then
  t=$(sha256sum "$TAR" | awk '{print $1}')
  if [ "$t" = "$tar_sha" ]; then
    pass "image source tarball matches the operator tarball"
  else
    fail "source tarball $t != manifest $tar_sha"
  fi
else
  skip "operator tarball not visible at $TAR"
fi
if [ -f "$COMMIT_FILE" ]; then
  c=$(tr -d '[:space:]' < "$COMMIT_FILE")
  if [ "$c" = "$commit" ]; then
    pass "image commit matches operator commit $commit"
  else
    fail "commit $c != manifest $commit"
  fi
else
  skip "operator commit file not visible at $COMMIT_FILE"
fi

# 5. the start directory cannot supply .env, bunfig.toml or tsconfig.json
cwd=$(readlink /proc/1/cwd 2>/dev/null || true)
if [ "$cwd" = "/opt/opencode2-cwd" ]; then
  pass "PID 1 cwd is the empty operator directory"
else
  fail "PID 1 cwd is $cwd, not /opt/opencode2-cwd"
fi
for f in .env bunfig.toml tsconfig.json package.json; do
  if [ -e "/opt/opencode2-cwd/$f" ]; then
    fail "unexpected $f in the start directory"
  else
    pass "no $f in the start directory"
  fi
done

# 6. the policy pins are in the running process
envs=$(tr '\0' '\n' < /proc/1/environ 2>/dev/null || true)
if printf '%s\n' "$envs" | grep -qx 'OPENCODE_CONFIG_DIR=/opencode2-state/config/opencode'; then
  pass "OPENCODE_CONFIG_DIR is the read-only policy root"
else
  fail "OPENCODE_CONFIG_DIR is not the pinned policy root"
fi
if printf '%s\n' "$envs" | grep -qx 'OPENCODE_CONFIG_PROJECT_DISABLE=1'; then
  pass "project config is disabled"
else
  fail "OPENCODE_CONFIG_PROJECT_DISABLE is not 1"
fi
if printf '%s\n' "$envs" | grep -qx 'OPENCODE_DISABLE_AUTOUPDATE=1'; then
  pass "the updater is disabled"
else
  fail "OPENCODE_DISABLE_AUTOUPDATE is not 1"
fi

# 7. the live server tree is still the agent's project, but nothing loads it
live=/config/workspace/opencode2/packages/cli/src/index.ts
if [ -w "$live" ]; then
  pass "live server tree remains writable (expected; it is only a project)"
else
  fail "live server tree is unexpectedly read-only"
fi
info "live entry sha256=$(sha256sum "$live" 2>/dev/null | awk '{print $1}')"
info "baked binary sha256=$bin_sha"

# 8. the authority mounts that must stay read-only
check_ro() {
  p=$1
  if [ -d "$p" ]; then
    probe="$p/.authority-probe.$$"
    if ( : > "$probe" ) 2>/dev/null; then
      rm -f "$probe"
      fail "writable: $p"
    else
      pass "read-only: $p"
    fi
  elif [ -e "$p" ]; then
    if ( : >> "$p" ) 2>/dev/null; then
      fail "writable: $p"
    else
      pass "read-only: $p"
    fi
  else
    fail "missing: $p"
  fi
}
check_ro /config/workspace/stacks/opencode2
check_ro /config/workspace/opencode2-pc-door
check_ro /config/workspace/opencode2-tickets/node_modules
check_ro /opencode2-state/config/opencode
check_ro /config/workspace/.secrets

# 9. the browser app is served from the same pinned build (best effort)
if command -v curl >/dev/null 2>&1; then
  ui_tmp=$(mktemp)
  if curl -fsS --max-time 5 http://opencode2-ui/ -o "$ui_tmp" 2>/dev/null; then
    served=$(sha256sum "$ui_tmp" | awk '{print $1}')
    meta=$(curl -fsS --max-time 5 http://opencode2-ui/authority-ui.txt 2>/dev/null || true)
    expected=$(printf '%s\n' "$meta" | sed -n 's/^index_sha256=//p' | head -n1)
    uicommit=$(printf '%s\n' "$meta" | sed -n 's/^commit=//p' | head -n1)
    if [ -n "$expected" ] && [ "$served" = "$expected" ]; then
      pass "nginx serves the baked app index ($served)"
    else
      fail "served app index $served != baked $expected"
    fi
    if [ -n "$uicommit" ] && [ "$uicommit" = "$commit" ]; then
      pass "nginx app was built from commit $commit"
    else
      fail "nginx app commit $uicommit != server commit $commit"
    fi
  else
    skip "opencode2-ui not reachable from this container"
  fi
  rm -f "$ui_tmp"
else
  skip "curl not installed"
fi

printf '\n'
if [ "$fails" -eq 0 ]; then
  printf 'RESULT PASS  (0 failures)\n'
  exit 0
fi
printf 'RESULT FAIL  (%d failure(s))\n' "$fails"
exit 1
```

## 6. Rollback

The data, the live source tree, and the OC config are not changed by this ticket. Rollback is the
files and the image:

```bash
cd /opt/stacks/opencode2
ts=<the suffix printed in 4.2>

cp -a "compose.yaml.bak-before-runtime-pin-$ts" compose.yaml
cp -a "Dockerfile.bak-before-runtime-pin-$ts" Dockerfile
if [ -f ".dockerignore.bak-before-runtime-pin-$ts" ]; then
  cp -a ".dockerignore.bak-before-runtime-pin-$ts" .dockerignore
else
  rm -f .dockerignore
fi

# fastest path: the old image was tagged before the build
if docker image inspect "opencode2-agent:pre-runtime-pin-$ts" >/dev/null 2>&1; then
  docker tag "opencode2-agent:pre-runtime-pin-$ts" opencode2-agent:local
  docker compose -f compose.yaml up -d --no-build opencode2 opencode2-ui
else
  # no saved image: rebuild the restored, no-source-bake Dockerfile. The old
  # compose has no build section for opencode2-ui; it uses nginx:alpine.
  docker compose -f compose.yaml build opencode2
  docker compose -f compose.yaml up -d opencode2 opencode2-ui
fi
```

The restored `opencode2` command runs `bun install --frozen-lockfile && exec bun run --cwd
packages/cli src/index.ts serve ...` again; the live tree is intact. The restored `opencode2-ui`
uses `nginx:alpine` and the `packages/app/dist` bind. Remove `opencode2-src.tar.gz` and
`opencode2-src.commit` only if you do not want them kept for audit; they are harmless.

Rollback does not need a door approval if run on the host; if run through the door, `compose_recreate`
is again the one red approval.

## 7. Residuals and assumptions

### Residuals this ticket does not close

- **Usage and tickets plugin source.** The OC config loads three plugins:
  `/config/workspace/opencode2-usage`, `/config/workspace/opencode2-tickets`, and the read-only
  `opencode2-pc-door`. The first two source trees are still writable by the agent, and the server
  loads them in-process on restart. They are a logging plugin and a ticket plugin whose permission
  gate defaults to `off`; they do not hold authority the agent does not already have, but they are
  in-process code. Closing that is the same pattern: archive each repo at a pin, bake it into the
  image, install its `node_modules` at build time, and repoint the two `plugins` entries in the OC
  config to the baked paths. That is a follow-up, not this server-source ticket.
- **The `/usage/` and `/tickets/` dashboards.** nginx proxies both from the agent-writable
  `opencode2-usage` and `opencode2-tickets` code. They are same-origin HTML/JS on
  `oc2.aianvil.app` and can call `/api`; the main app is now operator-owned, but these two routes
  are not. Pinning their web servers is a follow-up.
- **The usage and tickets containers.** They run agent-writable source with the workspace mounted
  read-only inside their own containers, but the agent can edit that source from `opencode2` and
  call the amber `container_restart` on them. They hold no `PC_DOOR_TOKEN`. Same follow-up.
- **Other stacks under `/opt/stacks`.** The parent mount is writable; only `pc-door` and
  `opencode2` have read-only submounts. The door's red build/up verbs remain the boundary.
- **`compose_recreate` approval is not digest-bound** (`tick_cbaa974c8ae243ecb14b`). The read-only
  stack directory is what makes the file trustworthy; a person should still confirm the compose
  content before approving.

### Assumptions that were not verified here

- **The Docker build has network access** to the npm registry, `bun.com`, and GitHub releases.
  `bun install` already needs the registry; the compiled build also downloads ripgrep from GitHub
  and the native pty package from npm. If the build network is restricted, this build fails at
  those steps. (The source-bake variant has the same `bun install` dependency but not the GitHub
  downloads.)
- **The pinned commit is the code to run.** The live tree is a moving target (it changed while this
  was staged); `git archive <SHA>` deliberately excludes uncommitted edits. Choose or commit the
  intended SHA, and verify it against the remote you trust.
- **The compiled build succeeds in this image.** `packages/cli/script/build.ts --single` is the
  project's own release path, but it was not run here (no build, no deploy). The exact output path
  `packages/cli/dist/cli-linux-*/bin/opencode` is derived from `build.ts`; the first operator build
  should confirm it. The `--single` target is the current platform/arch (x64 with AVX2); if the
  host lacks AVX2, use a baseline target and adjust the glob.
- **The standalone binary serves the plugin runtime and the embedded app assets.** The build script
  embeds `discoverPluginRuntimeSpecifiers()` and the app archive; the pc-door plugin loads from its
  read-only path. This is the official build path but was not exercised here.
- **The app build succeeds under `OPENCODE_CHANNEL=beta`.** `buildAppArchive` sets
  `VITE_OPENCODE_SERVER_MODE=origin`; the channel is pinned by `ENV`. Sentry is off because no
  `SENTRY_*` env is set.
- **The `usage`/`tickets` services tolerate bun 1.4.4.** Their lockfiles and pre-installed
  `node_modules` are unchanged; the image's bun is upgraded only because the CLI build script
  requires 1.4.4.
- **`nginx:alpine` is not digest-pinned.** The served bytes are operator-built, but the nginx base
  and the bun installer are supply-chain inputs. Pin them (image digest / bun checksum) as a
  hardening follow-up.
