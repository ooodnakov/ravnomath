#!/usr/bin/env bash
# Linux: bash deploy/test-update.sh. Only temporary local Git repositories;
# Docker, curl and the in-container HTTP transport never touch a real service.
set -euo pipefail

sandbox="$(mktemp -d)"
trap 'rm -rf -- "$sandbox"' EXIT
mkdir -p "$sandbox/bin" "$sandbox/source/deploy"
cp "$(dirname "$0")/update.sh" "$sandbox/source/deploy/"
cd "$sandbox"
export PATH="$sandbox/bin:$PATH"
export HOME="$sandbox" GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export GIT_AUTHOR_NAME=CI GIT_COMMITTER_NAME=CI
export GIT_AUTHOR_EMAIL=ci@example.invalid GIT_COMMITTER_EMAIL=ci@example.invalid

# The :local tag deliberately starts out unrelated to the running container.
# Model a partial replacement even when Compose itself exits with an error.
cat > bin/docker <<'SH'
#!/usr/bin/env bash
set -euo pipefail
cd "$STATE"
echo 'private-docker-diagnostic' >&2
case "$1 $2" in
  'compose ps')
    [[ "$SCENARIO" != discovery-error ]] || exit 1
    if [[ "$SCENARIO" == ambiguous ]]; then printf 'one\ntwo\n'; exit 0; fi
    cat cid ;;
  'inspect -f')
    [[ -n "$4" && "$4" == "$(<cid)" ]] || exit 1
    printf '%s|running|true|false|%s|started\n' "$(<running)" "$(<restarts)" ;;
  'image tag')
    [[ "$3" == sha256:previous ]] || exit 1
    case "$4" in
      anymath:rollback)
        echo protect >> events
        [[ "$SCENARIO" != tag-error ]] || exit 1 ;;
      anymath:local) echo retag >> events; echo "$3" > local ;;
      *) exit 1 ;;
    esac ;;
  'compose build')
    echo build >> events
    [[ "$SCENARIO" != build-error ]] || exit 1
    echo sha256:candidate > local ;;
  'image inspect')
    [[ "${!#}" == anymath:local ]] || exit 1
    cat local ;;
  'compose up')
    [[ " $* " == *' --no-build '* && " $* " == *' --pull never '* ]] || exit 1
    cp local running
    echo 0 > restarts
    if [[ "$(<running)" == sha256:previous ]]; then
      echo restore >> events
      echo restored > cid
      [[ "$SCENARIO" != restore-error ]] || exit 1
    else
      echo replace >> events
      echo candidate > cid
      case "$SCENARIO" in
        up-error|restore-error|restore-unhealthy) : > cid; exit 1 ;;
        missing) : > cid ;;
        wrong-image) echo sha256:other > running ;;
        restarted) echo 1 > restarts ;;
      esac
    fi ;;
  'exec -i')
    [[ "$3" == "$(<cid)" && "$4" == bun && "$5" == -e ]] || exit 1
    echo "probe:$3" >> events
    export INTERNAL_BODY="$HEALTHY"
    case "$SCENARIO:$3" in
      stale:candidate) INTERNAL_BODY='{"ok":false}' ;;
      crash:candidate) echo 1 > restarts ;;
      vanished:candidate) : > cid ;;
      swapped:candidate) echo unexpected > cid ;;
      restore-unhealthy:restored) INTERNAL_BODY='{"ok":false}' ;;
    esac
    # Execute the real dual JSON readiness predicate, substituting only fetch.
    exec bun -e 'const fetch = async () => new Response(process.env.INTERNAL_BODY);'"$6" ;;
  *) echo unexpected >> events; exit 1 ;;
esac
SH

cat > bin/curl <<'SH'
#!/usr/bin/env bash
set -euo pipefail
while [[ "$1" != -o ]]; do shift; done
body="$HEALTHY"
code=200
if [[ "$(<"$STATE/cid")" == candidate ]]; then
  case "$SCENARIO" in
    storage|first-error) body="${body/\"storage\"/\"missingStorage\"}" ;;
    unhealthy) body="${body/\"ok\":true/\"ok\":false}" ;;
    db) body="${body/\"db\":\"ok\"/\"db\":\"error\"}" ;;
    migration) body="${body/\"ready\":true/\"ready\":false}" ;;
    status) body="${body/\"status\":\"ready\"/\"status\":\"pending\"}" ;;
    malformed) body="${body}not-json" ;;
    curl-error) printf '200'; exit 28 ;;
    unavailable) code=503 ;;
  esac
fi
printf '%s' "$body" > "$2"
printf '%s' "$code"
SH
printf '#!/bin/sh\nexit 0\n' > bin/sleep
chmod +x bin/*

fail() {
  echo "test-update: $scenario: $1" >&2
  exit 1
}

# Launch with an empty environment so CI credentials and developer overrides
# cannot affect the script, including when SKIP_GIT_SYNC is not set.
run_case() {
  local scenario="$1" outcome="$2" expected_events="$3" skip="${4:-1}" status=0
  local state="$sandbox/$scenario" project=source
  if [[ "$skip" == 0 ]]; then project=checkout; fi
  mkdir "$state"
  : > "$state/events"
  echo sha256:unrelated > "$state/local"
  echo 0 > "$state/restarts"
  if [[ "$scenario" == first-* ]]; then
    : > "$state/cid"
    : > "$state/running"
  else
    echo previous > "$state/cid"
    echo sha256:previous > "$state/running"
  fi
  env -i PATH="$PATH" HOME="$HOME" GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file \
    STATE="$state" SCENARIO="$scenario" WAIT_SECONDS=1 SKIP_GIT_SYNC="$skip" \
    CONTENT_HOST_DIR="$sandbox/content" HEALTH_URL=http://private-url.invalid/api/health \
    HEALTHY='{"ok":true,"db":"ok","migrations":{"ready":true,"status":"ready"},"storage":{"ok":true},"detail":"private-body"}' \
    bash "$project/deploy/update.sh" > "$state/output" 2>&1 || status=$?
  if grep -Fq 'private-' "$state/output"; then fail 'leaked diagnostics'; fi
  local events
  events="$(paste -sd ' ' "$state/events")"
  [[ "$events" == "$expected_events" ]] || fail "unexpected service transitions: $events"
  if [[ "$outcome" == success ]]; then
    [[ "$status" == 0 && "$(<"$state/running")" == sha256:candidate ]] || fail 'release not running'
  else
    [[ "$status" != 0 ]] || fail 'rejected release exited successfully'
    grep -Fq "$outcome" "$state/output" || fail "missing failure report: $outcome"
  fi
  if [[ "$outcome" == 'Rollback verified' ]]; then
    [[ "$(<"$state/running")" == sha256:previous && "$(<"$state/local")" == sha256:previous ]] \
      || fail 'previous image not restored'
  fi
  echo "test-update: $scenario passed"
}

accepted='protect build replace probe:candidate'
restored='retag restore probe:restored'
run_case success success "$accepted"
run_case discovery-error 'cannot identify Compose service' ''
run_case ambiguous 'cannot identify Compose service' ''
run_case tag-error 'cannot protect previous image' 'protect'
run_case build-error 'build failed' 'protect build'
run_case first-success success 'build replace probe:candidate'
run_case first-error 'rollback unavailable' 'build replace probe:candidate'
for scenario in up-error missing wrong-image restarted unavailable curl-error; do
  run_case "$scenario" 'Rollback verified' "protect build replace $restored"
done
for scenario in storage db migration status malformed unhealthy stale crash swapped vanished; do
  run_case "$scenario" 'Rollback verified' "$accepted $restored"
done
run_case restore-error 'ROLLBACK FAILED' 'protect build replace retag restore'
run_case restore-unhealthy 'ROLLBACK FAILED' "protect build replace $restored"

# Exercise actual Git fast-forwards, including the independent content tree.
git init -q -b main source
git -C source add deploy/update.sh
git -C source commit -qm initial
git clone -q source checkout
git init -q -b main lessons
echo original > lessons/lesson
git -C lessons add lesson
git -C lessons commit -qm initial
git clone -q lessons content
for repo in source lessons; do
  echo incoming > "$repo/release"
  git -C "$repo" add release
  git -C "$repo" commit -qm release
done

echo local > checkout/release
run_case untracked 'clean working tree' '' 0
[[ "$(<checkout/release)" == local && ! -e content/release ]]
git -C checkout add release
run_case staged 'clean working tree' '' 0
[[ "$(git -C checkout show :release)" == local ]]
git -C checkout restore --staged release
rm checkout/release
echo '# local changes' >> checkout/deploy/update.sh
run_case dirty 'clean working tree' '' 0
grep -Fq '# local changes' checkout/deploy/update.sh
# Remove only the test marker, not uncommitted changes via a Git reset.
cp source/deploy/update.sh checkout/deploy/update.sh
run_case fast-forward success "$accepted" 0
[[ "$(<checkout/release)" == incoming && "$(<content/release)" == incoming ]]
git -C checkout switch -qc topic
run_case wrong-branch 'checkout of main' '' 0
git -C checkout switch -q main
echo local > checkout/release
git -C checkout commit -qam local
run_case ahead 'ahead of or diverged' '' 0
[[ "$(<checkout/release)" == local ]]
echo newer > source/release
git -C source commit -qam newer
run_case diverged 'ahead of or diverged' '' 0
[[ "$(<checkout/release)" == local ]]
