#!/usr/bin/env bash
set -euo pipefail

usage() {
    printf 'Usage: %s user@host /absolute/path/to/compose\n' "$0"
    printf '%s\n' 'Build the dashboard from origin/main and deploy it over SSH to the existing LiteLLM Compose service that publishes port 4000.'
}

if [[ "${1:-}" == "--help" ]]; then
    usage
    exit 0
fi
if [[ "$#" != 2 || "$1" == -* || "$2" != /* ]]; then
    usage >&2
    exit 2
fi

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
git -C "$repo" fetch --no-tags origin main
revision=$(git -C "$repo" rev-parse refs/remotes/origin/main)
workdir=$(mktemp -d)
trap 'rm -r -- "$workdir"' EXIT

dashboard_path=litellm/ui/litellm-dashboard
mkdir "$workdir/source" "$workdir/payload"
git -C "$repo" archive "$revision" "$dashboard_path" litellm/scripts/with_dashboard_node.sh |
    tar -xf - -C "$workdir/source"

printf 'Building the dashboard from %s\n' "$revision"
(
    cd "$workdir/source/$dashboard_path"
    unset LENS_DEV_PROXY_URL NEXT_PUBLIC_BASE_URL NEXT_PUBLIC_USE_REWRITES
    export NEXT_TELEMETRY_DISABLED=1
    "$workdir/source/litellm/scripts/with_dashboard_node.sh" bash -e -c 'npm ci --no-audit --no-fund && npm run build'
    test -s out/home/index.html
    mv out "$workdir/payload/out"
)

printf '%s\n' "$2" > "$workdir/payload/compose-directory"
printf '%s\n' "$revision" > "$workdir/payload/revision"
cat > "$workdir/payload/deploy.sh" <<'REMOTE'
set -euo pipefail

stage=$1
cd "$(cat "$stage/compose-directory")"
exec 9< .
flock -n 9 || { echo 'A dashboard deployment is already running for this Compose project.' >&2; exit 1; }

revision=$(cat "$stage/revision")

running_container() {
    docker compose ps --quiet --status running litellm
}

running_image() {
    docker inspect --format '{{.Image}}' "$(running_container)"
}

recreate_proxy() {
    docker compose up -d --no-deps --no-build --pull never --wait --wait-timeout 45 litellm
}

proxy_url() {
    local binding
    binding=$(docker compose port litellm 4000) || return
    printf 'http://127.0.0.1:%s' "${binding##*:}"
}

fetch_proxy() {
    local path=$1 proxy
    shift
    proxy=$(proxy_url) &&
        curl -fsS --max-time 3 --retry 22 --retry-delay 2 --retry-max-time 45 --retry-all-errors "$@" "$proxy$path"
}

proxy_is_healthy() {
    fetch_proxy /health/liveliness --output /dev/null
}

dashboard_matches() {
    fetch_proxy /ui/home/ --output "$stage/served.html" &&
        cmp -s "$stage/out/home/index.html" "$stage/served.html"
}

container=$(running_container)
if [[ -z "$container" || "$container" == *$'\n'* ]]; then
    echo 'Expected one running Compose container for the litellm service.' >&2
    exit 1
fi
previous_image=$(docker inspect --format '{{.Image}}' "$container")
active_tag=$(docker inspect --format '{{.Config.Image}}' "$container")
configured_image=$(docker compose config --format json litellm | python3 -c '
import json
import sys

print(json.load(sys.stdin)["services"]["litellm"].get("image", ""))
')
if [[ -z "$active_tag" || "$active_tag" == *@* || "$configured_image" != "$active_tag" ]]; then
    echo 'The Compose service must use the same local image tag as the running container.' >&2
    exit 1
fi

if dashboard_matches && proxy_is_healthy; then
    printf 'Dashboard %s is already deployed.\n' "$revision"
    exit 0
fi

rollback_tag="litellm-dashboard:rollback-${previous_image#sha256:}"
candidate_tag="litellm-dashboard:$revision"
docker image tag "$previous_image" "$rollback_tag"

docker build --builder default --load --pull=false --network=none --tag "$candidate_tag" --file - "$stage/out" <<DOCKERFILE
FROM $rollback_tag
ENV LITELLM_UI_PATH=/opt/litellm-dashboard-$revision
COPY --chown=65532:0 . /opt/litellm-dashboard-$revision/
DOCKERFILE

candidate_image=$(docker image inspect --format '{{.Id}}' "$candidate_tag")
if [[ "$(running_container)" != "$container" || "$(docker image inspect --format '{{.Id}}' "$active_tag")" != "$previous_image" ]]; then
    echo 'The running container or image tag changed during the build. Run the deployment again.' >&2
    exit 1
fi

rollback() {
    trap '' HUP INT TERM
    printf 'Deployment failed. Restoring %s.\n' "$rollback_tag" >&2
    if docker image tag "$rollback_tag" "$active_tag" &&
        recreate_proxy &&
        proxy_is_healthy &&
        [[ "$(running_image)" == "$previous_image" ]]; then
        echo 'The previous image is running and healthy.' >&2
    else
        echo 'Automatic rollback could not verify a healthy proxy.' >&2
    fi
    exit 1
}

trap rollback HUP INT TERM
if docker image tag "$candidate_tag" "$active_tag" &&
    recreate_proxy &&
    proxy_is_healthy &&
    [[ "$(running_image)" == "$candidate_image" ]] &&
    dashboard_matches; then
    trap - HUP INT TERM
    printf 'Deployed dashboard %s. Rollback image %s.\n' "$revision" "$rollback_tag"
else
    rollback
fi
REMOTE

remote_command=$(cat <<'REMOTE'
set -eu
stage=$(mktemp -d)
trap 'rm -r -- "$stage"' EXIT
tar -xzf - -C "$stage"
bash "$stage/deploy.sh" "$stage"
REMOTE
)

printf 'Deploying to %s\n' "$1"
COPYFILE_DISABLE=1 tar -czf - -C "$workdir/payload" . | ssh -- "$1" "$remote_command"
