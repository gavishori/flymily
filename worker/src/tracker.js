// Price tracker: scans one route on a schedule, keeps every fare it saw, and serves them to the owner.
//
// GET  /tracker            → { config, perScan, endsOn, index, running }
// GET  /tracker/scan/:id   → one scan: { id, key, status, cells, ... }
// POST /tracker/settings   saves the settings   → { config, perScan, endsOn }
// POST /tracker/scan       asks for a scan now  → { nextAt }
// All four need a FLYMILY sign-in whose user id is the one stored under tracker:owner.
//
// A full scan is about 75 searches, too many for one Worker run (50 subrequests), so each scheduled run does
// a few and saves where it stopped. In KV:
//   tracker:config        the owner's settings, over DEFAULT_CONFIG
//   tracker:index         { scans: [newest first], nextAt, quota }
//   tracker:job           the scan in progress, if any
//   tracker:scan:<id>     a finished scan: the cheapest fare per airline combination for each pair of dates
//   tracker:raw:<id>:<n>  every fare returned, for comparing airlines later

import {
  DEFAULT_CONFIG, VERIFY_PER_KIND, agencyWorthShowing, byTotal, cellId, endsOn, isIsraeliAgency, priced, scanKey, scanTasks, searchesPerScan, shiftDay,
} from "../../tracker-calc.js";
import { HttpError, readJson, verifyFirebaseToken } from "./feeds.js";
import { account, readBag, readFlights, serp } from "./google.js";

const SEARCHES_PER_RUN = 4;
const QUOTES_PER_CELL = 12;
const STALE_JOB_MS = 24 * 3600_000;
const DAY_MS = 864e5;

// ---------- Scanning ----------

const load = async (env, name, fallback = null) => (await env.FEEDS.get(`tracker:${name}`, "json")) ?? fallback;
const save = (env, name, value) => env.FEEDS.put(`tracker:${name}`, JSON.stringify(value));
const loadConfig = async (env) => ({ ...DEFAULT_CONFIG, ...(await load(env, "config", {})) });
const loadIndex = (env) => load(env, "index", { scans: [], nextAt: null, quota: null });

export async function trackerTick(env, now = Date.now()) {
  // Off until an owner is set, so a fresh deployment never spends searches
  if (!(await env.FEEDS.get("tracker:owner"))) return;
  const job = await load(env, "job");
  if (job) return runJob(env, job, now);
  const index = await loadIndex(env);
  if (index.nextAt && now < Date.parse(index.nextAt)) return;
  const config = await loadConfig(env);
  if (config.paused || new Date(now).toISOString().slice(0, 10) >= endsOn(config)) return;
  await startJob(env, config, index, now);
}

async function startJob(env, config, index, now) {
  const quota = await account(env);
  index.quota = { left: quota.left, renews: quota.renews, at: new Date(now).toISOString() };
  const needed = searchesPerScan(config);
  if (quota.left == null || quota.left < needed) {
    // Wait for the new month's searches. Logged once per wait, not on every look.
    const renews = quota.renews ? Date.parse(quota.renews) + DAY_MS : 0;
    index.nextAt = new Date(renews > now ? Math.min(renews, now + 31 * DAY_MS) : now + DAY_MS).toISOString();
    if (index.scans[0]?.status !== "skipped") {
      index.scans.unshift({ id: String(now), status: "skipped", startedAt: new Date(now).toISOString(), used: 0, left: quota.left, needed });
    }
    return save(env, "index", index);
  }
  index.nextAt = new Date(now + config.intervalDays * DAY_MS).toISOString();
  await save(env, "index", index);
  await runJob(env, {
    id: String(now), key: scanKey(config), config, startedAt: new Date(now).toISOString(),
    tasks: scanTasks(config), next: 0, parts: 0, used: 0, errors: [], cells: {}, leaders: { rt: [], out: [], back: [] }, verify: null,
  }, now, quota);
}

async function runJob(env, job, now, quota = null) {
  if (now - Date.parse(job.startedAt) > STALE_JOB_MS) return finish(env, job, now, "failed", "stuck");
  quota ||= await account(env);
  if (quota.left != null && quota.left < 2) return finish(env, job, now, "failed", "quota");
  // The account has an hourly limit, and the owner may be searching at the same time
  const room = quota.perHour == null ? SEARCHES_PER_RUN : quota.perHour - quota.thisHour;
  if (room < SEARCHES_PER_RUN) return;

  if (job.next < job.tasks.length) {
    const batch = job.tasks.slice(job.next, job.next + SEARCHES_PER_RUN);
    const found = await Promise.all(batch.map((task) => searchTask(env, job, task)));
    job.next += batch.length;
    await save(env, `raw:${job.id}:${job.parts++}`, found.flat().map(({ token, departureToken, ...q }) => q));
  } else {
    job.verify ||= ["rt", "out", "back"].flatMap((kind) => job.leaders[kind]);
    await Promise.all(job.verify.splice(0, SEARCHES_PER_RUN / 2).map((quote) => verifyQuote(env, job, quote)));
  }
  const done = job.next >= job.tasks.length && job.verify && !job.verify.length;
  if (!done) return save(env, "job", job);
  // One failed search is noted and passed over; a scan that mostly failed is marked as failed
  return finish(env, job, now, job.errors.length > job.tasks.length / 2 ? "failed" : "done");
}

async function finish(env, job, now, status, reason = null) {
  const summary = {
    id: job.id, key: job.key, status, reason, startedAt: job.startedAt, finishedAt: new Date(now).toISOString(),
    used: job.used, errors: job.errors.length,
  };
  await save(env, `scan:${job.id}`, { ...summary, errorList: job.errors, cells: job.cells });
  const index = await loadIndex(env);
  index.scans.unshift(summary);
  const quota = await account(env).catch(() => null);
  if (quota) index.quota = { left: quota.left, renews: quota.renews, at: new Date(now).toISOString() };
  await save(env, "index", index);
  await env.FEEDS.delete("tracker:job");
}

// ---------- One search ----------

export function searchParams(config, task) {
  const homeward = task.kind === "back";
  return {
    engine: "google_flights", gl: "il", hl: "en", currency: "USD", sort_by: 2, show_hidden: "true", travel_class: 1,
    adults: config.adults, stops: config.maxStops + 1,
    type: task.kind === "rt" ? 1 : 2,
    departure_id: homeward ? config.to : config.from, arrival_id: homeward ? config.from : config.to,
    outbound_date: homeward ? task.r : task.d, ...(task.kind === "rt" && { return_date: task.r }),
  };
}

const BAG_INCLUDED = /checked bag\w*[^|]*(included|free)|(free|included) checked bag/i;

export function readQuotes(raw, task) {
  return readFlights(raw).map((f) => ({
    ...task, base: f.price, airlines: f.airlines, flights: f.flightNumbers,
    stops: f.stops.length, via: f.stops.map((s) => s.airport), minutes: f.minutes, departs: f.departs, arrives: f.arrives,
    bag: null, bagIncluded: f.extensions.some((e) => BAG_INCLUDED.test(e) && !/\bnot\b|\bno\b/i.test(e)),
    seller: null, direct: null, token: f.token, departureToken: f.departureToken,
  }));
}

// The cheapest fare of each airline combination, enough for the board, the chart and the airline table
export function summarize(quotes, config) {
  const best = new Map();
  for (const q of quotes.map((quote) => priced(quote, config)).sort(byTotal)) {
    const name = q.airlines.join("+");
    if (!best.has(name)) best.set(name, q);
  }
  return [...best.values()].slice(0, QUOTES_PER_CELL);
}

// Tokens expire, and totals are worked out on screen from the current bag fees, so neither is kept
const stripped = ({ token, departureToken, total, bags, bagKnown, ...q }) => q;

async function counted(env, job, params) {
  job.used++;
  return serp(params, env);
}

async function searchTask(env, job, task) {
  try {
    const quotes = readQuotes(await counted(env, job, searchParams(job.config, task)), task);
    const best = summarize(quotes, job.config);
    job.cells[cellId(task)] = best.map(stripped);
    job.leaders[task.kind] = [...job.leaders[task.kind], ...best].sort(byTotal).slice(0, VERIFY_PER_KIND);
    return quotes;
  } catch (e) {
    job.errors.push({ ...task, message: String(e.message || e).slice(0, 160) });
    return [];
  }
}

// ---------- Who sells it ----------

// What the booking page says about a fare: the airline's own price and bag, and a much cheaper Israeli agency
export function readSellers(raw, config, legs) {
  const offers = (raw.booking_options || []).filter((o) => !o.separate_tickets && Number.isFinite(o.together?.price)).map((o) => o.together);
  if (!offers.length) return null;
  const cheapest = (list) => [...list].sort((a, b) => a.price - b.price)[0];
  const direct = cheapest(offers.filter((o) => o.airline));
  if (!direct) return { direct: false };
  const { bag, fee } = readBag(direct.baggage_prices || raw.baggage_prices?.together || []);
  const agency = cheapest(offers.filter((o) => !o.airline && isIsraeliAgency(o.book_with)));
  return {
    direct: true, seller: direct.book_with, base: direct.price,
    bag: bag === "included" ? 0 : bag === "fee" ? fee * config.adults * legs : null,
    agency: agency && agencyWorthShowing(agency.price, direct.price, config) ? { name: agency.book_with, price: agency.price } : null,
  };
}

async function verifyQuote(env, job, quote) {
  const params = searchParams(job.config, quote);
  try {
    let token = quote.token;
    let homeward = null;
    if (quote.kind === "rt") {
      homeward = readFlights(await counted(env, job, { ...params, departure_token: quote.departureToken }))[0];
      token = homeward?.token;
    }
    if (!token) return;
    const sellers = readSellers(await counted(env, job, { ...params, booking_token: token }), job.config, quote.kind === "rt" ? 2 : 1);
    const saved = job.cells[cellId(quote)]?.find((q) => q.airlines.join() === quote.airlines.join());
    if (!sellers || !saved) return;
    Object.assign(saved, sellers, { listed: quote.base });
    if (homeward) {
      saved.homeward = {
        airlines: homeward.airlines, flights: homeward.flightNumbers, stops: homeward.stops.length, via: homeward.stops.map((s) => s.airport),
        minutes: homeward.minutes, departs: homeward.departs, arrives: homeward.arrives,
      };
    }
  } catch (e) {
    job.errors.push({ kind: "verify", d: quote.d, r: quote.r, message: String(e.message || e).slice(0, 160) });
  }
}

// ---------- The owner's screen ----------

export async function trackerRoute(request, url, env) {
  const path = url.pathname;
  if (path !== "/tracker" && !path.startsWith("/tracker/")) return null;
  const user = await verifyFirebaseToken((request.headers.get("Authorization") || "").replace(/^Bearer /, ""));
  if (user.sub !== await env.FEEDS.get("tracker:owner")) throw new HttpError(403, "not-owner");

  const scan = path.match(/^\/tracker\/scan\/(\d{1,16})$/);
  if (request.method === "GET" && path === "/tracker") return overview(env);
  if (request.method === "GET" && scan) {
    const found = await load(env, `scan:${scan[1]}`);
    if (!found) throw new HttpError(404, "no-scan");
    return [found, 200];
  }
  if (request.method === "POST" && path === "/tracker/settings") {
    const config = readSettings(await readJson(request), await loadConfig(env));
    await save(env, "config", config);
    return [{ config, perScan: searchesPerScan(config), endsOn: endsOn(config) }, 200];
  }
  if (request.method === "POST" && path === "/tracker/scan") {
    if (await load(env, "job")) throw new HttpError(409, "running");
    const index = await loadIndex(env);
    const { left } = await account(env);
    if (left == null || left < searchesPerScan(await loadConfig(env))) throw new HttpError(409, "quota");
    index.nextAt = new Date().toISOString();
    await save(env, "index", index);
    return [{ nextAt: index.nextAt }, 200];
  }
  throw new HttpError(404, "not-found");
}

async function overview(env) {
  const [config, index, job, quota] = await Promise.all([loadConfig(env), loadIndex(env), load(env, "job"), account(env).catch(() => null)]);
  return [{
    config, perScan: searchesPerScan(config), endsOn: endsOn(config),
    index: { ...index, quota: quota ? { left: quota.left, renews: quota.renews } : index.quota },
    running: job && { startedAt: job.startedAt, done: job.next, total: job.tasks.length },
  }, 200];
}

export function readSettings(body, current) {
  const day = (v, name) => {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) throw new HttpError(400, name);
    return v;
  };
  const int = (v, min, max, name) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, name);
    return n;
  };
  const next = { ...current, ...body };
  // A city with several airports comes as "LHR,LGW,STN"
  if (!/^[A-Z]{3}(,[A-Z]{3}){0,6}$/.test(next.to) || next.to.split(",").includes(current.from)) throw new HttpError(400, "to");
  const bagFees = {};
  for (const [name, fee] of Object.entries(next.bagFees || {}).slice(0, 60)) {
    const n = Number(fee);
    if (fee !== "" && fee !== null && Number.isFinite(n) && n >= 0 && n <= 1000) bagFees[String(name).slice(0, 60)] = n;
  }
  const config = {
    from: current.from, to: next.to, depart: day(next.depart, "depart"), back: day(next.back, "back"),
    flexDays: int(next.flexDays, 0, 3, "flexDays"), adults: int(next.adults, 1, 9, "adults"), maxStops: int(next.maxStops, 0, 2, "maxStops"),
    intervalDays: int(next.intervalDays, 7, 60, "intervalDays"), agencyMinSavingPct: int(next.agencyMinSavingPct, 1, 90, "agencyMinSavingPct"),
    paused: next.paused === true, bagFees,
  };
  if (shiftDay(config.back, -config.flexDays) <= shiftDay(config.depart, config.flexDays)) throw new HttpError(400, "back");
  return config;
}
