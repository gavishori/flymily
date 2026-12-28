// Reads a photographed receipt into text: POST /receipt { image: "data:image/jpeg;base64,...", again?: true }
//   -> { store, address, date, time, currency, items: [{ name, qty, price }], extras: [{ name, price }], total, balanced }
// The picture goes to Cloudflare's own AI models (the AI binding) and is never stored.
// Signed-in FLYMILY users only. The free plan stops at 10,000 AI units a day instead of charging;
// a receipt takes about 50 to 100.
//
// The answer comes as plain lines, not JSON: writing it is most of the wait, and lines are half as long.
// POST /receipt/hebrew { store, items: ["TALENTI ICE CREAM", ...] }
//   -> { summary: "גלידה, יוגורט ופירות", items: ["גלידה", ...] }   what was bought, in Hebrew; "" where it can't be told
//
// An answer that doesn't add up is returned as it is; the app shows it and asks again (again: true), which
// goes to another model.

import { HttpError, readJson, verifyFirebaseToken } from "./feeds.js";

const READER = "@cf/meta/llama-4-scout-17b-16e-instruct";
const SECOND_READER = "@cf/google/gemma-4-26b-a4b-it";
const SECOND_READER_MS = 40_000;
const MAX_BODY = 3_000_000;

const PROMPT = `You read shop and restaurant receipts. Copy only what is printed; never invent or guess a line. Answer in plain lines only, no other text:
store: name
address: the shop's street address and city, as printed
date: exactly as printed, digits and separators in the same order
time: HH:MM, 24-hour clock
currency: ISO code, only when a currency sign, code or the shop's address makes it clear
then one line for every purchased product, in printed order:
+name|qty|price
name exactly as printed, in its own language. price is the line total, not the unit price. qty is 1 unless printed.
then one line for each discount (negative price), tax added on top, tip, service or fee:
*name|price
Leave out subtotal, payment method, change, and any VAT printed as included (כולל מע"מ, incl. VAT).
total: the final amount paid, copied as printed, never calculated
Leave out a line that isn't printed. If the picture is not a receipt answer only: none`;

const HEBREW = `These are the lines of one shop receipt, usually shortened English. For each line write what the product is, in plain everyday Hebrew, 1 to 4 words.
Rules: describe the kind of product (GREEK GODS YOGURT -> יוגורט יווני, LS BLACK/WHT STR -> חולצה ארוכה שחור-לבן, RCYCBLE BAG CHARGE -> שקית). Leave out brand names. Never guess: if a line gives only a color, size, brand or code (LEGEND GREY HEAT, DAISY, GEN MERCH), write ? instead.
Answer only in this form, every line in order:
1|Hebrew
2|Hebrew
summary|one short Hebrew line, up to 12 words, naming what was bought altogether, main things first. No shop name, no prices, no taxes.`;

export async function hebrewRoute(request, env) {
  if (request.method !== "POST") throw new HttpError(405, "method");
  await verifyFirebaseToken((request.headers.get("Authorization") || "").replace(/^Bearer /, ""));
  const { store, items } = await readJson(request);
  const names = (Array.isArray(items) ? items : []).slice(0, 60).map((n) => String(n ?? "").replace(/\s+/g, " ").trim().slice(0, 80));
  if (!names.length) throw new HttpError(400, "items");
  return [await inHebrew(env, String(store ?? "").slice(0, 80), names), 200];
}

export async function inHebrew(env, store, names) {
  const answer = await env.AI.run(SECOND_READER, {
    messages: [{ role: "system", content: HEBREW }, { role: "user", content: `Shop: ${store || "unknown"}\n${names.map((n, i) => `${i + 1}|${n}`).join("\n")}` }],
    max_tokens: 2500, temperature: 0, chat_template_kwargs: { enable_thinking: false },
  }).catch((e) => { throw isDailyLimit(e) ? new HttpError(429, "daily-limit") : new HttpError(502, "reader"); });
  return parseHebrew(answer?.choices?.[0]?.message?.content ?? answer?.response, names.length);
}

// Only lines that really are Hebrew are kept
export function parseHebrew(content, count) {
  const out = { summary: "", items: Array(count).fill("") };
  for (const line of String(content ?? "").split("\n")) {
    const m = /^\W*(\d+|summary)\W*\|\s*(.+?)\s*$/i.exec(line);
    if (!m || !/[א-ת]{2}/.test(m[2])) continue;
    if (/summary/i.test(m[1])) out.summary = m[2].slice(0, 140);
    else if (m[1] >= 1 && m[1] <= count) out.items[m[1] - 1] = m[2].slice(0, 60);
  }
  // With no product recognized, a summary could only be a guess
  if (!out.items.some(Boolean)) out.summary = "";
  return out;
}

export async function receiptRoute(request, url, env) {
  if (url.pathname === "/receipt/hebrew") return hebrewRoute(request, env);
  if (url.pathname !== "/receipt") return null;
  if (request.method !== "POST") throw new HttpError(405, "method");
  await verifyFirebaseToken((request.headers.get("Authorization") || "").replace(/^Bearer /, ""));
  if (Number(request.headers.get("Content-Length")) > MAX_BODY) throw new HttpError(413, "too-large");
  const raw = await request.text();
  if (raw.length > MAX_BODY) throw new HttpError(413, "too-large");
  let image, again;
  try { ({ image, again } = JSON.parse(raw)); } catch { throw new HttpError(400, "bad-json"); }
  if (typeof image !== "string" || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image)) throw new HttpError(400, "image");

  const receipt = await readReceipt(env, image, again === true);
  if (!receipt.items.length && receipt.total == null) throw new HttpError(422, "not-a-receipt");
  return [receipt, 200];
}

export async function readReceipt(env, image, again = false) {
  let failure = null;
  const attempt = (model) => ask(env, model, image).catch((e) => { failure ||= e; return null; });
  const first = again ? null : await attempt(READER);
  if (first) return first;
  if (failure && isDailyLimit(failure)) throw new HttpError(429, "daily-limit");
  let timer;
  const tooSlow = new Promise((resolve) => { timer = setTimeout(resolve, SECOND_READER_MS, null); });
  const second = await Promise.race([attempt(SECOND_READER), tooSlow]);
  clearTimeout(timer);
  if (second) return second;
  throw failure && isDailyLimit(failure) ? new HttpError(429, "daily-limit") : new HttpError(502, "reader");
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

// The "+" is sometimes left out, so any other line with a "|" is an item
export function parseAnswer(content) {
  const answer = { items: [], extras: [] };
  const known = (v) => (/^(none|null|n\/a|unknown|-)?$/i.test(v) ? "" : v);
  for (const line of String(content ?? "").split("\n").map((l) => l.trim())) {
    const parts = line.replace(/^[+*]/, "").split("|").map((part) => part.trim());
    if (parts.length > 1) {
      const price = parts.pop();
      if (line.startsWith("*")) answer.extras.push({ name: parts.join(" "), price });
      else {
        const qty = parts.length > 1 ? parts.pop() : 1;
        answer.items.push({ name: parts.join(" "), qty, price });
      }
      continue;
    }
    const field = /^(store|address|date|time|currency|total):\s*(.*)$/i.exec(line);
    if (field) answer[field[1].toLowerCase()] = known(field[2]);
  }
  if (!answer.items.length && !answer.total && !/^\W*none\W*$/i.test(String(content ?? ""))) throw new Error("unreadable answer");
  return answer;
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
  let total = number(r.total);
  // "כולל מע״מ" is already inside the prices. Some answers add it to the total anyway.
  const inside = extras.filter((e) => /כולל|\bincl/i.test(e.name));
  if (inside.length) {
    extras = extras.filter((e) => !inside.includes(e));
    const sum = [...items, ...extras].reduce((all, l) => all + l.price, 0);
    if (total != null && Math.abs(sum + inside.reduce((all, l) => all + l.price, 0) - total) < 0.015) total = Math.round(sum * 100) / 100;
  }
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
    store: text(r.store, 80), address: text(r.address, 160), date: text(r.date, 20), time: /^([01]?\d|2[0-3]):[0-5]\d/.exec(text(r.time, 8))?.[0].padStart(5, "0") || "",
    currency: /^[A-Z]{3}$/.test(r.currency) ? r.currency : /[א-ת]{2}/.test(items.map((i) => i.name).join(" ")) ? "ILS" : "",
    items, extras: extras.map((e) => ({ ...e, name: e.name || "תוספת" })), total, balanced,
  };
}
