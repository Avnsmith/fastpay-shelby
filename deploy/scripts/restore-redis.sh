#!/usr/bin/env bash
set -euo pipefail

# FastPay Redis Database Restore Script

echo "=== Starting Redis Restore ==="

# 1. Require explicit backup path
if [ $# -lt 1 ]; then
  echo "Usage: $0 <path-to-backup-dir>" >&2
  exit 1
fi

backup_path="$1"

if [ ! -d "$backup_path" ]; then
  echo "Error: Backup directory not found at '$backup_path'." >&2
  exit 1
fi

if [ ! -d "$backup_path/data" ]; then
  echo "Error: Backup directory does not contain a 'data' subfolder." >&2
  exit 1
fi

# 2. Require explicit operator confirmation
echo "WARNING: This operation will overwrite all existing Redis keys and restore to state from $backup_path."
read -p "Are you sure you want to proceed? (y/N): " confirm
if [[ ! "$confirm" =~ ^[yY]$ ]]; then
  echo "Restoration cancelled by operator."
  exit 0
fi

# 3. Create a pre-restore backup first in case of rollback needs
echo "Creating pre-restore backup of the current database state..."
if ! FASTPAY_BACKUP_DIR="${FASTPAY_BACKUP_DIR:-/tmp/fastpay-backups}" ./deploy/scripts/backup-redis.sh; then
  echo "Warning: Pre-restore backup failed, but continuing..."
fi

# 4. Stop FastPay Runtime and Caddy proxy to prevent write operations during restore
echo "Stopping runtime and proxy services..."
docker compose -f deploy/docker-compose.yml stop fastpay-runtime caddy

# 5. Restore Redis data
echo "Clearing existing Redis data inside the container..."
docker compose -f deploy/docker-compose.yml exec -T redis sh -c "rm -rf /data/*"

echo "Copying backup data files back into the Redis container..."
# Using the standard copy format targeting container destination directory
docker compose -f deploy/docker-compose.yml cp "$backup_path/data/." redis:/data/

echo "Setting correct file ownership inside container..."
docker compose -f deploy/docker-compose.yml exec -T redis chown -R redis:redis /data

# 6. Restart Redis and verify health
echo "Restarting Redis service..."
docker compose -f deploy/docker-compose.yml restart redis

echo "Waiting for Redis to become healthy..."
timeout=30
counter=0
while [ $counter -lt $timeout ]; do
  redis_health=$(docker inspect --format='{{.State.Health.Status}}' $(docker compose -f deploy/docker-compose.yml ps -q redis) 2>/dev/null || echo "unknown")
  if [ "$redis_health" = "healthy" ]; then
    break
  fi
  sleep 1
  counter=$((counter + 1))
done

if [ $counter -eq $timeout ]; then
  echo "Error: Redis failed to become healthy after restart." >&2
  exit 1
fi

# 7. Restart FastPay Runtime and Caddy proxy
echo "Restarting runtime and proxy services..."
docker compose -f deploy/docker-compose.yml start fastpay-runtime caddy

# Verify services health
echo "Verifying service states..."
./deploy/scripts/health-check.sh

echo "Restoration completed successfully!"
echo "=== Redis Restore Complete ==="
