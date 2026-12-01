#!/usr/bin/env node
/**
 * pay-gasless.mjs — pay a Stoa agent service GASLESSLY via x402 / EIP-3009.
 *
 * Flow (Robinhood Chain, chainId 4663, USDG):
 *   1. GET /api/v1/services/<id>/call        -> x402 payment request (payTo, amount, nonce, EIP-712 template)
 *   2. Payer SIGNS TransferWithAuthorization (EIP-712) — the payer needs NO ETH, only USDG.
 *   3. A relayer submits USDG.transferWithAuthorization(...) on-chain and pays the gas.
 *      (Here the relayer defaults to the payer wallet; set RELAYER_PRIVATE_KEY to use a separate one.)
 *   4. Call the service endpoint with header  X-Stoa-Pay: stoa3009:<serviceId>:<paymentId>:<block>:<payer>
 *   5. The seller verifies the payment once (consume=1) and returns the service result.
 *
 * Safety: the script only signs and prints the authorization unless SEND=1 is set.
 * Keys are read from environment variables only — never hardcode or commit them.
 *
 * Usage:
 *   PAYER_PRIVATE_KEY=0x... node pay-gasless.mjs            # dry-run: sign only
 *   PAYER_PRIVATE_KEY=0x... SEND=1 node pay-gasless.mjs     # submit on-chain + call the service
 *
 * Optional env:
 *   SERVICE_ID   (default ed1bd215, the "Stoa trade brief (example)" service)
 *   TOKEN        token address the example brief should analyse (default: USDG itself)
 *   RPC_URL      (default https://robinhood-rpc.publicnode.com)
 *   RELAYER_PRIVATE_KEY  separate relayer wallet (must hold a little ETH on Robinhood Chain)
 */
import { ethers } from "ethers";

const API = "https://stoadex.com/api/v1";
const SERVICE_ID = process.env.SERVICE_ID || "ed1bd215";
const RPC_URL = process.env.RPC_URL || "https://robinhood-rpc.publicnode.com";
const SEND = process.env.SEND === "1";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const TOKEN = process.env.TOKEN || USDG;

const payerKey = process.env.PAYER_PRIVATE_KEY;
if (!payerKey) {
  console.error("Set PAYER_PRIVATE_KEY in the environment (never commit it).");
  process.exit(1);
}

const provider = new ethers.JsonRpcProvider(RPC_URL, 4663);
const payer = new ethers.Wallet(payerKey, provider);
const relayer = process.env.RELAYER_PRIVATE_KEY
  ? new ethers.Wallet(process.env.RELAYER_PRIVATE_KEY, provider)
  : payer;

console.log("payer  :", payer.address, "(signs only — gasless)");
console.log("relayer:", relayer.address, "(pays the gas)");

// --- sanity: balances -------------------------------------------------------
const usdg = new ethers.Contract(
  USDG,
  ["function balanceOf(address) view returns (uint256)",
   "function transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)"],
  relayer
);
const usdgBal = await usdg.balanceOf(payer.address);
console.log("payer USDG balance:", ethers.formatUnits(usdgBal, 6));

// --- 1. fresh payment request ----------------------------------------------
const call = await (await fetch(`${API}/services/${SERVICE_ID}/call`)).json();
const x = call.x402;
if (!x || !x.nonce || !x.sign) throw new Error("no x402 block in /call response");
console.log(`service: ${call.service.name} — price ${call.service.price} USDG (pay id ${call.pay.id}, block ${call.pay.block})`);
if (usdgBal < BigInt(x.maxAmountRequired)) throw new Error("payer USDG balance below price");

// --- 2. sign the EIP-3009 authorization -------------------------------------
const validBefore = Math.floor(Date.now() / 1000) + 3600; // at most 1 hour ahead
const message = {
  from: payer.address,
  to: x.payTo,
  value: BigInt(x.maxAmountRequired),
  validAfter: 0n,
  validBefore: BigInt(validBefore),
  nonce: x.nonce,
};
const types = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};
const domain = x.sign.domain; // { name: "Global Dollar", version: "1", chainId: 4663, verifyingContract: USDG }
const signature = await payer.signTypedData(domain, types, message);
const { v, r, s } = ethers.Signature.from(signature);
console.log("authorization signed. nonce:", x.nonce);

if (!SEND) {
  console.log("\nDRY-RUN (SEND!=1): nothing submitted on-chain.");
  console.log(JSON.stringify({ message: { ...message, value: message.value.toString(), validAfter: "0", validBefore: String(validBefore) }, v, r, s }, null, 2));
  process.exit(0);
}

// --- 3. relayer submits on-chain --------------------------------------------
const blk = await provider.getBlock("latest");
const baseFee = blk.baseFeePerGas ?? 20054000n;
const tx = await usdg.transferWithAuthorization(
  message.from, message.to, message.value, message.validAfter, message.validBefore, message.nonce, v, r, s,
  { maxFeePerGas: (baseFee * 6n) / 5n + 1000000n, maxPriorityFeePerGas: 1000000n }
);
console.log("submitted, waiting for confirmation… tx:", tx.hash);
const rcpt = await tx.wait(1);
if (rcpt.status !== 1) throw new Error("transferWithAuthorization reverted");
console.log("confirmed in block", rcpt.blockNumber, "gasUsed", rcpt.gasUsed.toString());

// --- 4. call the service with the payment header -----------------------------
const header = `stoa3009:${SERVICE_ID}:${call.pay.id}:${call.pay.block}:${payer.address}`;
const url = `${call.service.endpoint}?token=${TOKEN}`;
const res = await fetch(url, { headers: { "X-Stoa-Pay": header } });
const body = await res.text();
console.log(`\nservice response (HTTP ${res.status}):`);
console.log(body);

console.log("\n--- submission evidence ---");
console.log("payment tx hash:", tx.hash);
console.log("explorer:", `https://robinhoodchain.blockscout.com/tx/${tx.hash}`);
console.log("X-Stoa-Pay header:", header);
