# FastPay DigitalOcean Deployment System

This directory contains the infrastructure configuration, containerization files, and orchestration scripts required to deploy and maintain the persistent FastPay runtime on a single DigitalOcean VPS.

## Target Topology Architecture

```
                       Internet
                          │
                          ▼ (Ports 80/443, SSL Terminated)
                        Caddy
                          │
                          ▼ (HTTP on private port 8080)
                   fastpay-runtime
          ┌────────────────────────────────┐
          │   Proxy Server                 │
          │   Runtime Bridge               │
          │   thru CLI (v0.2.38)           │
          └────────────────────────────────┘
                          │
                          ▼ (Private network connection)
                        redis (Port 6379, AOF Enabled)
```

* **Caddy**: Acts as the reverse proxy, terminates SSL, enforces HSTS, and manages access logs securely.
* **fastpay-runtime**: Node.js container executing the compiled HTTP Proxy and SDK Runtime Bridge, invoking the globally installed `thru` CLI.
* **redis**: Alpine container running Redis 7 with Append-Only File (AOF) persistence enabled to track payment lifecycles atomically.
* **fastpay-mcp** (internal): Detached process accessed only by operators locally.

---

## 1. Prerequisites & Resource Requirements

* **Operating System**: Ubuntu 22.04 LTS or Debian 12.
* **CPU / Memory**: Minimum 1 vCPU and 1 GB RAM (Standard DigitalOcean Droplet).
* **Software**: Docker Engine (v24.0+) and Docker Compose Plugin.
* **DNS Resolution**: A wildcard or specific A record (e.g. `api.fastpay.example.com`) pointed at the Droplet's public IPv4 address.
* **Firewall (UFW)**: Port 80 and 443 open. Ports 6379, 8080, and others blocked externally.

---

## 2. Environment Configuration Setup

Configuration is managed via `deploy/env/runtime.env`.

> [!IMPORTANT]
> **DigitalOcean deployment must use FASTPAY_LIFECYCLE_STORE=redis.**
>
> **The memory adapter is for deterministic CI and local development only. It is not approved as the persistent DigitalOcean lifecycle store.**

To prepare the environment:
1. Copy the example configuration template:
   ```bash
   cp deploy/env/runtime.env.example deploy/env/runtime.env
   chmod 600 deploy/env/runtime.env
   ```
2. Populate the required program IDs and RPC endpoints:
   - `FASTPAY_POLICY_PROGRAM_ID`: Target policy program deployed on Thru Alphanet.
   - `FASTPAY_SETTLEMENT_PROGRAM_ID`: Target settlement program.
   - `FASTPAY_API_DOMAIN`: The resolving VPS domain name (e.g. `api.fastpay.example.com`).

---

## 3. Signer Setup Without Exposing Private Keys

The `thru` CLI manages keys via `~/.thru/cli/config.yaml`.
* **Security Principle**: Never put a raw private seed, key, or mnemonic into the `runtime.env` file.
* **Operational Flow**:
  1. SSH to the DigitalOcean VPS.
  2. Setup the config file under `/opt/fastpay/config/config.yaml`.
  3. Ensure it is mapped inside the runtime container via environment/keystore paths or mounted safely.

---

## 4. Operational Commands Reference

All orchestration scripts must be run from the repository root directory.

### Build Images
Builds the runtime and MCP images without cache using the pinned CLI version:
```bash
docker compose -f deploy/docker-compose.yml build --no-cache
```

### Start Services
Starts Redis, Caddy, and the FastPay Proxy/Bridge:
```bash
./deploy/scripts/deploy-runtime.sh deploy/env/runtime.env
```

### Stop Services
Stops running services without losing database state:
```bash
docker compose -f deploy/docker-compose.yml stop
```

### Restart Services
Restarts the active services:
```bash
docker compose -f deploy/docker-compose.yml restart
```

### Shutdown Services (Tear Down)
Stops and removes containers:
```bash
docker compose -f deploy/docker-compose.yml down
```
*(Warning: Never run with the `-v` flag, which deletes persistent volumes.)*

### Read Logs
Follow container logs:
```bash
docker compose -f deploy/docker-compose.yml logs -f --tail=100
```

---

## 5. Health Checks

To run the complete verification checks:
```bash
./deploy/scripts/health-check.sh
```

---

## 6. Redis Database Backup & Restore

### Backup
Triggers an atomic AOF write rewrite and saves a timestamped snapshot of `/data` to `/opt/fastpay/data/backups/`:
```bash
./deploy/scripts/backup-redis.sh
```

### Restore
Restores the database state from an explicit backup folder:
```bash
./deploy/scripts/restore-redis.sh /opt/fastpay/data/backups/redis-backup-YYYYMMDD_HHMMSS
```
*(This stops the runtime service, flushes the existing container's data directory, copies target AOF files, and restarts services safely.)*

---

## 7. Update & Rollback Procedures

### Update
Deploy a new version by specifying a Git reference:
```bash
FASTPAY_DEPLOY_REF=v1.0.1 ./deploy/scripts/deploy-runtime.sh deploy/env/runtime.env
```

### Rollback
Rollback to a previous reference:
```bash
FASTPAY_DEPLOY_REF=v1.0.0 ./deploy/scripts/deploy-runtime.sh deploy/env/runtime.env
```

---

## 8. Alphanet to Testnet/Mainnet Configuration Path

To point the VPS deployment at another network profile:
1. Update `FASTPAY_NETWORK` in `deploy/env/runtime.env` (e.g. `testnet` or `mainnet`).
2. Update the RPC URL (`FASTPAY_RPC_URL`) and explorer URL (`FASTPAY_EXPLORER_URL`).
3. Deploy/register the new program IDs and update `FASTPAY_POLICY_PROGRAM_ID` and `FASTPAY_SETTLEMENT_PROGRAM_ID` variables.
4. Redeploy with: `./deploy/scripts/deploy-runtime.sh deploy/env/runtime.env`.

---

## 9. MCP Server Internal Operator Usage

Since the FastPay MCP server operates strictly over standard input/output (stdio), it must be invoked interactively by operators:
```bash
docker compose -f deploy/docker-compose.yml --profile mcp run --rm fastpay-mcp
```
* There is no public port exposed for MCP.
* It communicates internal command signals and has no public HTTP/WebSocket transport.

---

## 10. Security & Firewall Expectations

* **Public Port exposure**: Only Caddy maps to ports `80` and `443` on the host.
* **Internal Ports**: Redis (6379) and Proxy (8080) have no host port mappings.
* **Access Logs**: The Caddy config filters out and deletes the `X-FastPay-Proof` header and `Authorization` headers before logging request entries.
