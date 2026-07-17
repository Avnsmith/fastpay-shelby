#!/usr/bin/env bash
set -euo pipefail

# FastPay Runtime Health Checking Script

echo "=== Running FastPay Runtime Health Checks ==="
exit_code=0

# Helper to inspect env var inside container
get_container_env() {
  local container="$1"
  local var_name="$2"
  docker compose -f deploy/docker-compose.yml exec -T "$container" sh -c 'eval echo "\$'"$var_name"'"' || echo ""
}

# 1. Verify Redis health status
redis_health=$(docker inspect --format='{{.State.Health.Status}}' $(docker compose -f deploy/docker-compose.yml ps -q redis) 2>/dev/null || echo "unhealthy")
echo "Redis Health Status: $redis_health"
if [ "$redis_health" != "healthy" ]; then
  echo "Error: Redis is unhealthy." >&2
  exit_code=1
fi

# 2. Verify Runtime health status
runtime_health=$(docker inspect --format='{{.State.Health.Status}}' $(docker compose -f deploy/docker-compose.yml ps -q fastpay-runtime) 2>/dev/null || echo "unhealthy")
echo "Runtime Health Status: $runtime_health"
if [ "$runtime_health" != "healthy" ]; then
  echo "Error: FastPay Runtime container is unhealthy." >&2
  exit_code=1
fi

# 3. Verify internal Proxy /health endpoint
proxy_status=$(docker compose -f deploy/docker-compose.yml exec -T fastpay-runtime node -e "fetch('http://127.0.0.1:8080/health').then(r => r.status === 200 ? console.log('ok') : process.exit(1)).catch(() => process.exit(1))" 2>/dev/null || echo "failed")
echo "Internal Proxy Endpoint: $proxy_status"
if [ "$proxy_status" != "ok" ]; then
  echo "Error: Internal proxy health check failed." >&2
  exit_code=1
fi

# 4. Verify Thru CLI is installed and responsive inside runtime
thru_version=$(docker compose -f deploy/docker-compose.yml exec -T fastpay-runtime thru --version 2>/dev/null || echo "failed")
echo "Thru CLI inside container: $thru_version"
if [ "$thru_version" = "failed" ]; then
  echo "Error: Thru CLI is missing or broken inside the runtime container." >&2
  exit_code=1
fi

# 5. Verify lifecycle store is set to redis (not memory)
lifecycle_store=$(get_container_env fastpay-runtime FASTPAY_LIFECYCLE_STORE)
echo "Lifecycle Store Mode: $lifecycle_store"
if [ "$lifecycle_store" != "redis" ]; then
  echo "Error: Container FASTPAY_LIFECYCLE_STORE is not 'redis'." >&2
  exit_code=1
fi

# 6. Verify unsigned dev receipt bypass is disabled
allow_unsigned=$(get_container_env fastpay-runtime FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS)
echo "Allow Unsigned Dev Receipts: $allow_unsigned"
if [ "$allow_unsigned" = "true" ]; then
  echo "Error: FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS is enabled inside container." >&2
  exit_code=1
fi

# 7. Verify program IDs are configured
policy_id=$(get_container_env fastpay-runtime FASTPAY_POLICY_PROGRAM_ID)
settlement_id=$(get_container_env fastpay-runtime FASTPAY_SETTLEMENT_PROGRAM_ID)
echo "Policy Program ID: $policy_id"
echo "Settlement Program ID: $settlement_id"
if [ -z "$policy_id" ] || [ -z "$settlement_id" ]; then
  echo "Error: Program IDs are missing from the configuration." >&2
  exit_code=1
fi

# 8. Check external public Caddy endpoint if FASTPAY_API_DOMAIN is configured
api_domain=$(get_container_env fastpay-runtime FASTPAY_API_DOMAIN)
if [ -n "$api_domain" ]; then
  echo "Checking public HTTPS domain: $api_domain"
  # Use node native fetch inside the container to test connectivity to the domain
  domain_status=$(docker compose -f deploy/docker-compose.yml exec -T fastpay-runtime node -e "fetch('https://$api_domain/health').then(r => r.status === 200 ? console.log('ok') : process.exit(1)).catch(() => process.exit(1))" 2>/dev/null || echo "unreachable")
  echo "Public HTTPS health: $domain_status"
fi

if [ $exit_code -eq 0 ]; then
  echo "=== All Health Checks Passed ==="
else
  echo "=== Some Health Checks Failed ===" >&2
fi

exit $exit_code
