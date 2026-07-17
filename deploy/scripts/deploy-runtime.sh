#!/usr/bin/env bash
set -euo pipefail

# FastPay Runtime Deployment Orchestrator

echo "=== Starting FastPay Runtime Deployment ==="

# 1. Check Docker and Compose availability
if ! command -v docker &> /dev/null; then
  echo "Error: docker is not installed." >&2
  exit 1
fi

if ! docker compose version &> /dev/null; then
  echo "Error: docker compose plugin is not available." >&2
  exit 1
fi

# 2. Require environment file path
if [ $# -lt 1 ]; then
  echo "Usage: $0 <path-to-runtime.env>" >&2
  exit 1
fi

env_file="$1"

if [ ! -f "$env_file" ]; then
  echo "Error: Environment file not found at '$env_file'." >&2
  exit 1
fi

# 3. Reject environment files with permissions broader than 600
# (Checks both Linux and macOS stat commands)
if stat -c "%a" "$env_file" &>/dev/null; then
  perms=$(stat -c "%a" "$env_file")
else
  perms=$(stat -f "%Lp" "$env_file")
fi

if [ "$perms" -ne 600 ]; then
  echo "Error: Secure configuration file '$env_file' has unsafe permissions ($perms). It must be set to 600 (chmod 600)." >&2
  exit 1
fi

# 4. Support FASTPAY_DEPLOY_REF and show the resolved Git commit
if [ -n "${FASTPAY_DEPLOY_REF:-}" ]; then
  echo "Deploying Git Reference: $FASTPAY_DEPLOY_REF"
  git fetch origin
  git checkout "$FASTPAY_DEPLOY_REF"
fi
echo "Deploying resolved commit: $(git rev-parse HEAD)"

# Copy environment file to expected docker-compose env file location
mkdir -p deploy/env
cp "$env_file" deploy/env/runtime.env
chmod 600 deploy/env/runtime.env

# 5. Build images
echo "Building Docker images..."
docker compose -f deploy/docker-compose.yml build --no-cache

# 6. Start Redis, Runtime and Caddy
echo "Starting services..."
docker compose -f deploy/docker-compose.yml up -d redis fastpay-runtime caddy

# 7. Wait for health checks
echo "Waiting for services to become healthy..."
timeout=60
counter=0
while [ $counter -lt $timeout ]; do
  # Check Redis health status
  redis_health=$(docker inspect --format='{{.State.Health.Status}}' $(docker compose -f deploy/docker-compose.yml ps -q redis) 2>/dev/null || echo "unknown")
  # Check Runtime health status
  runtime_health=$(docker inspect --format='{{.State.Health.Status}}' $(docker compose -f deploy/docker-compose.yml ps -q fastpay-runtime) 2>/dev/null || echo "unknown")
  
  if [ "$redis_health" = "healthy" ] && [ "$runtime_health" = "healthy" ]; then
    echo "Services are healthy!"
    break
  fi
  
  sleep 1
  counter=$((counter + 1))
done

if [ $counter -eq $timeout ]; then
  echo "Error: Services failed to become healthy within $timeout seconds." >&2
  docker compose -f deploy/docker-compose.yml ps
  exit 1
fi

# 8. Show sanitized status
echo "=== Container Status ==="
docker compose -f deploy/docker-compose.yml ps
echo "Deployment completed successfully!"
