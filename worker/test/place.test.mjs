// node --test worker/test/place.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { addressText, anchorsAt, chooseBranch, describePlace, namedByPlace, placeHtml, placePlain, readMerchant, readPlace, sameName, withoutPlace, writtenPlace } from "../../place-text.js";

const first = (title) => { const m = readMerchant(title); return m && [m.names[0], m.number]; };

test("a merchant's name and branch number are read from the charge", () => {
  assert.deepEqual(first("SAFEWAY #1444"), ["Safeway", "1444"]);
  assert.deepEqual(first("TARGET T-0339"), ["Target", "339"]);
  assert.deepEqual(first("THE HOME DEPOT 4726"), ["The Home Depot", "4726"]);
  assert.deepEqual(first("WHOLEFDS KRK#10655"), ["Whole Foods Market", "10655"]);
  assert.deepEqual(first("TRADER JOE S #162"), ["Trader Joe's", "162"]);
  assert.deepEqual(first("OLD NAVY US 6047"), ["Old Navy", "6047"]);
  assert.deepEqual(first("SQ *OOINK"), ["OOINK", ""]);
  assert.deepEqual(first("TST* 59ER DINER"), ["59ER DINER", ""]);
  assert.deepEqual(first("NAUTICA 2342"), ["NAUTICA", "2342"]);
  assert.deepEqual(first("SULTAN BAKERY INC"), ["SULTAN BAKERY", ""]);
});

test("a number cut at 20 characters isn't trusted", () => {
  assert.deepEqual(first("STARBUCKS STORE 0332"), ["Starbucks", ""]);
  assert.equal(readMerchant("FSP*ICICLE BREWING C").cut, true);
});

test("online, prepaid and parking charges have no place", () => {
  for (const t of ["AMAZON MKTPLACE PMTS", "TELLO US", "CITY OF LEAVENWORTH", "PAYBYPHONE", "UNITED AIRLINES", "NETFLIX.COM", "", "12"]) assert.equal(readMerchant(t), null, t);
});

test("a place is taken only when it carries the merchant's name", () => {
  assert.ok(sameName("Trader Joe's", { name: "Trader Joe’s" }));
  assert.ok(sameName("LACONIA MARKET & CAF", { name: "Laconia Market and Cafe" }, true));
  assert.ok(!sameName("LACONIA MARKET & CAF", { name: "Laconia Market and Cafe" }));
  assert.ok(sameName("OOINK", { name: "Ooink Ramen" }));
  assert.ok(!sameName("SULTAN", { name: "Sultan Library" }));
  assert.ok(!sameName("Target", { name: "Target Optical" }));
});

const home = { lat: 47.5678, lng: -122.1303 };
const bellevue = { lat: 47.5765, lng: -122.1381, name: "Safeway", ref: "1444", address: "a" };
const other = { lat: 47.62, lng: -122.14, name: "Safeway", ref: "", address: "b" };

test("a matching branch number wins over distance, and another number rules a branch out", () => {
  const anchors = [{ ...other, hours: 0 }];
  assert.deepEqual([chooseBranch([other, bellevue], { number: "1444", anchors })].map((p) => [p.address, p.sure]), [["a", true]]);
  assert.equal(chooseBranch([bellevue], { number: "877", anchors }), null);
  const byPage = { ...other, website: "https://locations.traderjoes.com/wa/bellevue/162/" };
  assert.equal(chooseBranch([bellevue, byPage], { number: "162", anchors }).sure, true);
  assert.equal(chooseBranch([byPage], { number: "131", anchors }), null);
});

test("without a number, only a branch right where they were is sure", () => {
  const pick = (places, anchor, hours, full = true) => { const p = chooseBranch(places, { anchors: [{ ...anchor, hours }], full }); return [p.address, p.sure]; };
  assert.deepEqual(pick([bellevue, other], bellevue, 1), ["a", true]);
  assert.deepEqual(pick([bellevue, other], home, 1), ["a", false]);
  assert.equal(chooseBranch([bellevue, { ...other, lat: 47.56 }], { anchors: [{ lat: 47.9, lng: -122.2, hours: 1 }] }), null);
  assert.equal(chooseBranch([bellevue], { anchors: [{ ...other, hours: 1 }], chain: true }), null);
  assert.deepEqual(pick([bellevue], home, 3), ["a", true]);
  assert.deepEqual(pick([bellevue], home, 20), ["a", false]);
  assert.deepEqual(pick([bellevue], home, 3, false), ["a", false]);
  assert.equal(chooseBranch([bellevue], { anchors: [] }), null);
});

test("anchors are the places nearest in time, without guesses and without the charge itself", () => {
  const at = "2026-12-13T16:00:00Z";
  const trip = {
    expenses: {
      me: { lat: 1, lng: 1, dateIso: at },
      guess: { lat: 2, lng: 2, dateIso: at, placeGuess: true },
      far: { lat: 32.2, lng: 34.8, dateIso: "2026-12-10T16:00:00Z" },
      late: { ...home, dateIso: "2026-12-13T21:00:00Z" },
      none: { lat: null, lng: null, dateIso: at },
    },
    journal: { j: { lat: 3, lng: 3, dateIso: "2026-12-13T15:00:00Z" } },
  };
  assert.deepEqual(anchorsAt(at, trip, "me").map((a) => [a.lat, a.hours]), [[3, 1], [home.lat, 5]]);
});

const hit = {
  lat: "47.5765", lon: "-122.1381", category: "shop", type: "supermarket", name: "Safeway",
  address: { house_number: "15100", road: "Southeast 38th Street", city: "Bellevue", state: "Washington", "ISO3166-2-lvl4": "US-WA", postcode: "98006", country: "United States", country_code: "us" },
  extratags: { brand: "Safeway", "brand:wikidata": "Q1508234", ref: "1444", phone: "+1 425 000 0000", website: "https://x.com/s?a=1" },
};

test("a map result becomes an address and the shop's details", () => {
  const p = readPlace(hit);
  assert.equal(p.address, "15100 Southeast 38th Street, Bellevue, WA 98006");
  assert.equal(placePlain({ ...p, about: "רשת", sure: true }), "כתובת: 15100 Southeast 38th Street, Bellevue, WA 98006\nסוג העסק: סופרמרקט\nעל העסק: רשת\nטלפון: +1 425 000 0000\nאתר: https://x.com/s");
  assert.match(placePlain({ ...p, sure: false }), /^כתובת משוערת, כדאי לבדוק: /);
  assert.doesNotMatch(placePlain({ ...p, sure: false }), /טלפון/);
  assert.equal(readPlace({ ...hit, category: "place" }), null);
  assert.equal(addressText({ road: "Dizengoff", house_number: "5", city: "Tel Aviv", country: "Israel", country_code: "il", postcode: "1" }), "5 Dizengoff, Tel Aviv, Israel");
});

test("the text is escaped, matches its plain copy, and leaves the shared page's note alone", () => {
  const p = { ...readPlace(hit), about: "<b>x</b>", sure: true };
  assert.match(placeHtml(p), /&lt;b&gt;x/);
  const plain = `מצ׳ייס, אוטומטית\n${placePlain(p)}\nחלב וביצים`;
  assert.equal(withoutPlace(plain), "מצ׳ייס, אוטומטית\nחלב וביצים");
  assert.equal(placePlain({ ...writtenPlace(plain), sure: true }), placePlain(p));
  assert.equal(writtenPlace(placePlain({ ...p, sure: false })), null);
});

test("words after the shop's name that say where it is", () => {
  assert.ok(namedByPlace("SEPHORA TOTEM LAKE", { name: "Sephora" }));
  assert.ok(!namedByPlace("SEPHORA", { name: "Sephora" }));
  assert.ok(!namedByPlace("LAKE SEPHORA", { name: "Sephora" }));
});

test("a corrected place replaces the guess where it stood and keeps the owner's text", () => {
  const guess = { ...readPlace(hit), address: "1 Wrong St", sure: false };
  const e = describePlace({ desc: "מצ׳ייס, אוטומטית", descHtml: "" }, guess);
  const edited = { desc: `${e.desc}\nחלב`, descHtml: `${e.descHtml}<div>חלב</div>` };
  const fixed = describePlace(edited, { ...readPlace(hit), sure: true });
  assert.doesNotMatch(fixed.desc + fixed.descHtml, /Wrong|משוערת/);
  assert.match(fixed.desc, /^מצ׳ייס, אוטומטית\nכתובת: 15100[\s\S]*\nחלב$/);
  assert.match(fixed.descHtml, /<\/div><\/div><div>חלב<\/div>$/);
});
