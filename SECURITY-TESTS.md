# Security tests — Stoa gasless (x402 / EIP-3009) payment flow

End-to-end adversarial tests run against the live Stoa example service
(`ed1bd215`, 0.01 USDG/call) on Robinhood Chain, 1 Dec 2026, from payer
`0x66565FE7D486db988BD009B49354Bc88C30299Bd`. Every funded test used a real
signed authorization submitted on-chain. **Result: the flow held on every
vector — no payment could be forged, discounted, replayed or double-spent.**

| # | Test | Expected | Got | Evidence |
|---|------|----------|-----|----------|
| 1 | Replay an already-consumed `stoa3009:` header | reject | **409** `this payment was already used for a call` | payment tx `0x01d00cf7…c21354` |
| 2 | Tamper header: payer address swapped to another wallet | reject | **402** `payment not found / not paid yet` | — (header-only) |
| 3 | Tamper header: one character changed in the payment id | reject | **402** `payment not found` | — (header-only) |
| 4 | No payment header at all | 402 + x402 `accepts` | **402** with full x402 terms | — |
| 5 | **Underpayment**: sign + submit 0.005 USDG (half price) with a genuine `/call` nonce, then call | reject | **402** `payment not found / not paid yet` | tx `0x6413d8d527…e3dfe` |
| 6 | **Wrong recipient**: sign + submit the full 0.01 USDG to a *different* wallet using the `/call` nonce, then call | reject | **402** `the authorization was used, but not to pay this service's wallet` | tx `0xc2d7229b4b…f33e1` |
| 7 | **Race**: 5 concurrent calls with one fresh payment header | exactly 1 success | **1× 200, 4× 409** — consume is atomic | tx `0x14b31f77aa…37a00` |
| 8 | **Cross-format**: after a gasless (EIP-3009) payment is consumed, present the *pay-link* header for the same payment | reject | **402** `not paid yet (or not in full)` | same tx as #7 |
| 9 | Tamper header: block set to `1` on a fresh, valid payment | reject | **402** `payment not found`; the correct header then succeeded with **200** | tx `0xe47b3d06bc…096cc` |
| 10 | `GET /api/v1/services/verify?consume=1` twice on a consumed payment | `used: true, accept: false` | **`paid: true, used: true, accept: false`** both times — sellers must check `accept`, and Stoa's own service does (see #1) | same tx as #7 |

## Round 2 — the pay-link rail and MCP detection (all FAIL — see BUG-REPORT.md)

| # | Test | Expected | Got | Evidence |
|---|------|----------|-----|----------|
| 11 | Claim with a genuine but **unpaid** pay request (stoa3009 header) | reject | **402** `not paid yet` ✓ held | — |
| 12 | Claim with a genuine but **unpaid** pay link | reject | **402** ✓ held | — |
| 13 | Pay the link with a **plain ERC20 transfer** (exact amount, correct wallet, after the request block), claim via link | accept | **402** `not paid yet (or not in full)` ✗ **broken** | tx `0x4996478906…64a2c` |
| 14 | Pay the link with a **SPAY-tagged transfer** (exact format built by Stoa's own MCP `pay_payment_link`) | accept | **402**, MCP `payment_status` still `paid: false` ✗ **broken** | tx `0x39c5345f13…6653e` |
| 15 | MCP `payment_status` on links already **paid gaslessly and consumed by the service** (ids `116b00fb7a73ceef`, `c657134dfa3dda57`) | `paid: true` | **`paid: false`** ✗ **broken** (REST verify says paid) | txs `0x01d00cf7…c21354`, `0x14b31f77…7a00` |

## One genuinely broken step (docs, not payments)

The official docs (<https://stoadex.com/docs/agent-services>) link an example
script, `examples/agent-services/pay-gasless.mjs`, in the GitHub repo
`StoaDex/Stoa` — as of 1 Dec 2026 the organisation and repo return
**HTTP 404**, so the linked example cannot be read. This repo reimplements
the flow from the docs plus the signing template in the live `/call`
response, which turned out to be sufficient.
