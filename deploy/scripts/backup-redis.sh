#!/usr/bin/env bash
set -euo pipefail

# FastPay Redis Database Backup Script

echo "=== Starting Redis Backup ==="

# Default backup destination directory
BACKUP_DIR="${FASTPAY_BACKUP_DIR:-/opt/fastpay/data/backups}"
mkdir -p "$BACKUP_DIR"

# 1. Trigger BGREWRITEAOF to force persistence of recent transaction states
echo "Triggering Redis AOF rewrite (BGREWRITEAOF)..."
if ! docker compose -f deploy/docker-compose.yml exec -T redis redis-cli BGREWRITEAOF; then
  echo "Error: Failed to trigger Redis BGREWRITEAOF." >&2
  exit 1
fi

# Wait for the background AOF rewrite to complete
echo "Waiting for AOF rewrite to complete..."
while docker compose -f deploy/docker-compose.yml exec -T redis redis-cli info persistence | grep -q "aof_rewrite_in_progress:1"; do
  sleep 1
done

# 2. Copy the database state files directly from the Redis container using Docker CLI
timestamp=$(date +"%Y%m%d_%H%M%S")
backup_dest="$BACKUP_DIR/redis-backup-$timestamp"
mkdir -p "$backup_dest"

echo "Copying Redis data directory to backup path..."
if ! docker compose -f deploy/docker-compose.yml cp redis:/data "$backup_dest/data"; then
  echo "Error: Failed to copy data directory from Redis container." >&2
  exit 1
fi

# 3. Preserve secure permissions (only owner can read/write)
chmod -R 700 "$backup_dest"

echo "Backup created successfully at: $backup_dest"
echo "=== Redis Backup Complete ==="
