# FastPay — Architecture Overview

## Release Status: FastPay v1.0.0

FastPay v1.0.0 is stable. The APIs are frozen, but it remains process-local.

---

## 1. Component Topology

```
┌─────────────────────────────────────────────────────────────┐
│                        CLIENT                               │
│  (AI Agent / SDK / curl / MCP host)                        │
└──────────────────────────┬──────────────────────────────────┘
                           │  HTTP GET /api/resource (HTTPS)
                           │  or JSON-RPC tools/call
                           ▼
┌─────────────────────────────────────────────────────────────┐
│              FASTPAY PROXY  /  MCP SERVER                   │
│                                                             │
│  Proxy  → apps/proxy/src/server.ts                         │
│  MCP    → apps/mcp-server/src/server.ts                    │
│                                                             │
│  • Enforces HTTPS client transport for remote calls         │
│  • Performs Ed25519 signature checks (401 on failure)        │
│  • Delegates all settlement logic to the Runtime Bridge    │
└──────────────────────────┬──────────────────────────────────┘
                           │  verifyAndSettlePayment(...)
                           ▼
┌─────────────────────────────────────────────────────────────┐
│              RUNTIME BRIDGE  (@fastpay/sdk)                 │
│                                                             │
│  packages/sdk/src/bridge.ts                                 │
│                                                             │
│  • Manages process-local locking & replay cache             │
│  • Queries payer and receiver balances before/after         │
│  • Spawns: thru txn execute <programId> <hex>               │
│  • Verifies balance deltas and generates SettlementReceipt  │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────┐
│                   THRU SMART CONTRACTS                      │
│                                                             │
│  • fastpay-policy      (max_spend verification)             │
│  • fastpay-settlement  (native THRU asset transfer)         │
└─────────────────────────────────────────────────────────────┘
```

---

## 2. Runtime Bridge & Settlement Sequence

The Runtime Bridge is the single coordinator of the payment verification and execution flow.

```
Proxy/MCP            Runtime Bridge              Thru CLI / Node
   │                       │                           │
   │─── settle request ───>│                           │
   │                       │─── check local cache ────>│ (checks replay)
   │                       │─── acquire lock ─────────>│ (locks invoice)
   │                       │─── query before balance ─>│ (`thru txn execute` / get)
   │                       │─── submit transfer ──────>│ (`thru txn execute` settlement)
   │                       │─── query after balance ──>│ (`thru txn execute` / get)
   │                       │─── assert balance delta ─>│ (verifies payment)
   │                       │─── release lock ─────────>│ (updates replay cache)
   │                       │─── generate receipt ─────>│ (SettlementReceipt)
   |<─── settled status ───│                           │
   ▼                       ▼                           ▼
```

---

## 3. Invoice Lifecycle State Machine

FastPay tracks invoice states locally using a hash of the invoice properties as the primary key.

```
      [available]
           │
           ▼ (verifyAndSettlePayment invokes)
      [settling]  (process-local lock acquired with reservation TTL)
     /          \
    ▼            ▼
[settled]    [settlement_unknown]
(on success) (on timeout / CLI crash)
```

### Lifecycle States

- **`available`**: The invoice has not been settled and is free to be processed.
- **`settling`**: A process-local lock is acquired to block concurrent settlement requests. The lock is bounded by a TTL (`FASTPAY_SETTLEMENT_RESERVATION_TTL_MS`, default 30 seconds) to prevent infinite deadlocks.
- **`settled`**: The transaction succeeded on-chain, and balance deltas matched exactly. The invoice is permanently disabled from reuse.
- **`settlement_unknown`**: If the network times out or the CLI subprocess crashes mid-settlement, the invoice is frozen to prevent duplicate payments.

---

## 4. SettlementReceipt Contract

On successful settlement, the Runtime Bridge outputs a frozen `SettlementReceipt` object:

```typescript
interface SettlementReceipt {
  invoice_hash: string;
  settlement_tx: string;
  payer: string;
  receiver: string;
  amount: string;
  asset: string; // 'THRU'
  status: 'settled';
  timestamp: number;
  payer_balance_before: string;
  payer_balance_after: string;
  receiver_balance_before: string;
  receiver_balance_after: string;
}
```

---

## 5. Security and Transport Boundaries

- **HTTPS Transport Boundary**: Secure HTTPS communication is enforced for all remote requests. The SDK client automatically checks protocols and uses native Node.js TLS verification.
- **CI vs. Live Verification Boundary**: Deterministic PR checks run in offline mock mode using stubbed Runtime Bridge data. Live verification is opt-in, executed via manual workflows requiring network-connected nodes.
