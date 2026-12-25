// What a card charge says about where it was made, and the shop's details as text for the description.
// No DOM and no network here, so the tests run it as is. The lookups are in place.js.

export const PLACE_HEADING = 'כתובת';
export const PLACE_GUESS_HEADING = 'כתובת משוערת, כדאי לבדוק';

// A Chase merchant name is cut at 20 characters, so its last word or number may be missing its end
const CUT_AT = 20;
// Paid online or in advance, or a parking meter: the charge doesn't say where
const NO_PLACE = /amazon|amzn|\.com\b|\bwww\b|paypal|\bpp\*|tello|airalo|t-mobile|verizon|at&t|netflix|spotify|google|openai|anthropic|uber|lyft|airbnb|vrbo|booking|expedia|airline|airways|delta air|united air|alaska air|air canada|parking|paybyphone|parkmobile|\bmeter|^city of\b|insurance|signup/i;
// Written before the merchant's name by its card terminal: Square, Toast, FreedomPay and others
const TERMINAL = /^(sq|tst|fsp|sp|dd|cke|py|in|ic|clover)\s*\*\s*/i;
const KNOWN = [
  [/^whole\s*f(oo)?ds/i, 'Whole Foods Market'], [/^trader joe/i, "Trader Joe's"], [/^t\.?j\.? ?maxx/i, 'TJ Maxx'],
  [/^ross (store|dress)/i, 'Ross'], [/^hudson ?news/i, 'Hudson News'], [/^(wal-?mart|wm supercenter)/i, 'Walmart'],
  [/^mcdonald/i, "McDonald's"], [/^macy/i, "Macy's"], [/^kohl/i, "Kohl's"], [/^wendy/i, "Wendy's"], [/^dunkin/i, "Dunkin'"],
  [/^auntie anne/i, "Auntie Anne's"], [/^victoria'?s? ?secret/i, "Victoria's Secret"], [/^cvs/i, 'CVS Pharmacy'],
  [/^(the )?home depot/i, 'The Home Depot'], [/^costco/i, 'Costco'], [/^target/i, 'Target'], [/^starbucks/i, 'Starbucks'],
  [/^safeway/i, 'Safeway'], [/^old navy/i, 'Old Navy'], [/^7-? ?eleven/i, '7-Eleven'],
];
const FILLER = new Set(['store', 'inc', 'llc', 'ltd', 'co', 'corp', 'us', 'usa', 'no', 'the', 'and', 'of', 'by', 'at']);
// Words that a business name may have on top of what the charge says, without being another business
const KIND_WORDS = new Set([...FILLER, 'coffee', 'cafe', 'roasters', 'roastery', 'restaurant', 'bar', 'grill', 'bakery', 'market', 'shop', 'outlet', 'factory',
  'hotel', 'inn', 'pharmacy', 'supermarket', 'kitchen', 'pizza', 'pizzeria', 'ramen', 'brewing', 'brewery', 'company', 'diner', 'deli', 'supercenter']);

export const words = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f'’.]/g, '').toLowerCase()
  .replace(/&/g, ' and ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const plain = (s) => String(Number(s));

// { names: search texts from the fullest to the shortest, number: the branch's number or '', cut } or null
export function readMerchant(title) {
  const raw = String(title || '').trim();
  if (!raw || NO_PLACE.test(raw)) return null;
  const cut = raw.length === CUT_AT;
  let name = raw.replace(TERMINAL, '');
  const digits = name.match(/(?:#|\b[a-z]{1,3}-?|\s)(\d{2,6})$/i);
  const number = digits && !cut ? plain(digits[1]) : '';
  if (digits) name = name.slice(0, digits.index).trim();
  const known = KNOWN.find(([pattern]) => pattern.test(name));
  if (known) return { names: [known[1]], number, cut: false, known: true };
  let list = name.replace(/\s+-\s+/g, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  while (list.length > 1 && FILLER.has(words(list.at(-1))[0])) list.pop();
  if (!words(list.join(' ')).join('').match(/\p{L}{3}/u)) return null;
  const names = [list.join(' ')];
  // A cut or an added word ("SEPHORA TOTEM LAKE") is dropped from the end, as long as a telling name is left
  while (list.length > 1 && names.length < 3) {
    list = list.slice(0, -1);
    while (list.length > 1 && FILLER.has(words(list.at(-1))[0])) list = list.slice(0, -1);
    const left = words(list.join(' ')).filter((w) => !KIND_WORDS.has(w)).join('');
    if (left.length >= (list.length === 1 ? 6 : 5)) names.push(list.join(' ')); else break;
  }
  return { names, number, cut: cut && !digits, known: false };
}

// Whether a place found on the map carries the merchant's name. `cut` lets the last word be only a beginning.
export function sameName(name, place, cut = false) {
  const wanted = words(name).filter((w) => !FILLER.has(w));
  if (!wanted.length) return false;
  return [place.name, place.brand].some((candidate) => {
    const has = words(candidate);
    if (!has.length) return false;
    const found = wanted.every((w, i) => has.includes(w) || (cut && i === wanted.length - 1 && has.some((h) => h.startsWith(w))));
    if (!found) return false;
    // One word is easily part of some other name: "Sultan" is a bakery, a town and a library
    return wanted.length > 1 || has.every((h) => wanted.includes(h) || KIND_WORDS.has(h));
  });
}

// "SEPHORA TOTEM LAKE" found the shop named Sephora: the rest of the charge's name is where it is, and the map
// search matched it to the shop's address
export function namedByPlace(name, place) {
  const wanted = words(name);
  const has = words(place.name);
  return has.length > 0 && has.length < wanted.length && has.join('').length >= 5 && has.every((w, i) => w === wanted[i]);
}

export function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6371;
}

// Where the travellers were around a moment: places of other expenses and journal entries within a day and a
// half, nearest in time first. Guessed places are left out, so one mistake doesn't lead to the next.
export function anchorsAt(at, trip, skipId = '') {
  const moment = new Date(at).getTime();
  const list = [];
  for (const kind of ['expenses', 'journal']) {
    for (const [id, item] of Object.entries(trip?.[kind] || {})) {
      if (id === skipId || !item || item.placeGuess || item.lat == null || item.lng == null || item.lat === '' || item.lng === '') continue;
      const lat = Number(item.lat), lng = Number(item.lng);
      const hours = Math.abs(new Date(item.dateIso || item.createdAt).getTime() - moment) / 36e5;
      if (Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng) && hours <= 36) list.push({ lat, lng, hours });
    }
  }
  return list.sort((a, b) => a.hours - b.hours);
}

// Numbers a branch is known by: its own tag, and a page address such as .../wa/bellevue/162/
const branchNumbers = (p) => [...(String(p.ref || '').match(/\d+/g) || []), ...(String(p.website || '').match(/(?<=\/)\d{2,6}(?=\/|$)/g) || [])].map(plain);

// The branch the charge most likely comes from, or null when several are as likely.
// anchors: where they were around the charge. others: where they were around other charges of the same branch.
// sure: its number matches, or it is the one they were at within a few hours. A chain has branches the map
// doesn't, so being the only one found says little about it.
export function chooseBranch(places, { number = '', anchors = [], others = [], full = true, chain = false }) {
  if (number) {
    const exact = places.find((p) => branchNumbers(p).includes(number));
    if (exact) return { ...exact, sure: true };
  }
  // A branch known by another number isn't the one
  const possible = places.filter((p) => !(number && branchNumbers(p).length));
  if (!possible.length || !anchors.length) return null;
  const near = anchors.slice(0, 2);
  // Going from one known place to the next, the shop is likely on the way
  const detour = (p) => [...near, ...others].reduce((sum, a) => sum + distanceKm(a, p) / (1 + a.hours), 0);
  const ranked = possible.map((p) => ({ p, d: detour(p) })).sort((a, b) => a.d - b.d);
  const best = ranked[0].p;
  const next = ranked.find(({ p }) => distanceKm(best, p) >= 0.15);
  const recent = near.filter((a) => a.hours <= 6);
  const from = (recent.length ? recent : near).reduce((a, b) => (distanceKm(b, best) < distanceKm(a, best) ? b : a));
  const away = distanceKm(from, best);
  const right = away <= 0.5 && (!next || distanceKm(from, next.p) >= 3 * Math.max(away, 0.3));
  if (full && recent.length && (right || (!next && !chain && away <= 10))) return { ...best, sure: true };
  const likely = next ? (away <= 2 && recent.length > 0) || ranked[0].d * 2 <= next.d : chain ? away <= 3 : recent.length > 0 || away <= 10;
  return likely ? { ...best, sure: false } : null;
}

// ---------- From the map's answer to text ----------

const KINDS = {
  supermarket: 'סופרמרקט', convenience: 'חנות נוחות', clothes: 'חנות בגדים', shoes: 'חנות נעליים', department_store: 'חנות כלבו',
  variety_store: 'חנות מוזלים', cosmetics: 'חנות קוסמטיקה', beauty: 'חנות טיפוח', chemist: 'פארם', pharmacy: 'בית מרקחת', bakery: 'מאפייה',
  coffee: 'חנות קפה', cafe: 'בית קפה', restaurant: 'מסעדה', fast_food: 'מזון מהיר', bar: 'בר', pub: 'פאב', biergarten: 'גן בירה',
  ice_cream: 'גלידרייה', food_court: 'מתחם אוכל', brewery: 'מבשלת בירה', winery: 'יקב', deli: 'מעדנייה', doityourself: 'חנות כלי בית ושיפוצים',
  hardware: 'חנות כלי עבודה', electronics: 'חנות אלקטרוניקה', sports: 'חנות ספורט', outdoor: 'חנות ציוד מטיילים', books: 'חנות ספרים',
  toys: 'חנות צעצועים', gift: 'חנות מתנות', jewelry: 'חנות תכשיטים', mall: 'קניון', wholesale: 'מחסן סיטונאי', newsagent: 'דוכן עיתונים',
  confectionery: 'חנות ממתקים', chocolate: 'חנות שוקולד', alcohol: 'חנות אלכוהול', furniture: 'חנות רהיטים', pet: 'חנות לחיות מחמד',
  car_rental: 'השכרת רכב', fuel: 'תחנת דלק', hotel: 'מלון', motel: 'מוטל', guest_house: 'בית הארחה', hostel: 'אכסניה', museum: 'מוזיאון',
  gallery: 'גלריה', attraction: 'אטרקציה', zoo: 'גן חיות', aquarium: 'אקווריום', theme_park: 'פארק שעשועים', cinema: 'קולנוע', theatre: 'תיאטרון',
  marketplace: 'שוק', charging_station: 'עמדת טעינה', laundry: 'מכבסה', bank: 'בנק', post_office: 'דואר', nightclub: 'מועדון',
};
const CUISINES = {
  american: 'אמריקאי', burger: 'המבורגרים', pizza: 'פיצה', italian: 'איטלקי', pasta: 'פסטה', japanese: 'יפני', ramen: 'ראמן', sushi: 'סושי',
  chinese: 'סיני', thai: 'תאילנדי', vietnamese: 'וייטנאמי', korean: 'קוריאני', indian: 'הודי', mexican: 'מקסיקני', greek: 'יווני', german: 'גרמני',
  bavarian: 'בווארי', french: 'צרפתי', spanish: 'ספרדי', mediterranean: 'ים תיכוני', seafood: 'דגים ופירות ים', steak_house: 'סטייקים',
  coffee_shop: 'קפה', sandwich: 'כריכים', breakfast: 'ארוחות בוקר', diner: 'דיינר', pretzel: 'בייגלה', dessert: 'קינוחים', chicken: 'עוף',
  barbecue: 'ברביקיו', israeli: 'ישראלי', middle_eastern: 'מזרח תיכוני', vegan: 'טבעוני', donut: 'דונאטס', bagel: 'בייגל', asian: 'אסייתי',
};
const POI = new Set(['shop', 'amenity', 'tourism', 'leisure', 'craft', 'office', 'healthcare']);

export function addressText(address = {}) {
  const a = address;
  const street = [a.house_number, a.road || a.pedestrian].filter(Boolean).join(' ');
  const town = a.city || a.town || a.village || a.hamlet || a.municipality || a.suburb || '';
  const inUs = a.country_code === 'us';
  const state = inUs ? (a['ISO3166-2-lvl4'] || '').replace(/^US-/, '') || a.state : '';
  const parts = [street, town, [state, inUs ? a.postcode : ''].filter(Boolean).join(' ')];
  if (!inUs && a.country) parts.push(a.country);
  return parts.filter(Boolean).join(', ');
}

// One Nominatim result as a place, or null for a town, a street and the like
export function readPlace(hit) {
  const lat = Number(hit?.lat), lng = Number(hit?.lon);
  if (!POI.has(hit?.category) || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const tags = hit.extratags || {};
  return {
    lat, lng,
    name: hit.name || tags.brand || '',
    brand: tags.brand || '',
    ref: tags.ref || tags['ref:store_number'] || tags['ref:store'] || '',
    address: addressText(hit.address),
    hasStreet: !!(hit.address?.road || hit.address?.pedestrian),
    kind: hit.type || '',
    cuisine: tags.cuisine || '',
    about: tags['description:he'] || tags.description || '',
    wikidata: /^Q\d+$/.test(tags['brand:wikidata'] || tags.wikidata || '') ? tags['brand:wikidata'] || tags.wikidata : '',
    phone: tags.phone || tags['contact:phone'] || '',
    website: tags.website || tags['contact:website'] || '',
  };
}

export function kindText(place) {
  const cuisines = String(place.cuisine || '').split(/[;,]/).map((c) => CUISINES[c.trim()]).filter(Boolean).slice(0, 3);
  return [KINDS[place.kind] || '', cuisines.join(', ')].filter(Boolean).join(' - ');
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// The lines added to the description: [label, value]. Only what the map really has; nothing about what was bought.
export function placeLines(place) {
  const site = /^https?:\/\/[^\s"<>]+$/.test(place.website || '') ? place.website.split(/[?#]/)[0] : '';
  return [
    [place.sure ? PLACE_HEADING : PLACE_GUESS_HEADING, place.address],
    ['סוג העסק', place.kindLabel || kindText(place)],
    ['על העסק', place.about],
    // A guessed branch's own phone could be the wrong branch's
    ['טלפון', place.sure ? place.phone : ''],
    ['אתר', site],
  ].filter(([, value]) => value);
}

export const placeHtml = (place) => `<div class="auto-place">${placeLines(place)
  .map(([label, value]) => `<div>${label}: <bdi>${esc(value)}</bdi></div>`).join('\n')}</div>`;
export const placePlain = (place) => placeLines(place).map(([label, value]) => `${label}: ${value}`).join('\n');

const LINE = new RegExp(`^(${PLACE_HEADING}|${PLACE_GUESS_HEADING}|סוג העסק|על העסק|טלפון|אתר): `);
// A description without those lines, for the shared page
export const withoutPlace = (desc) => String(desc || '').split('\n').filter((line) => !LINE.test(line.trim())).join('\n').trim();

// The value of one of those lines in an expense's description, or ''
export const writtenLine = (desc, label) => String(desc || '').split('\n').map((l) => l.trim())
  .find((l) => l.startsWith(`${label}: `))?.slice(label.length + 2).trim() || '';

// A branch from the lines written for an earlier charge of it, or null without an address to rely on
export function writtenPlace(desc) {
  const address = writtenLine(desc, PLACE_HEADING);
  return address ? { address, kindLabel: writtenLine(desc, 'סוג העסק'), about: writtenLine(desc, 'על העסק'), phone: writtenLine(desc, 'טלפון'), website: writtenLine(desc, 'אתר') } : null;
}

// The same expense's text with the shop's lines replaced where they stood, or added at its end
export function describePlace(e, place) {
  const plain = String(e.desc || '').trim();
  const lines = plain ? plain.split('\n') : [];
  const at = lines.findIndex((l) => LINE.test(l.trim()));
  const kept = lines.filter((l) => !LINE.test(l.trim()));
  kept.splice(at < 0 ? kept.length : at, 0, placePlain(place));
  const html = e.descHtml || (plain ? `<div>${esc(plain).replace(/\n/g, '<br>')}</div>` : '');
  const block = /<div class="auto-place">[\s\S]*?<\/div>\s*<\/div>/;
  return { desc: kept.join('\n'), descHtml: block.test(html) ? html.replace(block, () => placeHtml(place)) : [html, placeHtml(place)].filter(Boolean).join('\n') };
}
