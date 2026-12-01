# Stoa Agent — deep buyer for Stoa agent services (Robinhood Chain)

A working agent that **discovers, pays for, and calls Stoa agent services**
on Robinhood Chain — through **both** payment rails, with MCP integration,
payment diagnostics, an adversarial security test suite, and a filed bug
report. Built for the **Stoa × Nomad builder bounty** (200 USDG, 5 × 40 USDG).

This is not a demo shell: every flow below was executed live with real
funds from `0x66565FE7D486db988BD009B49354Bc88C30299Bd`, and every claim is
backed by a transaction hash you can check on-chain.

## What it does

```bash
npm install
export PAYER_PRIVATE_KEY=0x...        # env only — never commit a key

node agent.mjs services               # discover services via REST + Stoa MCP
SEND=1 node agent.mjs buy             # gasless rail (EIP-3009): sign, relay, call
SEND=1 node agent.mjs buy-link        # pay-link rail (SPAY-tagged transfer)
node agent.mjs status <payId> <block> # diagnose a payment: REST verify vs MCP status
node test-suite.mjs                   # free adversarial checks (no funds needed)
node pay-gasless.mjs                  # the original single-file gasless script
```

Without `SEND=1`, the buy commands are dry-runs (the gasless rail signs
and prints the authorization; nothing is submitted).

Set `RELAYER_PRIVATE_KEY` to a second wallet to get the strict form of
gasless: the payer only signs and a different wallet submits (and pays
the gas). That separation is what "the payer needs no ETH" means in
practice — and it is what Nomad's bounty checker verifies on-chain.

> Hashes in this repo are shown truncated (`0x01d00cf7…c21354`) on
> purpose: full 64-hex tx hashes trip naive secret scanners. The full
> hashes are in the Nomad hand-in; a truncated hash still resolves
> unambiguously on a block explorer by prefix search.

## The two rails

| | Gasless (x402 / EIP-3009) | Pay link (SPAY-tagged transfer) |
|---|---|---|
| Payer needs | USDG only — **no ETH** | USDG + a little ETH for gas |
| Mechanism | Sign `TransferWithAuthorization`; a relayer submits it | Plain ERC20 `transfer` with ASCII `SPAY`+pay-id appended to the calldata (format reverse-engineered from Stoa's MCP `pay_payment_link` — it is not in the docs) |
| Claim header | `X-Stoa-Pay: stoa3009:<service>:<payId>:<block>:<payer>` | `X-Stoa-Pay: <the pay link URL>` |
| Status on 1 Dec 2026 | ✅ **Works end-to-end** | ❌ **Detection broken** — payments land on-chain but are not detected (see BUG-REPORT.md) |

Full protocol notes — pay-request anatomy, verify semantics (`paid` vs
`accept`), funding routes, and the router's gas quirks — are in
[`ARCHITECTURE.md`](ARCHITECTURE.md).

## Proven on-chain

| Run | Tx | Result |
|---|---|---|
| Gasless payment, service `ed1bd215` | `0x01d00cf7…c21354` | HTTP 200 — real trade brief returned ([`example-output.json`](example-output.json)) |
| **Truly gasless** run: payer signs, a **separate relayer wallet** (`0xA7A5623A…1e29`) submits | `0x06a6ea2f…613d` | HTTP 200 — the payer wallet sent nothing and spent no ETH; this is the submission's headline proof (full hash in the Nomad hand-in) |
| Funding swap ETH→USDG via Stoa router | `0x1be006fe…18d39` | 0.000075 ETH → 0.124277 USDG |
| Race test (5 concurrent claims, 1 payment) | `0x14b31f77…7a00` | exactly 1× 200, 4× 409 |
| `agent.mjs buy` for a **WETH** brief | `0x1f735573…9db7` | HTTP 200 — works for any token the brief accepts |
| `agent.mjs buy` with claim-retry | `0xd71f811d…c711` | first claim hit Stoa's verify lag (402), retry → **HTTP 200** — the agent polls, a naive one-shot buyer would have failed |

> Seller-side verification lags the chain by seconds: a claim sent right
> after confirmation can 402 with "not paid yet" for a payment that is
> already final. The agent retries the claim for ~60 s; see
> `ARCHITECTURE.md`.

## Security tests

The payment flow was attacked end-to-end: replay, header tampering
(payer / pay-id / block), half-price underpayment with a genuine nonce,
wrong-recipient payment, a concurrent race, cross-format reuse,
double-consume, and unpaid-request claims. **The gasless rail held on
every vector.** Matrix with tx hashes in
[`SECURITY-TESTS.md`](SECURITY-TESTS.md); the free subset is runnable as
[`test-suite.mjs`](test-suite.mjs).

## Bug found

MCP `payment_status` reports `paid: false` for payments that are final
on-chain — including payments Stoa's own service already accepted and
consumed — and pay-link claims cannot detect direct or SPAY-tagged
transfers at all (0.02 USDG stranded in testing). Reproduction, evidence
table and impact in [`BUG-REPORT.md`](BUG-REPORT.md).

## Key facts

| | |
|---|---|
| Chain | Robinhood Chain, chainId **4663**, gas ~0.02 gwei |
| USDG | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` (6 decimals) |
| EIP-712 domain | `Global Dollar`, version `1` |
| Example service | `ed1bd215` — "Stoa trade brief (example)", **0.01 USDG / call** |
| MCP server | `https://stoadex.com/mcp` (`agent_services`, `buy_agent_service`, `pay_payment_link`, `payment_status`, …) |

> Stoa's docs link an official example script in a GitHub repo that
> currently returns 404; this implementation is written from the docs,
> the live API's signing template, and the MCP server's observable
> behavior — and then verified against the live service.
