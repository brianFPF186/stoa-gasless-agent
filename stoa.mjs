// Minimal Stoa REST client (Robinhood Chain agent services).
export const API = "https://stoadex.com/api/v1";
export const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";

export async function listServices() {
  const r = await (await fetch(`${API}/services`)).json();
  return r.services;
}

export async function getCall(serviceId) {
  const r = await fetch(`${API}/services/${serviceId}/call`);
  if (!r.ok) throw new Error(`/call failed: HTTP ${r.status}`);
  return r.json();
}

// Seller-side verification. A payment counts only when `accept` is true:
// `paid: true` alone is NOT enough (a consumed payment still reports paid).
export async function verify(serviceId, payHeader, consume = 0) {
  const u = `${API}/services/verify?service=${serviceId}&pay=${encodeURIComponent(payHeader)}&consume=${consume}`;
  return (await fetch(u)).json();
}

export async function callService(call, payHeader, token) {
  const url = `${call.service.endpoint}?token=${token}`;
  const res = await fetch(url, { headers: { "X-Stoa-Pay": payHeader } });
  return { status: res.status, body: await res.text() };
}
