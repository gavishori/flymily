// node --test worker/test/chase.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { feedsRoute } from "../src/feeds.js";

// ---------- The Gmail script ----------
const ET = (s) => { const [, mon, d, y, h, m, ap] = /(\w+) (\d+) (\d+) (\d+):(\d+) (\w+)/.exec(s); return new Date(Date.UTC(y, "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(mon) / 3, d, (h % 12) + (ap === "PM" ? 12 : 0) + 5, m)); };
const script = vm.createContext({ Utilities: { parseDate: ET }, console });
vm.runInContext(readFileSync(new URL("../../tools/chase-to-flymily.gs", import.meta.url), "utf8"), script);
const parse = (...a) => { const r = script.parseAlert(...a); return r && { ...r }; };
const row = (a, b) => `<tr><td>${a}</td><td>${b}</td></tr>`;

test("a purchase is read from the body, with the time it was made", () => {
  const body = script.plainText(`<style>x{}</style><p>You made a $76.95 transaction</p><table>${row("Account", "Chase Sapphire Preferred Visa (...0000)")}${row("Date", "Dec 24, 2026 at 12:19 AM ET")}${row("Merchant", "BEN &amp; JERRY&#39;S")}${row("Amount", "$1,076.95")}</table><p>You are receiving this alert because your transaction was more than the $1.00 level you set.</p>`);
  const late = Date.parse("2026-12-24T07:00:00Z");
  assert.deepEqual(parse("You made a $1,076.95 transaction with BEN & JERRY'S", body, late), { at: "2026-12-24T05:19:00.000Z", amount: 1076.95, merchant: "BEN & JERRY'S", gas: false });
});

test("a gas station alert has a merchant and a time, and no amount", () => {
  const body = script.plainText(`<table>${row("Posted on", "Dec 25, 2026 at 10:02 PM ET")}${row("Merchant", "ARCO#83231EMANUEL II")}</table><p>You enrolled to receive this alert when a gas station charge is authorized</p>`);
  assert.deepEqual(parse("You used your card at a gas station", body, Date.parse("2026-12-26T03:02:26Z")), { at: "2026-12-26T03:02:00.000Z", amount: 0, merchant: "ARCO#83231EMANUEL II", gas: true });
});

test("the subject is enough when the body can't be read, and other messages are left alone", () => {
  assert.deepEqual(parse("You made a $5.17 transaction with SAFEWAY #1444", "", 0), { at: "1970-01-01T00:00:00.000Z", amount: 5.17, merchant: "SAFEWAY #1444", gas: false });
  for (const s of ["Your credit card payment is scheduled", "You have a $27.61 credit pending on your credit card", "Your credit card statement is available"]) assert.equal(parse(s, "Amount $31.95", 0), null);
});

// ---------- One script for all trips ----------
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const KEY = "a".repeat(64);
function setup(trips, since = "2020-01-01T00:00:00.000Z") {
  const kv = new Map([[`inboxkey:${KEY}`, "u"], ["inbox:u", JSON.stringify({ key: KEY, since, trips })]]);
  const items = new Map();
  const env = { FEEDS: {
    get: async (k, type) => { const v = kv.get(k) ?? null; return v && type === "json" ? JSON.parse(v) : v; },
    put: async (k, v, o) => { if (o?.metadata) { assert.ok(JSON.stringify(o.metadata).length < 1000); items.set(k, o.metadata); } else kv.set(k, v); },
    list: async ({ prefix }) => ({ keys: [...items].filter(([k]) => k.startsWith(prefix)).map(([name, metadata]) => ({ name, metadata })), list_complete: true }),
  } };
  const call = async (path, body, key = KEY) => (await feedsRoute(new Request(`https://x${path}`, { method: body ? "POST" : "GET", headers: { "X-Inbox-Key": key }, ...(body && { body: JSON.stringify(body) }) }), new URL(`https://x${path}`), env))[0];
  return { call, items };
}
const buy = (id, at, more) => ({ id, at, amount: 5, merchant: "SHOP", ...more });

test("the mailbox is read only during a trip, and not before the script was made", async () => {
  assert.deepEqual(await setup([{ id: "old", start: day(-20), end: day(-5) }, { id: "next", start: day(5), end: day(9) }]).call("/chase/windows"), { windows: [] });
  const since = new Date(Date.now() - 36e5).toISOString();
  assert.deepEqual(await setup([{ id: "now", start: day(-2), end: day(2) }], since).call("/chase/windows"), { windows: [{ from: since, until: `${day(4)}T00:00:00.000Z` }] });
  await assert.rejects(setup([]).call("/chase/windows", null, "b".repeat(64)), { message: "key" });
});

test("each purchase goes to the trip of its day; of two, to the one that began last", async () => {
  const { call, items } = setup([{ id: "long", start: day(-30), end: day(5) }, { id: "short", start: day(-3), end: day(3) }]);
  const at = (n) => new Date(Date.now() + n * 864e5).toISOString();
  assert.deepEqual(await call("/chase", { items: [buy("1", at(-10)), buy("2", at(-1)), buy("3", at(-60)), buy("4", at(-1), { amount: 0 })] }), { added: 2 });
  assert.deepEqual([...items.keys()], ["item:long:chase_1", "item:short:chase_2"]);
});

test("two alerts of one fill count once, and sending again adds nothing", async () => {
  const { call, items } = setup([{ id: "t", start: day(-3), end: day(3) }]);
  const t0 = Date.now() - 864e5, gas = (id, min) => buy(id, new Date(t0 + min * 6e4).toISOString(), { amount: 0, gas: true, merchant: "ARCO" });
  await call("/chase", { items: [gas("1", 0), gas("2", 1), gas("3", 300)] });
  await call("/chase", { items: [gas("1", 0), gas("2", 1)] });
  assert.deepEqual([...items.values()].map((i) => [i.id, i.amount, i.category]), [["chase_1", 0, "רכב"], ["chase_3", 0, "רכב"]]);
});
