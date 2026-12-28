// "קבלות מתמונות" in the expenses view: several receipt photos at once, each written into the expense it belongs
// to, by its date, time and amount. Nothing is created and nothing the owner wrote is replaced.

import { addHebrew, ask, ERRORS, shrink } from './receipt.js?v=trip-20261228-1';
import { matchReceipt, placeOpen, readExif, withReceipt } from './receipt-match.js?v=trip-20261228-1';
import { findAddress } from './place.js?v=trip-20261222-1';

const pad = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
let running = false;

document.body.insertAdjacentHTML('beforeend', `
  <dialog id="receiptsDialog" dir="rtl" aria-labelledby="receiptsTitle">
    <h3 id="receiptsTitle">קבלות מתמונות</h3>
    <p class="muted">בוחרים את תמונות הקבלות, וכל אחת נכנסת להוצאה שלה לפי התאריך, השעה והסכום. התמונות לא נשמרות.</p>
    <button id="receiptsPick" type="button" class="btn primary">בחירת תמונות</button>
    <ul id="receiptsList" aria-live="polite"></ul>
    <button id="receiptsClose" type="button" class="btn">סגירה</button>
    <input id="receiptsFiles" type="file" accept="image/*" multiple hidden>
  </dialog>`);
const $ = (id) => document.getElementById(id);

const openTrip = (id) => (window.state?.currentTripId === id && window.state.current?.id === id ? window.state.current : null);

function row(name) {
  const li = document.createElement('li');
  li.innerHTML = '<bdi></bdi><span></span>';
  li.firstChild.textContent = name;
  $('receiptsList').append(li);
  return (text, kind = '') => { li.lastChild.textContent = text; li.dataset.kind = kind; };
}

// Shop names are in English: kept apart from the Hebrew around them, so the commas and numbers stay in place
const apart = (s) => `\u2068${s}\u2069`;
const named = (e) => `${apart(e.title || 'הוצאה')} (${[e.date, e.time].filter(Boolean).join(', ')})`;

async function read(file) {
  const image = await shrink(file);
  let r = await ask(image);
  if (!r.balanced && r.items.length) r = await ask(image, true).then((second) => (second.balanced ? second : r), () => r);
  return r;
}

async function attach(file, tripId, say) {
  const shot = readExif(await file.slice(0, 256 * 1024).arrayBuffer());
  const r = await read(file);
  const label = apart([r.store, r.total != null && r.total.toFixed(2)].filter(Boolean).join(' ') || 'קבלה');
  if (!openTrip(tripId)) return say('הנסיעה נסגרה, הקבלה לא נשמרה.', 'check');
  const match = matchReceipt(r, shot, openTrip(tripId), localDay(new Date()));
  if (!match) return say(`${label}: לא נמצאה הוצאה מתאימה. אפשר לסרוק מתוך ההוצאה עצמה.`, 'check');
  if (match.already) return say(`${label}: כבר יש קבלה ב-${named(openTrip(tripId).expenses[match.already])}.`);

  const full = await addHebrew(r);
  let trip = openTrip(tripId);
  const before = trip?.expenses?.[match.id];
  if (!before) return say('ההוצאה כבר לא בנסיעה.', 'check');
  let place = {};
  if (placeOpen(before)) {
    const spot = (r.address && await findAddress(r.address, before.dateIso)) || (shot.lat != null && { lat: shot.lat, lng: shot.lng }) || null;
    const locationName = r.address ? (r.store && !r.address.includes(r.store) ? `${r.store}, ${r.address}` : r.address) : '';
    if (spot) place = { lat: spot.lat, lng: spot.lng, ...((locationName || !before.locationName) && { locationName: locationName || r.store || '' }), placeGuess: false, placeChecked: true };
  }
  trip = openTrip(tripId);
  const e = trip?.expenses?.[match.id];
  const dialog = $('expenseModal');
  if (!e || (dialog?.open && dialog.dataset.id === match.id)) return say(`${label}: ההוצאה פתוחה לעריכה. סגרו אותה ונסו שוב.`, 'check');
  // Edited while the address was looked up: the owner's place wins
  if (!placeOpen(e)) place = {};
  const found = { ...withReceipt(e, full), ...place };
  const patch = Object.fromEntries(Object.entries(found).map(([field, value]) => [`expenses.${match.id}.${field}`, value]));
  await window.FB.updateDoc(window.FB.doc(window.db, 'trips', tripId), patch);
  Object.assign(e, found);
  if (openTrip(tripId)) window.flymilyShowTrip?.(trip);
  document.dispatchEvent(new CustomEvent('flymily:expenses-saved', { detail: { id: tripId, expenses: trip.expenses, externalImported: trip.externalImported } }));
  const notes = [match.why === 'time' && 'הסכום שונה, שויכה לפי השעה.', !r.balanced && 'הפריטים לא מסתכמים לסה״כ, כדאי לעבור עליהם.'].filter(Boolean);
  say([`${label}: נכנסה ל-${named(e)}.`, ...notes].join(' '), notes.length ? 'check' : 'done');
}

async function onFiles(ev) {
  const files = [...ev.target.files];
  ev.target.value = '';
  const tripId = window.state?.currentTripId;
  if (!files.length || running || !tripId) return;
  running = true;
  $('receiptsPick').disabled = true;
  const rows = files.map((file, i) => [file, row(`קבלה ${i + 1}`)]);
  rows.forEach(([, say]) => say('ממתינה', 'busy'));
  let stop = '';
  for (const [file, say] of rows) {
    if (stop) { say(stop, 'error'); continue; }
    say('נקראת...', 'busy');
    try { await attach(file, tripId, say); } catch (e) {
      if (!ERRORS[e.message]) console.error('receipt failed', e);
      say(ERRORS[e.message] || 'הקריאה נכשלה. נסו שוב.', 'error');
      if (e.message === 'daily-limit' || e.message === 'sign-in') stop = ERRORS[e.message];
    }
  }
  running = false;
  $('receiptsPick').disabled = false;
}

$('btnReceipts').addEventListener('click', () => {
  if (window.state?.shared?.readOnly) return;
  if (!running) $('receiptsList').replaceChildren();
  $('receiptsDialog').showModal();
});
$('receiptsPick').addEventListener('click', () => $('receiptsFiles').click());
$('receiptsFiles').addEventListener('change', onFiles);
$('receiptsClose').addEventListener('click', () => $('receiptsDialog').close());
