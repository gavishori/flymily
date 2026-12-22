// node --test worker/test/receipt.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { cleanReceipt, parseAnswer, readReceipt, receiptRoute } from "../src/receipt.js";
import { receiptDay, receiptHtml } from "../../receipt-text.js";

const good = { store: "SAFEWAY", address: "1505 Bellevue Way NE, Bellevue WA", date: "06/02/27", time: "18:42", currency: "USD", items: [{ name: "MILK", qty: 1, price: 4.99 }, { name: "YOGURT", qty: 4, price: 7.16 }], extras: [{ name: "SAVINGS", price: -3 }, { name: "TAX", price: 1 }], total: 10.15 };
const wrong = { ...good, total: 99 };
const env = (...answers) => {
  const asked = [];
  return { asked, AI: { run: async (model) => { asked.push(model); const a = answers.shift(); if (a instanceof Error) throw a; return { response: lines(a) }; } } };
};
const lines = (r) => [`store: ${r.store}`, `address: ${r.address}`, `date: ${r.date}`, `time: ${r.time}`, `currency: ${r.currency}`, ...r.items.map((i) => `+${i.name}|${i.qty}|${i.price}`), ...r.extras.map((e) => `*${e.name}|${e.price}`), `total: ${r.total}`].join("\n");

test("an answer in lines is read", () => {
  assert.deepEqual(cleanReceipt(parseAnswer(lines(good))), { ...cleanReceipt(good) });
  const loose = parseAnswer("```\nstore: null\nMILK | 2 | $4.99\n+A|B|1|3.00\nBREAK\n*TAX 10.1%|1.00\nTotal: 8.99 USD\n```");
  assert.deepEqual(loose, { items: [{ name: "MILK", qty: "2", price: "$4.99" }, { name: "A B", qty: "1", price: "3.00" }], extras: [{ name: "TAX 10.1%", price: "1.00" }], store: "", total: "8.99 USD" });
  assert.equal(cleanReceipt(loose).balanced, true);
  assert.deepEqual(parseAnswer("none"), { items: [], extras: [] });
  assert.throws(() => parseAnswer("I cannot read this picture"));
});

test("items, discounts and tax add up to the total", () => {
  assert.equal(cleanReceipt(good).balanced, true);
  assert.equal(cleanReceipt(wrong).balanced, false);
});

test("VAT already inside the prices is dropped", () => {
  const r = cleanReceipt({ items: [{ name: "חלב", price: "7.10" }, { name: "לחם", price: 8.2 }], extras: [{ name: "", price: 2.3 }], total: 15.3 });
  assert.deepEqual([r.balanced, r.extras], [true, []]);
});

test("VAT printed as included never raises the total, and a Hebrew receipt is in shekels", () => {
  const items = [{ name: "חלב", price: 40 }, { name: "שקית", price: 5.6 }];
  for (const total of [52.56, 45.6]) {
    const r = cleanReceipt({ items, extras: [{ name: 'כולל מע"מ', price: 6.96 }], total });
    assert.deepEqual([r.total, r.extras, r.balanced, r.currency], [45.6, [], true, "ILS"]);
  }
});

test("junk in an answer is cleaned", () => {
  const r = cleanReceipt({ items: [{ name: "A", price: "abc" }, { price: 3 }, null, { name: "B", price: 2 }], extras: "x", total: null, currency: "dollars", time: "9:05" });
  assert.deepEqual([r.items, r.extras, r.total, r.currency, r.time, r.balanced], [[{ name: "B", qty: 1, price: 2 }], [], null, "", "09:05", false]);
});

test("an answer that doesn't add up comes back at once, and the second reader only when asked again", async () => {
  const once = env(wrong, good);
  assert.equal((await readReceipt(once, "x")).balanced, false);
  assert.equal(once.asked.length, 1);
  const again = env(good);
  assert.equal((await readReceipt(again, "x", true)).balanced, true);
  assert.match(again.asked[0], /gemma/);
  assert.equal((await readReceipt(env(new Error("down"), good), "x")).balanced, true);
});

test("failures are named", async () => {
  await assert.rejects(readReceipt(env(new Error("4006: you have used up your daily free allocation of 10,000 neurons")), "x"), { message: "daily-limit" });
  await assert.rejects(readReceipt(env(new Error("a"), new Error("b")), "x"), { message: "reader" });
  const url = new URL("https://x/receipt");
  await assert.rejects(receiptRoute(new Request(url, { method: "POST", body: "{}" }), url, {}), { message: "sign-in" });
  assert.equal(await receiptRoute(new Request("https://x/other"), new URL("https://x/other"), {}), null);
});

test("the date is taken only when the trip's dates leave one reading", () => {
  const trip = { start: "2027-05-30", end: "2027-06-30", today: "2027-06-20" };
  assert.equal(receiptDay("06/02/27", trip), "2027-06-02");
  assert.equal(receiptDay("15/06/2027", trip), "2027-06-15");
  assert.equal(receiptDay("2027-06-03", trip), "2027-06-03");
  assert.equal(receiptDay("06/07/2027", { start: "2027-06-01", end: "2027-07-30", today: "2027-07-20" }), "");
  for (const bad of ["", "31/02/2027", "06/02/24", "yesterday"]) assert.equal(receiptDay(bad, trip), "");
});

test("the text is one line per item, escaped", () => {
  const html = receiptHtml(cleanReceipt({ ...good, store: "A<b>" }));
  assert.match(html, /A&lt;b&gt;/);
  const text = html.replace(/<[^>]+>/g, "").split("\n");
  assert.equal(text[1], "כתובת: 1505 Bellevue Way NE, Bellevue WA");
  assert.equal(text[3], "YOGURT ×4 – 7.16");
});
