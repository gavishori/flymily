// Reads a photographed receipt into text: POST /receipt { image: "data:image/jpeg;base64,..." }
//   -> { store, date, time, currency, items: [{ name, qty, price }], extras: [{ name, price }], total, balanced }
// The picture goes to Cloudflare's own AI models (the AI binding) and is never stored.
// Signed-in FLYMILY users only. The free plan stops at 10,000 AI units a day instead of charging;
// a receipt takes about 60 to 150.

import { HttpError, verifyFirebaseToken } from "./feeds.js";

const READER = "@cf/meta/llama-4-scout-17b-16e-instruct";
const SECOND_READER = "@cf/google/gemma-4-26b-a4b-it"; // asked only when the first answer doesn't add up
const SECOND_READER_MS = 40_000;
const MAX_BODY = 3_000_000;

const PROMPT = `You read shop and restaurant receipts. Copy only what is printed; never invent or guess a line. Return JSON only:
{"store":string|null,"date":string|null,"time":"HH:MM"|null,"currency":"ISO code"|null,"items":[{"name":string,"qty":number,"price":number}],"extras":[{"name":string,"price":number}],"total":number|null}
date: copied exactly as printed, digits and separators in the same order.
time: 24-hour clock.
currency: only when a currency sign, code or the shop's address makes it clear.
items: every purchased product in printed order. name exactly as printed, in its own language. price is the line total, not the unit price. qty is 1 unless printed.
extras: discounts (negative), tax added on top, tip, service and fees. Leave out subtotal, payment method, change, and VAT that is already included in the prices.
total: the final amount paid.
If the picture is not a receipt return {"items":[],"extras":[],"total":null}.`;

export async function receiptRoute(request, url, env) {
  if (url.pathname !== "/receipt") return null;
  if (request.method !== "POST") throw new HttpError(405, "method");
  await verifyFirebaseToken((request.headers.get("Authorization") || "").replace(/^Bearer /, ""));
  if (Number(request.headers.get("Content-Length")) > MAX_BODY) throw new HttpError(413, "too-large");
  const raw = await request.text();
  if (raw.length > MAX_BODY) throw new HttpError(413, "too-large");
  let image;
  try { image = JSON.parse(raw).image; } catch { throw new HttpError(400, "bad-json"); }
  if (typeof image !== "string" || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image)) throw new HttpError(400, "image");

  const receipt = await readReceipt(env, image);
  if (!receipt.items.length && receipt.total == null) throw new HttpError(422, "not-a-receipt");
  return [receipt, 200];
}

export async function readReceipt(env, image) {
  let first = null;
  let failure = null;
  try { first = await ask(env, READER, image); } catch (e) { failure = e; }
  if (first?.balanced) return first;
  if (failure && isDailyLimit(failure)) throw new HttpError(429, "daily-limit");
  // A picture both readers find empty isn't worth a second wait
  if (first && !first.items.length && first.total == null) return first;
  let timer;
  const tooSlow = new Promise((resolve) => { timer = setTimeout(resolve, SECOND_READER_MS, null); });
  const second = await Promise.race([ask(env, SECOND_READER, image).catch((e) => { failure ||= e; return null; }), tooSlow]);
  clearTimeout(timer);
  const best = second?.balanced ? second : first || second;
  if (!best) {
    if (failure && isDailyLimit(failure)) throw new HttpError(429, "daily-limit");
    throw new HttpError(502, "reader");
  }
  return best;
}

const isDailyLimit = (e) => /neurons|daily|4006|\b3036\b/i.test(String(e?.message || e));

async function ask(env, model, image) {
  const answer = await env.AI.run(model, {
    messages: [{ role: "user", content: [{ type: "text", text: PROMPT }, { type: "image_url", image_url: { url: image } }] }],
    max_tokens: 4000, temperature: 0,
    ...(model === SECOND_READER && { chat_template_kwargs: { enable_thinking: false } }),
  });
  return cleanReceipt(parseAnswer(answer?.choices?.[0]?.message?.content ?? answer?.response));
}

// Models wrap their JSON in a code fence, or hand it over already parsed
export function parseAnswer(content) {
  if (content && typeof content === "object") return content;
  const text = String(content || "");
  return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
}

export function cleanReceipt(r) {
  const text = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const number = (v) => {
    const n = typeof v === "string" ? Number(v.replace(/[^\d.-]/g, "") || NaN) : v;
    return Number.isFinite(n) && Math.abs(n) < 10_000_000 ? Math.round(n * 100) / 100 : null;
  };
  const lines = (list) => (Array.isArray(list) ? list : []).slice(0, 200)
    .map((l) => ({ name: text(l?.name, 80), qty: number(l?.qty) || 1, price: number(l?.price) }))
    .filter((l) => l.price != null && (l.name || l.price));
  const items = lines(r.items).filter((l) => l.name);
  let extras = lines(r.extras).map(({ name, price }) => ({ name, price })).filter((l) => l.price);
  const total = number(r.total);
  const addsUp = (list) => total != null && Math.abs([...items, ...list].reduce((sum, l) => sum + l.price, 0) - total) < 0.015;
  let balanced = items.length > 0 && addsUp(extras);
  if (!balanced && items.length) {
    // VAT printed for information is already inside the prices: the sum is right only without that line
    const included = extras.findIndex((e) => addsUp(extras.filter((x) => x !== e)));
    if (included >= 0) {
      extras = extras.filter((_, i) => i !== included);
      balanced = true;
    }
  }
  return {
    store: text(r.store, 80), date: text(r.date, 20), time: /^([01]?\d|2[0-3]):[0-5]\d/.exec(text(r.time, 8))?.[0].padStart(5, "0") || "",
    currency: /^[A-Z]{3}$/.test(r.currency) ? r.currency : "",
    items, extras: extras.map((e) => ({ ...e, name: e.name || "תוספת" })), total, balanced,
  };
}
