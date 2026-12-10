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
