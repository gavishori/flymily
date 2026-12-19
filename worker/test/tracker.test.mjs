// node --test worker/test/
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG, agencyDeals, airlineTable, bagCost, bestInCell, headline, priced, scanTasks, searchesPerScan } from "../../tracker-calc.js";
import { readQuotes, readSellers, readSettings, searchParams, trackerTick } from "../src/tracker.js";

const config = { ...DEFAULT_CONFIG, bagFees: { United: 75, LOT: 0 } };
const rt = { kind: "rt", d: "2027-06-01", r: "2027-06-30" };

// Shaped like the sample answer in SerpApi's Google Flights documentation
const segment = (airline, number, from, to, dep, arr) => ({ departure_airport: { id: from, time: dep }, arrival_airport: { id: to, time: arr }, airline, flight_number: number });
const flight = (price, airline, extensions = ["Checked baggage for a fee"]) => ({
  price, total_duration: 1100, extensions, departure_token: "dep" + price, booking_token: "book" + price,
  flights: [segment(airline, "XX 1", "TLV", "EWR", "2027-06-01 10:00", "2027-06-01 16:00"), segment(airline, "XX 2", "EWR", "SEA", "2027-06-01 18:00", "2027-06-01 21:00")],
  layovers: [{ id: "EWR", duration: 120 }],
});
const answer = { best_flights: [flight(2400, "United")], other_flights: [flight(2350, "LOT"), flight(2300, "Condor"), { flights: [], price: 1 }, { ...flight(1, "X"), price: undefined }] };

test("a scan is 49 pairs and 7 dates each way, plus 12 checks", () => {
  const tasks = scanTasks(config);
  assert.equal(tasks.length, 63);
  assert.equal(new Set(tasks.map((t) => JSON.stringify(t))).size, 63);
  assert.equal(searchesPerScan(config), 75);
});

test("search parameters follow the spec", () => {
  const p = searchParams(config, rt);
  assert.deepEqual([p.type, p.departure_id, p.arrival_id, p.outbound_date, p.return_date, p.adults, p.stops, p.currency], [1, "TLV", "SEA", rt.d, rt.r, 2, 2, "USD"]);
  const home = searchParams(config, { kind: "back", r: rt.r });
  assert.deepEqual([home.type, home.departure_id, home.arrival_id, home.outbound_date, home.return_date], [2, "SEA", "TLV", rt.r, undefined]);
});

test("reads fares and skips entries without a price or flights", () => {
  const quotes = readQuotes(answer, rt);
  assert.deepEqual(quotes.map((q) => q.base), [2300, 2350, 2400]);
  assert.deepEqual([quotes[2].airlines, quotes[2].flights, quotes[2].stops, quotes[2].via, quotes[2].direct], [["United"], ["XX 1", "XX 2"], 1, ["EWR"], null]);
  assert.deepEqual(readQuotes({}, rt), []);
});

test("total includes a bag per passenger per direction, and never guesses", () => {
  const [condor, lot, united] = readQuotes(answer, rt).map((q) => priced(q, config));
  assert.deepEqual([united.base, united.bags, united.total], [2400, 300, 2700]);
  assert.deepEqual([lot.bags, lot.total, lot.bagKnown], [0, 2350, true]);
  assert.deepEqual([condor.bags, condor.total, condor.bagKnown], [null, 2300, false]);
  assert.equal(bagCost({ kind: "out", airlines: ["United"] }, config), 150);
  assert.equal(bagCost({ kind: "rt", airlines: ["United", "Condor"] }, config), null);
  assert.equal(bagCost({ kind: "rt", airlines: ["United"], bag: 120 }, config), 120);
  assert.equal(bagCost({ kind: "rt", airlines: ["Condor"], bagIncluded: true }, config), 0);
  assert.equal(readQuotes({ best_flights: [flight(9, "X", ["1 checked bag included"])] }, rt)[0].bagIncluded, true);
  assert.equal(readQuotes({ best_flights: [flight(9, "X")] }, rt)[0].bagIncluded, false);
});

const option = (book_with, price, airline = false, baggage_prices = undefined) => ({ together: { book_with, price, airline, baggage_prices } });

test("sellers: the airline's own price, agents ignored, Israeli agency only 15% under", () => {
  const bags = ["1 free carry-on", "1st checked bag: $75"];
  const found = readSellers({ booking_options: [option("Mytrip", 1000), option("United", 2000, true, bags), option("Issta", 1700)] }, config, 2);
  assert.deepEqual([found.direct, found.seller, found.base, found.bag, found.agency], [true, "United", 2000, 300, { name: "Issta", price: 1700 }]);
  assert.equal(readSellers({ booking_options: [option("United", 2000, true), option("Issta", 1701)] }, config, 2).agency, null);
  assert.deepEqual(readSellers({ booking_options: [option("Issta", 1700), option("Mytrip", 1000)] }, config, 2), { direct: false });
  assert.equal(readSellers({}, config, 2), null);
});

const q = (kind, base, airline, extra = {}) => ({ kind, base, airlines: [airline], bag: 0, direct: null, d: "2027-06-01", r: "2027-06-30", ...extra });

test("headline, board and airline table", () => {
  const scan = { cells: { "rt|a|b": [q("rt", 900, "Agent", { direct: false }), q("rt", 2000, "United")], "rt|a|c": [q("rt", 1900, "LOT")], "out|a": [q("out", 800, "LOT")], "back|b": [q("back", 1000, "United")] } };
  const before = { cells: { "rt|a|b": [q("rt", 2100, "United")] } };
  const top = headline(scan, config);
  assert.deepEqual([top.roundTrip.base, top.pair.total], [1900, 1800]);
  assert.equal(bestInCell(scan, "rt|a|b", config).base, 2000);
  assert.deepEqual(airlineTable(scan, before, config).map((r) => [r.name, r.change]), [["LOT", null], ["United", -100]]);
  assert.deepEqual(headline({ cells: {} }, config), { roundTrip: null, pair: null });
  assert.equal(agencyDeals({ cells: { x: [q("rt", 2000, "U", { direct: true, agency: { name: "Issta", price: 1600 } })] } }, config).length, 1);
});

test("settings are checked", () => {
  assert.equal(readSettings({ depart: "2027-07-01", back: "2027-07-20", bagFees: { A: "50" } }, config).bagFees.A, 50);
  assert.deepEqual(readSettings({ bagFees: { A: "", B: -1 } }, config).bagFees, {});
  assert.equal(readSettings({ to: "LHR,LGW" }, config).to, "LHR,LGW");
  for (const bad of [{ to: "xx" }, { to: "TLV" }, { to: "LHR,TLV" }, { depart: "soon" }, { back: "2027-06-05" }, { flexDays: 9 }, { adults: 0 }]) assert.throws(() => readSettings(bad, config));
});

// ---------- A whole scan against a pretend SerpApi and KV ----------

function world({ left = 250, perHour = 250, failEvery = 0, owner = "owner-uid" } = {}) {
  const kv = new Map(owner ? [["tracker:owner", owner]] : []);
  const state = { left, searches: 0, perHour, thisHour: 0 };
  const env = {
    SERPAPI_KEY: "test",
    FEEDS: {
      get: async (k, type) => (kv.has(k) ? (type === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
      put: async (k, v) => void kv.set(k, v),
      delete: async (k) => void kv.delete(k),
    },
  };
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname.startsWith("/account")) return Response.json({ total_searches_left: state.left, account_rate_limit_per_hour: state.perHour, this_hour_searches: state.thisHour, plan_renewal_date: "2027-01-19" });
    state.searches++; state.left--; state.thisHour++;
    if (failEvery && state.searches % failEvery === 0) return Response.json({ error: "boom" });
    if (u.searchParams.get("booking_token")) return Response.json({ booking_options: [option("United", 2500, true, ["1st checked bag: $75"])] });
    return Response.json(answer);
  };
  return { env, kv, state, get: (k) => JSON.parse(kv.get("tracker:" + k) ?? "null") };
}

const start = Date.parse("2026-12-20T08:00:00Z");
async function runUntilDone(w, from = start) {
  let t = from;
  for (let runs = 0; runs < 100; runs++, t += 120_000) {
    await trackerTick(w.env, t);
    if (!w.kv.has("tracker:job")) return;
  }
}

test("a full scan spends 75 searches, verifies, and waits 14 days", async () => {
  const w = world();
  await runUntilDone(w);
  const index = w.get("index");
  assert.deepEqual([w.state.searches, index.scans[0].status, index.scans[0].used, index.quota.left], [75, "done", 75, 175]);
  assert.equal(index.nextAt, "2027-01-03T08:00:00.000Z");
  const scan = w.get(`scan:${index.scans[0].id}`);
  assert.equal(Object.keys(scan.cells).length, 63);
  assert.equal(Object.values(scan.cells).flat().filter((x) => x.direct).length, 9);
  assert.ok(!JSON.stringify(scan).includes("dep2300"), "tokens aren't kept");
  assert.equal([...w.kv.keys()].filter((k) => k.startsWith("tracker:raw:")).length, 16);
  await trackerTick(w.env, start + 13 * 864e5);
  assert.equal(w.state.searches, 75);
});

test("without enough searches the scan is skipped, logged once, and retried after renewal", async () => {
  const w = world({ left: 74 });
  await trackerTick(w.env, start);
  await trackerTick(w.env, start + 120_000);
  assert.deepEqual([w.state.searches, w.get("index").scans.length, w.get("index").scans[0].status], [0, 1, "skipped"]);
  assert.equal(w.get("index").nextAt, "2027-01-20T00:00:00.000Z");
});

test("one failed search doesn't stop the scan; a broken service marks it failed", async () => {
  const some = world({ failEvery: 10 });
  await runUntilDone(some);
  assert.deepEqual([some.get("index").scans[0].status, some.get("index").scans[0].errors > 0], ["done", true]);
  const all = world({ failEvery: 1 });
  await runUntilDone(all);
  assert.equal(all.get("index").scans[0].status, "failed");
});

test("the hourly limit pauses the scan instead of failing it", async () => {
  const w = world({ perHour: 50 });
  for (let i = 0; i < 30; i++) await trackerTick(w.env, start + i * 120_000);
  assert.ok(w.state.searches <= 50 && w.kv.has("tracker:job"));
  w.state.perHour = 250;
  await runUntilDone(w, start + 3600_000);
  assert.equal(w.get("index").scans[0].status, "done");
});

test("nothing runs when paused, without an owner, or once the first departure date arrives", async () => {
  const w = world();
  await trackerTick(w.env, Date.parse("2027-05-29T00:00:00Z"));
  w.kv.set("tracker:config", JSON.stringify({ paused: true }));
  await trackerTick(w.env, start);
  assert.equal(w.state.searches, 0);
  const nobody = world({ owner: null });
  await trackerTick(nobody.env, start);
  assert.equal(nobody.state.searches, 0);
});

test("a bag counts as included only when the fare says so", () => {
  const included = (text) => readQuotes({ best_flights: [flight(2000, "LOT", [text])] }, rt)[0].bagIncluded;
  assert.deepEqual(["Checked baggage included", "1 free checked bag", "Checked baggage not included", "No free checked bag", "Checked baggage for a fee"].map(included), [true, true, false, false, false]);
});
