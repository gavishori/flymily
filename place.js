// Finds where a card charge was made: the shop on OpenStreetMap near the places the travellers were at that
// time. Fills the expense's place on the map and writes the address and the shop's details in its description.
// Used by chase.js for imported charges and by receipt.js for an address printed on a receipt.

import { PLACE_HEADING, addressText, anchorsAt, chooseBranch, describePlace, distanceKm, namedByPlace, readMerchant, readPlace, sameName, writtenPlace } from './place-text.js?v=trip-20261222-1';

const SEARCH = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&extratags=1&namedetails=0&accept-language=en';
const REVERSE = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&accept-language=en';
const GAP_MS = 1100; // OpenStreetMap asks for at most one request a second
const NEAR_KM = 9;
const AREA_KM = 45;
const JUST_NOW_MS = 20 * 60_000;

let queue = Promise.resolve();
// One request at a time, a second apart. Throws when the service can't be reached.
function askMap(url) {
  const turn = queue.then(async () => {
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000), credentials: 'omit' });
    if (!r.ok) throw new Error(`map ${r.status}`);
    return r.json();
  });
  queue = turn.catch(() => {}).then(() => new Promise((resolve) => setTimeout(resolve, GAP_MS)));
  return turn;
}

function box({ lat, lng }, km) {
  const dLat = km / 111, dLng = km / (111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  return `${lng - dLng},${lat - dLat},${lng + dLng},${lat + dLat}`;
}

const search = (q, center, km, limit = 40) =>
  askMap(`${SEARCH}&limit=${limit}&bounded=1&viewbox=${box(center, km)}&q=${encodeURIComponent(q)}`);

// The phone's position counts only for a purchase made just now, and only if the site may already read it
async function hereNow(at) {
  if (Math.abs(Date.now() - new Date(at)) > JUST_NOW_MS || !navigator.geolocation) return null;
  try {
    if ((await navigator.permissions.query({ name: 'geolocation' })).state !== 'granted') return null;
    const p = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 8000, maximumAge: 60_000 }));
    return p.coords.accuracy <= 1000 ? { lat: p.coords.latitude, lng: p.coords.longitude, hours: 0 } : null;
  } catch { return null; }
}

const about = new Map();
// A short description of a chain, in Hebrew when there is one
async function describe(id) {
  if (!about.has(id)) {
    const url = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${id}&props=descriptions&languages=he|en&format=json&origin=*`;
    about.set(id, fetch(url, { signal: AbortSignal.timeout(8000), credentials: 'omit' }).then((r) => r.json())
      .then((d) => d.entities?.[id]?.descriptions?.he?.value || d.entities?.[id]?.descriptions?.en?.value || '').catch(() => ''));
  }
  return about.get(id);
}

const hasPlace = (e) => e?.lat != null && e?.lng != null;
const hasNumber = (title) => /\d{3}/.test(title || '');

// Other charges of the same branch: a name with a branch number is the same shop each time
const sameBranch = (title, trip, skipId) => (hasNumber(title)
  ? Object.entries(trip.expenses || {}).filter(([id, e]) => id !== skipId && e?.title === title).map(([, e]) => e) : []);

// The same branch, already in the trip with an address
function knownBranch(title, trip, skipId) {
  for (const e of sameBranch(title, trip, skipId)) {
    const written = !e.placeGuess && hasPlace(e) && writtenPlace(e.desc);
    if (written) return { ...written, lat: Number(e.lat), lng: Number(e.lng), name: '', locationName: e.locationName, sure: true };
  }
  return null;
}

async function addressAt(lat, lng) {
  return addressText((await askMap(`${REVERSE}&lat=${lat}&lon=${lng}`)).address);
}

// The shop of a charge, or null when it can't be told. Throws when the map can't be reached.
export async function findShop(title, at, trip, skipId = '') {
  const merchant = readMerchant(title);
  if (!merchant) return null;
  const known = knownBranch(title, trip, skipId);
  if (known) return known;
  const anchors = anchorsAt(at, trip, skipId);
  const others = [];
  for (const e of sameBranch(title, trip, skipId)) {
    // Where the phone was when another charge of this branch was saved is the branch itself
    if (hasPlace(e) && !e.placeGuess) anchors.unshift({ lat: Number(e.lat), lng: Number(e.lng), hours: 0 });
    else others.push(...anchorsAt(e.dateIso || e.createdAt, trip).slice(0, 2));
  }
  const here = await hereNow(at);
  if (here) anchors.unshift(here);
  if (!anchors.length) return null;
  const finish = async (p) => ({ ...p, about: p.about || (p.wikidata ? await describe(p.wikidata) : '') });
  for (const [i, name] of merchant.names.entries()) {
    const places = [];
    for (const km of [NEAR_KM, AREA_KM]) {
      const hits = (await search(name, anchors[0], km)).map(readPlace).filter((p) => p?.address);
      const located = hits.filter((p) => namedByPlace(name, p));
      if (located.length && located.every((p) => distanceKm(p, located[0]) < 0.15)) return finish({ ...located[0], sure: i === 0 && !merchant.cut });
      places.push(...hits.filter((p) => sameName(name, p, i === 0 && merchant.cut)));
      const found = chooseBranch(places, { number: merchant.number, anchors, others, full: i === 0, chain: merchant.known || !!merchant.number });
      // A branch whose number is known is worth a wider search
      if (found && (found.sure || !merchant.number || km === AREA_KM)) return finish(found);
    }
  }
  // Not on the map, but bought just now: the phone's address is close to the shop's
  const address = here && (await addressAt(here.lat, here.lng));
  return address ? { lat: here.lat, lng: here.lng, address, name: '', sure: false } : null;
}

const shopName = (p) => p.locationName || `${p.name && !p.address.includes(p.name) ? `${p.name}, ` : ''}${p.address}${p.sure ? '' : ' (משוער)'}`;

const DAY_MS = 864e5;
const RETRY_MS = DAY_MS / 4;
const momentOf = (e) => new Date(e.dateIso || e.createdAt).getTime();
const dialogShows = (id) => { const d = document.getElementById('expenseModal'); return !!d?.open && d.dataset.id === id; };
const waiting = (e) => e?.source === 'chase' && !e.placeChecked && !String(e.locationName || '').trim() && !hasPlace(e)
  && !(Date.now() - new Date(e.placeTriedAt || 0) < RETRY_MS);
let running = '';

// Every imported charge without a place gets one. `placeChecked` marks it as done, so a place the owner removes
// stays removed. One that wasn't found is tried again for two days, since later expenses tell more about where
// they were. When the map can't be reached, the rest wait for the next opening.
export async function placeCharges(tripId) {
  if (running === tripId) return;
  running = tripId;
  const open = () => (window.state?.currentTripId === tripId && window.state.current?.id === tripId ? window.state.current : null);
  const write = async (id, e, found) => {
    Object.assign(e, found);
    const patch = {};
    for (const [field, value] of Object.entries(found)) patch[`expenses.${id}.${field}`] = value;
    await window.FB.updateDoc(window.FB.doc(window.db, 'trips', tripId), patch);
    if (found.locationName && open()) window.flymilyShowTrip?.(open());
  };
  const placed = (e, shop) => ({ placeChecked: true, lat: shop.lat, lng: shop.lng, locationName: shopName(shop), placeGuess: !shop.sure, ...describePlace(e, shop) });
  try {
    const ids = Object.entries(open()?.expenses || {}).filter(([, e]) => waiting(e))
      .sort(([, a], [, b]) => momentOf(a) - momentOf(b)).map(([id]) => id);
    for (const id of ids) {
      const before = open()?.expenses?.[id];
      if (!waiting(before)) continue;
      const { title } = before;
      const shop = await findShop(title, before.dateIso || before.createdAt, open(), id);
      const e = open()?.expenses?.[id];
      if (!open()) return;
      // Edited or being edited meanwhile: what the owner does there wins
      if (!waiting(e) || dialogShows(id) || e.title !== title) continue;
      if (shop) await write(id, e, placed(e, shop));
      else if (!readMerchant(title) || Date.now() - momentOf(e) > 2 * DAY_MS) await write(id, e, { placeChecked: true });
      else await write(id, e, { placeTriedAt: new Date().toISOString() });
    }
    // A branch that is certain now corrects earlier guesses about it
    for (const [id, e] of Object.entries(open()?.expenses || {})) {
      if (e?.source !== 'chase' || !e.placeGuess || dialogShows(id)) continue;
      const shop = knownBranch(e.title, open(), id);
      if (shop) await write(id, e, placed(e, shop));
      if (!open()) return;
    }
  } finally {
    if (running === tripId) running = '';
  }
}

// ---------- The expense dialog ----------

// An address typed or printed without its town is looked for around where they were then, before anywhere else:
// "15100 S.E. 38th St." exists in Bellevue and could also be matched in New York.
export async function findAddress(address, at) {
  const trip = window.state?.current;
  const [near] = trip ? anchorsAt(at || new Date(), trip, document.getElementById('expenseModal')?.dataset.id) : [];
  const parts = address.replace(/\b([NSEW])\.\s?([EW])\./gi, '$1$2').split(',').map((p) => p.trim()).filter(Boolean);
  const house = parts[0]?.match(/^\d+/)?.[0];
  const point = (hit) => ({ lat: Number(hit.lat), lng: Number(hit.lon) });
  const spot = ([hit]) => (hit ? point(hit) : null);
  let street = null; // the right street around there, without the house
  try {
    if (near) {
      for (const km of [NEAR_KM, AREA_KM]) {
        const hits = (await search(parts[0], near, km, 10)).sort((a, b) => distanceKm(near, point(a)) - distanceKm(near, point(b)));
        const exact = hits.find((h) => !house || h.address?.house_number === house);
        if (exact) return point(exact);
        street = street || spot(hits);
      }
    }
    for (const q of [parts.join(', '), parts.slice(1).join(', ')].filter(Boolean)) {
      const found = spot(await askMap(`${SEARCH}&limit=1&q=${encodeURIComponent(q)}`));
      // Without a town in it, a far one is the same address somewhere else
      if (found && (!near || parts.length > 1 || distanceKm(near, found) <= 2 * AREA_KM)) return found;
      if (street) return street;
    }
  } catch (e) { console.warn('address lookup failed', e); }
  return street;
}

// Another place was chosen by hand, or a receipt with an address was read: the address line written here gives
// way to it (the receipt's text carries its own). What the business is stays; a branch's phone doesn't.
document.addEventListener('flymily:expense-place', async ({ detail }) => {
  const modal = document.getElementById('expenseModal');
  const lines = () => [...document.querySelectorAll('#expText .auto-place > div')];
  const isPhone = (line) => line.textContent.startsWith('טלפון: ');
  const isAddress = (line) => line.textContent.startsWith(PLACE_HEADING);
  if (!lines().length) return;
  if (detail.source === 'receipt') { lines().filter((l) => isAddress(l) || isPhone(l)).forEach((l) => l.remove()); return; }
  if (detail.source !== 'manual') return;
  const session = modal.dataset.session;
  const at = `${detail.lat},${detail.lng}`;
  modal.dataset.placeAt = at;
  let address = '';
  try { address = await addressAt(detail.lat, detail.lng); } catch { /* the old address goes anyway */ }
  if (modal.dataset.session !== session || modal.dataset.placeAt !== at) return;
  lines().filter(isPhone).forEach((l) => l.remove());
  const line = lines().find(isAddress);
  if (line && address) {
    line.textContent = `${PLACE_HEADING}: `;
    line.append(Object.assign(document.createElement('bdi'), { textContent: address }));
  } else line?.remove();
});
