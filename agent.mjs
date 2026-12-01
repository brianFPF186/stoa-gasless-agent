#!/usr/bin/env node
/**
 * agent.mjs — a Stoa agent-services buyer with BOTH payment rails, MCP
 * discovery and built-in payment diagnostics.
 *
 * Commands:
 *   node agent.mjs services                     List services (REST + MCP cross-check)
 *   node agent.mjs buy [--token <addr>]         GASLESS rail: sign EIP-3009, relayer submits, call service
 *   node agent.mjs buy-link [--token <addr>]    PAY-LINK rail: SPAY-tagged USDG transfer, claim via link header
 *   node agent.mjs status <payId> <block>       Diagnose a payment: REST verify vs MCP payment_status
 *
 * Env: PAYER_PRIVATE_KEY (required for buy/buy-link), RELAYER_PRIVATE_KEY
 * (optional, defaults to payer), SEND=1 to actually submit (otherwise the
 * gasless rail only signs — a dry-run), SERVICE_ID, RPC_URL, TOKEN.
 *
 * Keys come from the environment only. Never commit them.
 */
import { ethers } from "ethers";
import { listServices, getCall, verify, callService, USDG } from "./lib/stoa.mjs";
import { mcpListServices, mcpPaymentStatus } from "./lib/mcp.mjs";

const RPC_URL = process.env.RPC_URL || "https://robinhood-rpc.publicnode.com";
const SERVICE_ID = process.env.SERVICE_ID || "ed1bd215";
const SEND = process.env.SEND === "1";
const args = process.argv.slice(2);
const cmd = args[0] || "buy";
const tokenArg = args.includes("--token") ? args[args.indexOf("--token") + 1] : process.env.TOKEN || USDG;

const feeOverrides = async (provider) => {
  const blk = await provider.getBlock("latest");
  const base = blk.baseFeePerGas ?? 20054000n;
  return { maxFeePerGas: (base * 6n) / 5n + 1000000n, maxPriorityFeePerGas: 1000000n };
};

function wallets(provider) {
  const key = process.env.PAYER_PRIVATE_KEY;
  if (!key) throw new Error("Set PAYER_PRIVATE_KEY in the environment (never commit it).");
  const payer = new ethers.Wallet(key, provider);
  const relayer = process.env.RELAYER_PRIVATE_KEY ? new ethers.Wallet(process.env.RELAYER_PRIVATE_KEY, provider) : payer;
  return { payer, relayer };
}

const AUTH_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
  ],
};

// The seller's verification reads the chain with a variable lag (observed:
// a claim 1s after confirmation returned 402 "not paid yet", then succeeded
// on retry seconds later with the same header). A serious buyer MUST poll:
// 402 "not paid yet" is retryable; 200/409/anything else is terminal.
async function claimWithRetry(call, header, token, tries = 12, delayMs = 5000) {
  let out;
  for (let i = 1; i <= tries; i++) {
    out = await callService(call, header, token);
    if (out.status !== 402 || !out.body.includes("not paid yet")) return out;
    console.log(`claim attempt ${i}: payment not indexed yet, retrying in ${delayMs / 1000}s…`);
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return out;
}

async function buyGasless() {
  const provider = new ethers.JsonRpcProvider(RPC_URL, 4663);
  const { payer, relayer } = wallets(provider);
  const call = await getCall(SERVICE_ID);
  const x = call.x402;
  console.log(`service ${call.service.name} — ${call.service.price} USDG/call, pay id ${call.pay.id}`);
  console.log(`payer ${payer.address} (signs only) · relayer ${relayer.address} (pays gas)`);

  const validBefore = Math.floor(Date.now() / 1000) + 3600;
  const message = {
    from: payer.address, to: x.payTo, value: BigInt(x.maxAmountRequired),
    validAfter: 0n, validBefore: BigInt(validBefore), nonce: x.nonce,
  };
  const signature = await payer.signTypedData(x.sign.domain, AUTH_TYPES, message);
  const { v, r, s } = ethers.Signature.from(signature);
  if (!SEND) { console.log("DRY-RUN: authorization signed, nothing submitted. Set SEND=1 to execute."); return; }

  const usdg = new ethers.Contract(USDG,
    ["function transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)"], relayer);
  const tx = await usdg.transferWithAuthorization(message.from, message.to, message.value,
    message.validAfter, message.validBefore, message.nonce, v, r, s, await feeOverrides(provider));
  console.log("payment tx:", tx.hash);
  const rcpt = await tx.wait(1);
  if (rcpt.status !== 1) throw new Error("transferWithAuthorization reverted on-chain");

  const header = `stoa3009:${SERVICE_ID}:${call.pay.id}:${call.pay.block}:${payer.address}`;
  const out = await claimWithRetry(call, header, tokenArg);
  console.log(`service HTTP ${out.status}:`, out.body.slice(0, 400));
  if (out.status !== 200) throw new Error("service did not accept the gasless payment");
  console.log("evidence: tx", tx.hash, "| header", header);
}

async function buyLink() {
  const provider = new ethers.JsonRpcProvider(RPC_URL, 4663);
  const { payer } = wallets(provider);
  const call = await getCall(SERVICE_ID);
  console.log(`service ${call.service.name} — ${call.service.price} USDG/call, pay id ${call.pay.id}`);
  // The pay-link rail tags a plain ERC20 transfer by appending
  // "SPAY" + <payment id> (ASCII) to the transfer calldata — the format
  // Stoa's own MCP pay_payment_link builds. See ARCHITECTURE.md.
  const iface = new ethers.Interface(["function transfer(address,uint256) returns (bool)"]);
  const base = iface.encodeFunctionData("transfer", [call.pay.to, BigInt(call.x402.maxAmountRequired)]);
  const data = base + ethers.hexlify(ethers.toUtf8Bytes("SPAY" + call.pay.id)).slice(2);
  if (!SEND) { console.log("DRY-RUN: would send SPAY-tagged transfer. Set SEND=1 to execute."); return; }
  const tx = await payer.sendTransaction({ to: USDG, data, value: 0n, ...(await feeOverrides(provider)) });
  console.log("SPAY transfer tx:", tx.hash);
  await tx.wait(1);
  const out = await callService(call, call.pay.link, tokenArg);
  console.log(`service HTTP ${out.status}:`, out.body.slice(0, 300));
  const st = await mcpPaymentStatus(call.pay.link).catch((e) => String(e));
  console.log("MCP payment_status:", JSON.stringify(st).slice(0, 200));
  if (out.status !== 200) {
    console.log("NOTE: as of 1 Dec 2026 the link rail does not detect direct transfers — see BUG-REPORT.md.");
  }
}

async function status(payId, block) {
  const provider = new ethers.JsonRpcProvider(RPC_URL, 4663);
  const { payer } = wallets(provider);
  const header = `stoa3009:${SERVICE_ID}:${payId}:${block}:${payer.address}`;
  const link = `https://stoadex.com/pay?to=0x198c5C93259BEacd55862B8bEA0474a78441f995&amount=0.01&id=${payId}&b=${block}`;
  console.log("REST verify (consume=0):", JSON.stringify(await verify(SERVICE_ID, header, 0)));
  console.log("MCP payment_status     :", JSON.stringify(await mcpPaymentStatus(link)));
}

if (cmd === "services") {
  const rest = await listServices();
  console.log("REST:", rest.map((s) => `${s.id} ${s.name} — ${s.price} USDG, ${s.calls} calls`).join("\n"));
  const mcp = await mcpListServices();
  console.log("MCP :", JSON.stringify(mcp).slice(0, 300));
} else if (cmd === "buy") {
  await buyGasless();
} else if (cmd === "buy-link") {
  await buyLink();
} else if (cmd === "status") {
  await status(args[1], args[2]);
} else {
  console.error(`unknown command: ${cmd} (services | buy | buy-link | status)`);
  process.exit(1);
}
