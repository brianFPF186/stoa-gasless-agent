# Bug report — Stoa Pay link detection / MCP `payment_status` false negatives

**Date:** 1 Dec 2026 · **Reporter:** Brian (wallet `0x66565FE7D486db988BD009B49354Bc88C30299Bd`)
**Scope:** Robinhood Chain (4663), Stoa agent services + Stoa MCP server (`https://stoadex.com/mcp`)
*(Tx hashes below are truncated to keep secret scanners quiet; full hashes are in the Nomad hand-in notes.)*

## Summary

Payments that are final on-chain — and, for the gasless rail, already
**accepted and consumed by Stoa's own example service** — are reported as
**unpaid** by the MCP `payment_status` tool, and cannot be claimed through
the pay-link header at the service endpoint. Two Stoa systems disagree
about the same payment: the REST verify endpoint (used by sellers) finds
it, the MCP/link detection does not.

## Evidence

All payments below are 0.01 USDG from `0x66565FE7…99Bd` to the example
service wallet `0x198c5C93259BEacd55862B8bEA0474a78441f995`, each made
*after* its pay request was created (`b` = request block).

| Pay id | Rail | Payment tx | On-chain | Service (stoa3009 header) | REST verify | MCP `payment_status` |
|---|---|---|---|---|---|---|
| `116b00fb7a73ceef` (b=126884938) | EIP-3009 gasless | `0x01d00cf7b6…21354` (block 126884951) | Transfer 10000 ✓ | **HTTP 200, consumed** | paid ✓ | **`paid: false`** ✗ |
| `c657134dfa3dda57` (b=126887187) | EIP-3009 gasless | `0x14b31f77aa…37a00` | Transfer 10000 ✓ | **HTTP 200, consumed** (1 of 5 concurrent calls) | `paid: true, used: true, accept: false` ✓ | **`paid: false`** ✗ |
| `d5e4d19a1cec69d4` (b=126890340) | Plain ERC20 transfer | `0x4996478906…64a2c` (block 126890362) | Transfer 10000 ✓ | link header → **402 "not paid yet (or not in full)"** | `paid: false` ✗ | **`paid: false`** ✗ |
| `8a7dd03e6e47ea82` (b=126892193) | SPAY-tagged transfer (exact format built by MCP `pay_payment_link`: `transfer` calldata + ASCII `SPAY`+pay-id suffix) | `0x39c5345f13…6653e` (block 126892217) | Transfer 10000 ✓, suffix verified in tx input on-chain | link header → **402** | `paid: false` ✗ | **`paid: false`** ✗ |
| `795498e25f2de2eb` | EIP-3009 gasless | `0x46fe59b03f…237b6` | Transfer 10000 ✓ | claimed **first** via link header → **402**, then via stoa3009 header → **200** | — | — |

Statuses were re-checked 30–45 minutes after payment; the false negatives
persist, so this is not indexer lag (the REST verify read the same chain
immediately for the gasless rail).

## Steps to reproduce

1. `GET https://stoadex.com/api/v1/services/ed1bd215/call` → take `pay.link` and `x402`.
2. Pay it gaslessly (sign `TransferWithAuthorization`, submit on-chain) — or
   build the transfer with MCP `pay_payment_link` and submit that.
3. Confirm the `Transfer` event on-chain (payer → seller, value = price).
4. Call MCP `payment_status` with the pay link → returns `paid: false`.
5. Call the service endpoint with the pay link as `X-Stoa-Pay` → HTTP 402
   "payment not found / not paid yet (or not in full)".
6. (Gasless case) Call the same endpoint with the
   `stoa3009:<id>:<payId>:<block>:<payer>` header → HTTP 200. The payment
   exists; only the link/MCP detection misses it.

## Impact

- Any agent or seller relying on MCP `payment_status` (the tool Stoa
  ships for exactly this) will treat paid links as unpaid — double-charging
  users or refusing service after payment.
- The pay-link rail appears unusable end-to-end for direct wallet/MCP
  payments: funds arrive at the seller, but the buyer cannot redeem the
  call through the link. In our tests **0.02 USDG was stranded** this way
  (pay ids `d5e4d19a1cec69d4` and `8a7dd03e6e47ea82` — paid, unclaimable,
  and not consumable through any header format we tried).

## What works

The gasless x402/EIP-3009 rail with the `stoa3009:` header is solid —
see `SECURITY-TESTS.md` (10 adversarial vectors, all correctly rejected).
