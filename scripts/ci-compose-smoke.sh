#!/usr/bin/env bash
set -euo pipefail

docker version
docker compose version
docker compose config --quiet

# Use an ordinary source file as a positive control for the exported build context.
probe_dir=$(mktemp -d .ci-context-probe.XXXXXX)
context_export=$(mktemp -d)
trap 'rm -rf -- "$probe_dir" "$context_export"' EXIT
printf 'public test fixture\n' > "$probe_dir/keep.txt"

sensitive_paths=(
  .env
  .env.local
  config/.env.production
  secrets/db-password.txt
  config/server.pem
  config/server.key
  .ssh/id_ed25519
  .aws/credentials
  .npmrc
  .pgpass
  credentials-ci.json
  payment.dump
  notification.backup
  core-dump.sql
  postgres-data/PG_VERSION
  backups/database.sql
)
for path in "${sensitive_paths[@]}"; do
  probe="$probe_dir/$path"
  mkdir -p -- "$(dirname -- "$probe")"
  printf 'synthetic CI sentinel\n' > "$probe"
done

# Both Dockerfiles use this same context and root .dockerignore.
docker build --file - --output "type=local,dest=$context_export" . <<'DOCKERFILE'
FROM scratch
COPY . /context/
DOCKERFILE

context="$context_export/context"
for path in .env.example package-lock.json packages/contracts/package.json "$probe_dir/keep.txt"; do
  if [[ ! -f "$context/$path" ]]; then
    printf 'Required build input missing: %s\n' "$path" >&2
    exit 1
  fi
done
if [[ -e "$context/.env" ]]; then
  printf 'CI env file was included in build context\n' >&2
  exit 1
fi
for path in "${sensitive_paths[@]}"; do
  if [[ -e "$context/$probe_dir/$path" ]]; then
    printf 'Synthetic sentinel was included in build context: %s\n' "$path" >&2
    exit 1
  fi
done
printf 'Build context sentinel check passed\n'

docker compose build
docker compose up --detach --no-build --wait --wait-timeout 120

for database in core-db payment-db notification-db; do
  result=$(docker compose exec -T "$database" sh -ec '
    PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U "$POSTGRES_USER" \
      -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -Atc "SELECT 1"
  ')
  if [[ "$result" != 1 ]]; then
    printf 'Database probe failed: %s\n' "$database" >&2
    exit 1
  fi
  printf '%s authenticated query passed\n' "$database"
done

for target in core:3001 payment:3002 notification:3003; do
  service="${target%:*}"
  port="${target#*:}"
  for endpoint in health ready; do
    expected_status=ok
    if [[ "$endpoint" == ready ]]; then
      expected_status=ready
    fi
    curl --fail --silent --show-error --max-time 10 "http://127.0.0.1:$port/$endpoint" |
      node -e '
        const {readFileSync} = require("node:fs");
        const [service, status] = process.argv.slice(1);
        const response = JSON.parse(readFileSync(0, "utf8"));
        if (response.data?.service !== service || response.data?.status !== status) {
          console.error(`Unexpected health response for ${service}: expected ${status}`);
          process.exit(1);
        }
      ' "$service" "$expected_status"
    printf '%s /%s passed\n' "$service" "$endpoint"
  done
done

curl --fail --silent --show-error --max-time 10 http://127.0.0.1:5173/ |
  grep -F '/assets/' > /dev/null
curl --fail --silent --show-error --max-time 10 http://127.0.0.1:5173/docs/index.html |
  cmp - docs-site/index.html
curl --fail --silent --show-error --max-time 10 --output /dev/null http://127.0.0.1:8025/api/v1/info
timeout 5 bash -c 'IFS= read -r greeting < /dev/tcp/127.0.0.1/1025; [[ "$greeting" == 220* ]]'
printf 'Web, generated documentation and Mailpit HTTP/SMTP passed\n'

# Also check the running filesystem of each final application image.
probe_paths=(.env)
for path in "${sensitive_paths[@]}"; do
  probe_paths+=("$probe_dir/$path")
done
for app in web core-service payment-service notification-service; do
  app_root=/workspace
  if [[ "$app" == web ]]; then
    app_root=/usr/share/nginx/html
  fi
  docker compose exec -T "$app" sh -ec '
    root=$1
    shift
    for path; do
      if [ -e "$root/$path" ]; then
        printf "Synthetic sentinel found in application filesystem: %s\n" "$path" >&2
        exit 1
      fi
    done
  ' sh "$app_root" "${probe_paths[@]}"
done
printf 'Final application filesystem sentinel check passed\n'

for service in web core-service payment-service notification-service core-db payment-db notification-db mailpit; do
  container=$(docker compose ps --quiet "$service")
  state=$(docker inspect --format '{{.State.Running}} {{.RestartCount}} {{.State.Health.Status}}' "$container")
  if [[ "$state" != 'true 0 healthy' ]]; then
    printf 'Unexpected container state for %s: %s\n' "$service" "$state" >&2
    exit 1
  fi
done
docker compose ps
