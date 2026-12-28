// node --test worker/test/match.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { matchReceipt, readExif, withReceipt } from "../../receipt-match.js";
import { inHebrew, receiptHtml } from "../../receipt-text.js";
import { parseHebrew } from "../src/receipt.js";

const today = "2026-12-28";
const charge = (dateIso, amount, title, more = {}) => ({ dateIso, amount, title, currency: "USD", source: "chase", desc: "מצ׳ייס, אוטומטית", category: "קניות", ...more });
const trip = (expenses) => ({ start: "2026-12-11", end: "2026-12-26", expenses });
const safeway = { store: "SAFEWAY", address: "15100 S.E. 38th St., Bellevue WA 98006", date: "12/14/26", time: "08:21", currency: "USD", total: 11.75, items: [{ name: "CUCUMBERS", qty: 1, price: 1.29 }], extras: [] };
const shot = { local: "2026-12-14T08:21:35", offset: "-08:00" };

test("a receipt goes to the charge of its minute, not to the same sum on another day", () => {
  const t = trip({ a: charge("2026-12-20T16:21:00Z", 11.75, "SAFEWAY"), b: charge("2026-12-14T16:21:00Z", 11.75, "SAFEWAY"), c: charge("2026-12-14T16:25:00Z", 5.98, "SULTAN") });
  assert.deepEqual(matchReceipt(safeway, shot, t, today), { id: "b", why: "amount" });
  assert.deepEqual(matchReceipt(safeway, {}, t, today), { id: "b", why: "amount" });
  // Photographed a week later, in another zone's daylight: the printed time still decides
  assert.equal(matchReceipt(safeway, { local: "2026-12-22T11:24:54", offset: "-08:00" }, t, today).id, "b");
});

test("a purchase that has its receipt isn't given another", () => {
  const t = trip({ b: charge("2026-12-14T16:21:00Z", 11.75, "SAFEWAY", { desc: "פירוט קבלה: Safeway" }) });
  assert.deepEqual(matchReceipt(safeway, shot, t, today), { already: "b" });
});

test("a different amount matches only a tip or a gas alert, at that minute, and only one", () => {
  const dinner = { ...safeway, total: 50 };
  const food = { category: "מזון - מסעדות / סופר" };
  assert.deepEqual(matchReceipt(dinner, shot, trip({ a: charge("2026-12-14T16:25:00Z", 60, "DINER", food) }), today), { id: "a", why: "time" });
  assert.equal(matchReceipt(dinner, shot, trip({ a: charge("2026-12-14T16:25:00Z", 60, "SHOP") }), today), null);
  assert.equal(matchReceipt(dinner, shot, trip({ a: charge("2026-12-14T17:25:00Z", 60, "DINER", food) }), today), null);
  assert.equal(matchReceipt(dinner, {}, trip({ a: charge("2026-12-14T16:25:00Z", 60, "DINER", food) }), today), null);
  assert.deepEqual(matchReceipt(dinner, shot, trip({ g: charge("2026-12-14T16:20:00Z", 0, "ARCO") }), today), { id: "g", why: "time" });
  assert.equal(matchReceipt(dinner, shot, trip({ g: charge("2026-12-14T16:20:00Z", 0, "ARCO"), a: charge("2026-12-14T16:25:00Z", 60, "DINER", food) }), today), null);
});

test("without a printed date the photo's time decides, and nothing at all matches nothing", () => {
  const undated = { ...safeway, date: "", time: "" };
  const t = trip({ a: charge("2026-12-14T16:15:00Z", 11.75, "SAFEWAY") });
  assert.equal(matchReceipt(undated, shot, t, today).id, "a");
  assert.equal(matchReceipt(undated, { local: "2026-12-14T07:00:00", offset: "-08:00" }, t, today), null);
  assert.equal(matchReceipt(undated, {}, t, today), null);
});

test("the owner's text and amount stay, and a looked-up address gives way", () => {
  const e = { amount: 11.75, desc: "לארוחת ערב <3\nכתובת משוערת, כדאי לבדוק: 1 A St\nסוג העסק: סופרמרקט", descHtml: '<div>לארוחת ערב &lt;3</div>\n<div class="auto-place"><div>כתובת משוערת, כדאי לבדוק: <bdi>1 A St</bdi></div>\n<div>סוג העסק: <bdi>סופרמרקט</bdi></div></div>' };
  const out = withReceipt(e, inHebrew(safeway, { summary: "ירקות", items: ["מלפפונים"] }));
  assert.equal(out.desc, "לארוחת ערב <3\nסוג העסק: סופרמרקט\nפירוט קבלה: SAFEWAY\nכתובת: 15100 S.E. 38th St., Bellevue WA 98006\nמה נקנה: ירקות\nמלפפונים · CUCUMBERS – 1.29\nסה״כ – 11.75");
  assert.ok(!out.descHtml.includes("1 A St") && out.descHtml.includes("לארוחת ערב &lt;3") && out.descHtml.includes("סופרמרקט"));
  assert.ok(!("amount" in out));
  assert.equal(withReceipt({ amount: 0, desc: "" }, safeway).amount, 11.75);
});

test("Hebrew answers are kept only when they are Hebrew, and a Hebrew receipt isn't repeated", () => {
  assert.deepEqual(parseHebrew("1|גלידה\n2|?\n3| Bag\n9|עוד\nsummary|גלידה ושקית", 3), { summary: "גלידה ושקית", items: ["גלידה", "", ""] });
  assert.equal(parseHebrew("1|?\nsummary|לא ניתן לזהות", 1).summary, "");
  assert.ok(!receiptHtml(inHebrew({ items: [{ name: "חלב", qty: 1, price: 7 }], extras: [], total: 7 }, { summary: "", items: ["חלב"] })).includes("·"));
});

test("the time, zone and place are read from a photo", () => {
  const b = new DataView(new ArrayBuffer(400));
  let o = 0; const base = 12;
  b.setUint16(0, 0xffd8); b.setUint16(2, 0xffe1); b.setUint16(4, 380); b.setUint32(6, 0x45786966);
  const u16 = (at, v) => b.setUint16(base + at, v), u32 = (at, v) => b.setUint32(base + at, v);
  const str = (at, s) => [...s].forEach((c, i) => b.setUint8(base + at + i, c.charCodeAt(0)));
  const entry = (at, tag, type, count, value) => { u16(at, tag); u16(at + 2, type); u32(at + 4, count); u32(at + 8, value); };
  u16(0, 0x4d4d); u16(2, 42); u32(4, 8);
  u16(8, 2); entry(10, 0x8769, 4, 1, 40); entry(22, 0x8825, 4, 1, 80);
  u16(40, 2); entry(42, 0x9003, 2, 20, 150); entry(54, 0x9011, 2, 7, 180);
  u16(80, 4); entry(82, 1, 2, 2, 0x4e000000); entry(94, 2, 5, 3, 200); entry(106, 3, 2, 2, 0x57000000); entry(118, 4, 5, 3, 230);
  str(150, "2026:12:14 08:21:35"); str(180, "-08:00");
  [[47, 1], [30, 1], [0, 1]].forEach(([n, d], i) => { u32(200 + i * 8, n); u32(204 + i * 8, d); });
  [[122, 1], [15, 1], [0, 1]].forEach(([n, d], i) => { u32(230 + i * 8, n); u32(234 + i * 8, d); });
  assert.deepEqual(readExif(b.buffer), { ...shot, lat: 47.5, lng: -122.25 });
  assert.deepEqual(readExif(new ArrayBuffer(3)), {});
});
