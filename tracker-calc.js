// Price tracker: the settings and all price arithmetic, shared by the Worker (which fares to verify),
// the tracker screen (what to show) and the tests. Pure functions, no network.

// Starting values. The owner changes them on the tracker screen; the saved copy wins over these.
export const DEFAULT_CONFIG = {
  from: 'TLV',
  to: 'SEA',
  depart: '2027-06-01',
  back: '2027-06-30',
  flexDays: 3,
  adults: 2,
  maxStops: 1,
  intervalDays: 14,
  agencyMinSavingPct: 15,
  paused: false,
  // First checked bag, USD per passenger per direction, by airline name as Google shows it. 0 = included.
  // Filled in by the owner; an airline that isn't here shows "עלות מזוודה לא ידועה".
  bagFees: {},
};

const ISRAELI_AGENCIES = /issta|gulliver|eshet|daka\s?90|hulyo|ofakim|flying carpet|smart ?air|ophir tours|kishrey|arbitrip|talma|travelist|lametayel|אסתא|איסתא|גוליבר|אשת|דקה|חוליו|אופקים/i;
export const isIsraeliAgency = (name) => ISRAELI_AGENCIES.test(name || '');

export function shiftDay(day, delta) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function flexDates(day, flexDays) {
  return Array.from({ length: flexDays * 2 + 1 }, (_, i) => shiftDay(day, i - flexDays));
}

// Every search of one scan: each departure × return pair, then each direction on its own
export function scanTasks(config) {
  const out = flexDates(config.depart, config.flexDays);
  const home = flexDates(config.back, config.flexDays);
  return [
    ...out.flatMap((d) => home.filter((r) => r > d).map((r) => ({ kind: 'rt', d, r }))),
    ...out.map((d) => ({ kind: 'out', d })),
    ...home.map((r) => ({ kind: 'back', r })),
  ];
}

export const VERIFY_PER_KIND = 3;
// A round trip takes two searches to verify (its return flights, then its sellers), a one-way takes one
export const VERIFY_SEARCHES = VERIFY_PER_KIND * 4;
export const searchesPerScan = (config) => scanTasks(config).length + VERIFY_SEARCHES;

// Scans are compared only when they searched for the same thing
export const scanKey = (c) => [c.from, c.to, c.depart, c.back, c.flexDays, c.adults, c.maxStops].join('|');

// Tracking ends on the first day anyone could have left
export const endsOn = (config) => shiftDay(config.depart, -config.flexDays);

export const cellId = (task) => (task.kind === 'rt' ? `rt|${task.d}|${task.r}` : `${task.kind}|${task.kind === 'out' ? task.d : task.r}`);

// Cost of one checked bag for everyone on the ticket, or null when it isn't known.
// A quote carries `bag` once Google's own baggage policy was read, or bagIncluded from the results list.
export function bagCost(quote, config) {
  if (quote.bag != null) return quote.bag;
  if (quote.bagIncluded) return 0;
  const fees = quote.airlines.map((a) => config.bagFees?.[a]);
  if (!fees.length || fees.some((f) => !Number.isFinite(f))) return null;
  return Math.max(...fees) * config.adults * (quote.kind === 'rt' ? 2 : 1);
}

// base, bags and total are kept apart. With an unknown bag fee the total is the base fare, flagged.
export function priced(quote, config) {
  const bags = bagCost(quote, config);
  return { ...quote, bags, total: quote.base + (bags || 0), bagKnown: bags != null };
}

// Cheapest first; at the same price a total that includes the bag beats one that may grow
export const byTotal = (a, b) => a.total - b.total || Number(b.bagKnown) - Number(a.bagKnown);

// A fare only agents sell is left out (direct === false); one that wasn't checked stays, marked
export function cellQuotes(scan, id, config) {
  return (scan?.cells?.[id] || []).filter((q) => q.direct !== false).map((q) => priced(q, config)).sort(byTotal);
}

export const bestInCell = (scan, id, config) => cellQuotes(scan, id, config)[0] || null;

export function bestOfKind(scan, kind, config) {
  let best = null;
  for (const id of Object.keys(scan?.cells || {})) {
    if (!id.startsWith(kind + '|')) continue;
    const q = bestInCell(scan, id, config);
    if (q && (!best || byTotal(q, best) < 0)) best = q;
  }
  return best;
}

// The cheapest round trip next to the cheapest pair of one-way tickets
export function headline(scan, config) {
  const out = bestOfKind(scan, 'out', config);
  const back = bestOfKind(scan, 'back', config);
  return {
    roundTrip: bestOfKind(scan, 'rt', config),
    pair: out && back ? { out, back, total: out.total + back.total, bagKnown: out.bagKnown && back.bagKnown } : null,
  };
}

// Cheapest round trip for each airline (or airline combination), with the change since the previous scan
export function airlineTable(scan, previous, config) {
  const cheapest = (s) => {
    const best = new Map();
    for (const id of Object.keys(s?.cells || {})) {
      if (!id.startsWith('rt|')) continue;
      for (const q of cellQuotes(s, id, config)) {
        const name = q.airlines.join(' + ');
        if (!best.has(name) || byTotal(q, best.get(name)) < 0) best.set(name, q);
      }
    }
    return best;
  };
  const before = cheapest(previous);
  return [...cheapest(scan)].map(([name, q]) => ({
    name, quote: q, change: before.has(name) ? q.total - before.get(name).total : null,
  })).sort((a, b) => byTotal(a.quote, b.quote));
}

// An Israeli agency is worth showing only well under the airline's own price
export const agencyWorthShowing = (agencyPrice, directPrice, config) =>
  directPrice > 0 && agencyPrice <= directPrice * (1 - config.agencyMinSavingPct / 100);

// Agency deals found in a scan, judged by the current threshold
export const agencyDeals = (scan, config) => Object.values(scan?.cells || {}).flat()
  .filter((q) => q.agency && q.direct && agencyWorthShowing(q.agency.price, q.base, config))
  .sort((a, b) => a.agency.price - b.agency.price);
