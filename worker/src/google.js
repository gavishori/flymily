// Talking to SerpApi's Google engines: one query, the account's quota, and reading flights out of an answer.
// Used by the live search (index.js) and by the price tracker (tracker.js).

export function readFlights(raw) {
  return [...(raw.best_flights || []), ...(raw.other_flights || [])]
    .filter(f => Number.isFinite(f.price) && f.flights?.length)
    .map(readLeg)
    .sort((a, b) => a.price - b.price);
}

function readLeg(f) {
  const first = f.flights[0], last = f.flights[f.flights.length - 1];
  return {
    price: f.price,
    token: f.booking_token || null,
    departureToken: f.departure_token || null,
    airlines: [...new Set(f.flights.map(s => s.airline))],
    logo: f.airline_logo || first.airline_logo || null,
    flightNumbers: f.flights.map(s => s.flight_number).filter(Boolean),
    from: first.departure_airport?.id,
    to: last.arrival_airport?.id,
    departs: first.departure_airport?.time,
    arrives: last.arrival_airport?.time,
    minutes: f.total_duration,
    extensions: f.extensions || [],
    stops: (f.layovers || []).map(l => ({ airport: l.id, minutes: l.duration, overnight: !!l.overnight })),
  };
}

// What one checked bag costs per passenger on one leg. Fees come without a currency and are taken to be
// in the search's currency; a range such as "99-187" counts at its top, so the total never reads low.
export function readBag(bags) {
  const text = bags.join(" | ");
  if (/no checked bags/i.test(text)) return { bag: "none", fee: 0 };
  if (/1st checked bag[^|]*free/i.test(text)) return { bag: "included", fee: 0 };
  const fee = text.match(/1st checked bag:\s*[^\d|]*([\d,.]+)(?:\s*-\s*[^\d|]*([\d,.]+))?/i);
  if (fee) return { bag: "fee", fee: Number((fee[2] || fee[1]).replace(/,/g, "")) };
  return { bag: "unknown", fee: 0 };
}

// Free to ask, and never counted as a search
export async function account(env) {
  const r = await fetch(`https://serpapi.com/account.json?api_key=${env.SERPAPI_KEY}`);
  const a = await r.json();
  return {
    left: a.total_searches_left ?? null,
    renews: a.plan_renewal_date ?? null,
    perHour: a.account_rate_limit_per_hour ?? null,
    thisHour: a.this_hour_searches ?? 0,
  };
}

export async function searchesLeft(env) {
  try { return (await account(env)).left; } catch { return null; }
}

// SerpApi answers a repeated query from its own free one-hour cache, so there's no second cache here.
// Workers' free plan allows 50 subrequests per call, and a Cache API read or write counts as one.
export async function serp(params, env) {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  query.set("api_key", env.SERPAPI_KEY);
  const r = await fetch("https://serpapi.com/search.json?" + query);
  const data = await r.json();
  // SerpApi reports "no flights for this search" as an error; that's an empty result, not a failure
  if (data.error && !/no results|hasn't returned any results/i.test(data.error)) throw new Error(data.error);
  return data;
}
