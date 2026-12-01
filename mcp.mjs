// Minimal client for Stoa's public MCP server (https://stoadex.com/mcp).
const MCP_URL = "https://stoadex.com/mcp";
let id = 0;

export async function mcpCall(name, args = {}) {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
  });
  const j = await res.json();
  if (j.error) throw new Error(`MCP ${name}: ${JSON.stringify(j.error)}`);
  const text = j.result?.content?.find((c) => c.type === "text")?.text;
  try { return JSON.parse(text); } catch { return text; }
}

export const mcpListServices = (query) => mcpCall("agent_services", query ? { query } : {});
export const mcpPaymentStatus = (url) => mcpCall("payment_status", { url });
export const mcpPayLinkTx = (url, payer) => mcpCall("pay_payment_link", { url, payer });
