#!/usr/bin/env bash
set -euo pipefail

# FastPay Post-Deployment Verification Tool

echo "=== Running Pre-flight Verification ==="
exit_code=0

# Helper to inspect port configuration on host mapping
check_host_port_exposure() {
  local service="$1"
  local port_info
  port_info=$(docker compose -f deploy/docker-compose.yml ps --format json | grep -i "\"Service\":\"$service\"" || echo "")
  if echo "$port_info" | grep -q "\"Publishers\""; then
    echo "$port_info" | grep -o "\"PublishedPort\":[0-9]*" || echo ""
  fi
}

# 1. Verify Compose configuration validity
echo "Checking Compose configuration syntax..."
if ! docker compose -f deploy/docker-compose.yml config &> /dev/null; then
  echo "Error: Compose file is invalid." >&2
  exit_code=1
fi

# 2. Check if containers are running
echo "Checking running container statuses..."
services=(redis fastpay-runtime caddy)
for svc in "${services[@]}"; do
  state=$(docker inspect --format='{{.State.Status}}' $(docker compose -f deploy/docker-compose.yml ps -q "$svc") 2>/dev/null || echo "not running")
  echo "Service '$svc' state: $state"
  if [ "$state" != "running" ]; then
    echo "Error: Service '$svc' is not running." >&2
    exit_code=1
  fi
done

# 3. Run container health checks
echo "Verifying health check signals..."
for svc in "${services[@]}"; do
  health=$(docker inspect --format='{{.State.Health.Status}}' $(docker compose -f deploy/docker-compose.yml ps -q "$svc") 2>/dev/null || echo "none")
  echo "Service '$svc' health: $health"
  if [ "$health" != "healthy" ] && [ "$health" != "none" ]; then
    echo "Error: Service '$svc' health status is $health." >&2
    exit_code=1
  fi
done

# 4. Verify Redis is internal only (no host port binding)
echo "Verifying Redis port isolation..."
redis_ports=$(docker inspect --format='{{range $p, $conf := .NetworkSettings.Ports}}{{$conf}}{{end}}' $(docker compose -f deploy/docker-compose.yml ps -q redis) 2>/dev/null || echo "")
if [ -n "$redis_ports" ] && [ "$redis_ports" != "<nil>" ] && [ "$redis_ports" != "[]" ]; then
  echo "Error: Redis has port mappings exposed to the host: $redis_ports" >&2
  exit_code=1
else
  echo "Redis port isolation verified."
fi

# 5. Verify Runtime has no public host port mapping
echo "Verifying FastPay Runtime port isolation..."
runtime_ports=$(docker inspect --format='{{range $p, $conf := .NetworkSettings.Ports}}{{$conf}}{{end}}' $(docker compose -f deploy/docker-compose.yml ps -q fastpay-runtime) 2>/dev/null || echo "")
if [ -n "$runtime_ports" ] && [ "$runtime_ports" != "<nil>" ] && [ "$runtime_ports" != "[]" ]; then
  echo "Error: FastPay Runtime has port mappings exposed to the host: $runtime_ports" >&2
  exit_code=1
else
  echo "Runtime port isolation verified."
fi

# 6. Verify Caddy is the only public web service (exposing port 80/443)
echo "Verifying Caddy public port mappings..."
caddy_ports=$(docker inspect --format='{{range $p, $conf := .NetworkSettings.Ports}}{{$p}} -> {{$conf}}{{end}}' $(docker compose -f deploy/docker-compose.yml ps -q caddy) 2>/dev/null || echo "")
echo "Caddy Port Mapping: $caddy_ports"
if ! echo "$caddy_ports" | grep -q "80/tcp" || ! echo "$caddy_ports" | grep -q "443/tcp"; then
  echo "Error: Caddy must publish port 80 and 443." >&2
  exit_code=1
fi

# Helper to inspect env var inside container
get_container_env() {
  local container="$1"
  local var_name="$2"
  docker compose -f deploy/docker-compose.yml exec -T "$container" sh -c 'eval echo "\$'"$var_name"'"' || echo ""
}

# 7. Verify Runtime uses Redis lifecycle mode
lifecycle_store=$(get_container_env fastpay-runtime FASTPAY_LIFECYCLE_STORE)
if [ "$lifecycle_store" != "redis" ]; then
  echo "Error: FASTPAY_LIFECYCLE_STORE is set to '$lifecycle_store', must be 'redis'." >&2
  exit_code=1
fi

# 8. Verify unsigned bypass is disabled
allow_unsigned=$(get_container_env fastpay-runtime FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS)
if [ "$allow_unsigned" = "true" ]; then
  echo "Error: FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS is enabled inside container." >&2
  exit_code=1
fi

# 9. Verify Thru CLI version is pinned
thru_version=$(docker compose -f deploy/docker-compose.yml exec -T fastpay-runtime thru --version 2>/dev/null || echo "failed")
pinned_version=$(get_container_env fastpay-runtime THRU_CLI_VERSION)
echo "Thru CLI inside container: $thru_version"
echo "Pinned Thru CLI Version env: $pinned_version"
if ! echo "$thru_version" | grep -q "$pinned_version"; then
  echo "Error: Pinned CLI version mismatch or CLI execution failed." >&2
  exit_code=1
fi

# 10. Verify required Alphanet configuration exists
policy_id=$(get_container_env fastpay-runtime FASTPAY_POLICY_PROGRAM_ID)
settlement_id=$(get_container_env fastpay-runtime FASTPAY_SETTLEMENT_PROGRAM_ID)
if [ -z "$policy_id" ] || [ -z "$settlement_id" ]; then
  echo "Error: Required Program ID variables are empty." >&2
  exit_code=1
fi

if [ $exit_code -eq 0 ]; then
  echo "=== Post-Deployment Verification Passed ==="
else
  echo "=== Post-Deployment Verification Failed ===" >&2
fi

exit $exit_code
