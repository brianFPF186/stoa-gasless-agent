# Architecture — how Stoa agent-service payments actually work

Reverse-engineered and verified live on Robinhood Chain (chainId 4663),
1 Dec 2026, against the only listed service (`ed1bd215`, 0.01 USDG/call).
Two payment rails exist. They share the same pay request but **not** the
same detection — that asymmetry is the most important thing in this repo.

## The pay request

`GET /api/v1/services/<id>/call` mints a fresh, single-use pay request:

- `pay.id` — 16-hex payment id; `pay.block` — chain block at creation.
  Verification only looks at payments at/after this block, and the block
  in the claim header is validated (a wildly wrong block → "not found";
  the exact block works).
- `pay.link` — a `stoadex.com/pay?...` URL for the pay-link rail.
- `x402` — the gasless rail: `payTo`, `maxAmountRequired` (USDG, 6 dp),
  a single-use `nonce`, and an almost-complete EIP-712 signing template.

Nothing is stored server-side at this point; the chain is the database.

## Rail 1 — gasless x402 / EIP-3009 (works)

1. Payer signs `TransferWithAuthorization` (EIP-712 domain
   `{name: "Global Dollar", version: "1", chainId: 4663,
   verifyingContract: USDG}`; `validBefore` ≤ 1 hour ahead). The payer
   needs USDG but **no ETH**.
2. Any relayer submits `USDG.transferWithAuthorization(...)`; the relayer
   pays the (tiny, ~0.02 gwei) gas. Stoa never submits or holds funds.
3. Buyer calls the service with
   `X-Stoa-Pay: stoa3009:<serviceId>:<payId>:<block>:<payer>`.
4. The seller verifies via `GET /api/v1/services/verify?...&consume=1`:
   Stoa looks for the `AuthorizationUsed(payer, nonce)` event plus a
   transfer ≥ price to the seller wallet in that transaction, and marks
   the payment consumed atomically (a 5-way concurrent race produced
   exactly one HTTP 200).

**Verify semantics that matter:** the response separates `paid` from
`accept`. A consumed payment still reports `paid: true` — with
`used: true, accept: false`. A seller who checks only `paid` will serve
twice; Stoa's own example service checks correctly (replays get HTTP 409).

**Verification lag (measured):** the seller-side read of the chain lags
real time by seconds. A claim made ~1 s after the payment's first
confirmation returned 402 "not paid yet"; the identical claim seconds
later returned 200. Buyers must poll the claim (402 "not paid yet" is
retryable; 409 is terminal) — `agent.mjs` does this for up to ~60 s. The
block field in the header behaves as a scan window: the exact request
block and the payment's own block both resolve, while a wildly wrong
block (e.g. `1`) does not.

## Rail 2 — pay link with SPAY-tagged transfer (detection broken)

The docs present the link as the simple rail ("pay it from a wallet").
The actual tagging format is not in the docs — it is visible in the
unsigned transaction built by Stoa's MCP tool `pay_payment_link`:

```
data = ERC20 transfer(to, amount) calldata
     + hex( ASCII "SPAY" || payId )        ← appended suffix, ignored by the token contract
```

i.e. the payment is attributed by trailing calldata bytes naming the pay
id. Executing exactly that transaction lands a perfect on-chain payment
(Transfer event, correct amount/recipient/block) — yet, as of 1 Dec 2026,
neither the service's link-header verification nor MCP `payment_status`
detects it, nor do they detect a plain transfer, nor even a gasless
payment claimed link-first. Full evidence in `BUG-REPORT.md`.

## Funding a payer on Robinhood Chain

- Swap in-chain via Stoa's router:
  `GET /api/v1/quote?chain=robinhood&sellToken=native&buyToken=<USDG>&amount=<wei>&slippageBps=50&taker=<wallet>`
  returns `{amountOut, minOut, tx{to,data,value}}` (2 bps fee, deducted).
  Caution from experience: the router's swaps are gas-hungry
  (~750k gas used; `eth_estimateGas` quoted ~1.5M) — with a small wallet,
  an aggressive `maxFeePerGas` multiplier makes the *upfront reserve*
  exceed the balance even though the real cost is ~0.00003 ETH.
- Or bridge in (LI.FI/Across) from Base/Arbitrum/Ethereum/Optimism/BNB —
  quotes only; minimums/fees are not published, so check before sending
  small amounts.

## Trust notes

- One payment = one call, enforced on the seller side via consume.
- Payments are irreversible; a wrong `payTo` or an under-priced
  authorization is rejected by verify but the transferred funds are gone
  (our underpayment test donated 0.005 USDG to the seller's wallet).
- The official example repo linked from the docs (`StoaDex/Stoa` on
  GitHub) returns 404 — this implementation is written from the docs,
  the live `/call` template, and the MCP server's observable behavior.
