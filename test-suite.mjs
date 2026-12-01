#!/usr/bin/env node
/**
 * test-suite.mjs — runnable subset of SECURITY-TESTS.md (the free checks).
 * Uses the already-consumed payment from the documented real run, so it
 * costs nothing. Expected: every check PASSes (i.e. Stoa rejects correctly).
 *
 *   node test-suite.mjs
 */
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const EP = `https://stoadex.com/api/v1/services/example/brief?token=${USDG}`;
const CONSUMED = "stoa3009:ed1bd215:116b00fb7a73ceef:126884938:0x66565FE7D486db988BD009B49354Bc88C30299Bd";

let pass = 0, fail = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} — ${detail}`);
  ok ? pass++ : fail++;
};
const hit = async (header) => {
  const res = await fetch(EP, header ? { headers: { "X-Stoa-Pay": header } } : {});
  return { status: res.status, body: await res.text() };
};

// 1. No header -> 402 with x402 terms
let r = await hit(null);
check("no header rejected", r.status === 402 && r.body.includes("x402Version"), `HTTP ${r.status}`);

// 2. Replay of a consumed payment -> 409
r = await hit(CONSUMED);
check("replay consumed payment rejected", r.status === 409, `HTTP ${r.status} ${r.body.slice(0, 60)}`);

// 3. Tampered payer -> 402
r = await hit(CONSUMED.replace("0x66565FE7D486db988BD009B49354Bc88C30299Bd", "0x25f1a419a2c31ecfbf648df5eec8865fee479985"));
check("tampered payer rejected", r.status === 402, `HTTP ${r.status}`);

// 4. Tampered pay id -> 402
r = await hit(CONSUMED.replace("116b00fb7a73ceef", "116b00fb7a73ceee"));
check("tampered pay id rejected", r.status === 402, `HTTP ${r.status}`);

// 5. Genuine but UNPAID pay request (fresh /call, nothing submitted) -> 402
const call = await (await fetch("https://stoadex.com/api/v1/services/ed1bd215/call")).json();
r = await hit(`stoa3009:ed1bd215:${call.pay.id}:${call.pay.block}:0x66565FE7D486db988BD009B49354Bc88C30299Bd`);
check("unpaid request rejected", r.status === 402, `HTTP ${r.status}`);
r = await hit(call.pay.link);
check("unpaid pay-link rejected", r.status === 402, `HTTP ${r.status}`);

// 6. Verify semantics on the consumed payment: paid true, used true, accept false
const v = await (await fetch(
  `https://stoadex.com/api/v1/services/verify?service=ed1bd215&pay=${encodeURIComponent(CONSUMED)}&consume=1`
)).json();
check("verify reports used/not-accepted", v.paid === true && v.used === true && v.accept === false, JSON.stringify(v).slice(0, 120));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
