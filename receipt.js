// "סריקת קבלה" in the expense dialog: a photo goes to the Worker, comes back as text, and fills the form.
// Only the text is saved with the expense. The picture is read once and dropped.

import { inHebrew, receiptDay, receiptHtml } from './receipt-text.js?v=trip-20261228-1';
import { findAddress } from './place.js?v=trip-20261222-1';

const API = 'https://flymily-flights.gavishori.workers.dev/receipt';
const $ = (id) => document.getElementById(id);
export const ERRORS = {
  'not-a-receipt': 'לא זיהיתי קבלה בתמונה. צלמו אותה ישר מלמעלה, באור טוב.',
  'daily-limit': 'נגמרו הסריקות החינמיות להיום. אפשר לנסות שוב מחר.',
  'sign-in': 'צריך להתחבר כדי לסרוק קבלה.',
  picture: 'לא הצלחתי לפתוח את התמונה. נסו תמונה אחרת.',
};

const HINT = 'נשמר רק הטקסט, בלי התמונה';

let filled = {}; // what the last scan wrote, so scanning again may replace it but never what the user typed
let scan = 0; // closing the dialog or starting again makes an answer still on its way irrelevant

function say(text, kind = '') {
  $('rcptStatus').textContent = text;
  $('rcptStatus').dataset.kind = kind;
}

// Wide enough to read small print, and light enough to send over a phone connection
export async function shrink(file) {
  let picture;
  try { picture = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error('picture'); }
  const scale = Math.min(1, 1200 / picture.width, 2600 / picture.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  return canvas.toDataURL('image/jpeg', 0.8);
}

export const ask = (image, again = false) => post('', { image, again });

// What was bought, in Hebrew. The receipt is complete without it, so a failure only leaves it out.
export async function addHebrew(r) {
  if (!r.items.some((i) => !/[א-ת]{2}/.test(i.name))) return r;
  try { return inHebrew(r, await post('/hebrew', { store: r.store, items: r.items.map((i) => i.name) })); }
  catch (e) { console.warn('receipt in Hebrew failed', e); return r; }
}

async function post(path, body) {
  const token = await window.auth?.currentUser?.getIdToken();
  if (!token) throw new Error('sign-in');
  const r = await fetch(API + path, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), referrerPolicy: 'no-referrer',
  });
  const answer = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(answer.error || String(r.status));
  return answer;
}

// The shop's address becomes the expense's place, ahead of the device's location and of a place saved with
// the expense (usually where the phone was when it was saved). Only a place chosen by hand in this dialog stays.
const placeFree = () => $('expenseModal').dataset.locSource !== 'manual' || !$('expLocationName').value.trim();

async function placeFromReceipt(r, mine) {
  if (!r.address || !placeFree()) return false;
  const name = r.store && !r.address.includes(r.store) ? `${r.store}, ${r.address}` : r.address;
  // The name at once; until the address is found on the map the device's point stays
  window.flymilySetExpenseLocation(null, null, name, { persist: false, source: 'receipt' });
  const spot = await findAddress(r.address, window.state?.current?.expenses?.[$('expenseModal').dataset.id]?.dateIso);
  if (spot && mine === scan && $('expenseModal').dataset.locSource === 'receipt') {
    window.flymilySetExpenseLocation(spot.lat, spot.lng, name, { persist: false, source: 'receipt' });
  }
  return true;
}

const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Fills what is still empty. An amount typed by hand or from Chase is never replaced.
function fill(r, checking = false) {
  const isNew = !$('expenseModal').dataset.id;
  const notes = [];
  const text = $('expText');
  const block = document.createElement('div');
  block.innerHTML = receiptHtml(r);
  const earlier = text.querySelector('.rcpt');
  if (earlier) earlier.replaceWith(block.firstChild);
  else {
    if (text.textContent.trim()) text.append('\n');
    text.append(block.firstChild);
  }
  const title = $('expTitle').value.trim();
  if (r.store && (!title || title === filled.title)) $('expTitle').value = filled.title = r.store;

  const amount = Number($('expAmount').value);
  if (r.total != null) {
    if (!amount || amount === filled.amount) {
      $('expAmount').value = filled.amount = r.total;
      // "$" is read as US dollars, so it doesn't override another dollar the trip uses
      const current = $('expCurr').value;
      if (r.currency && !(r.currency === 'USD' && /D$/.test(current))) {
        const set = window.flymilyExpenseCurrency(r.currency);
        if (set !== r.currency) notes.push(`המטבע בקבלה הוא ${r.currency}. בדקו את המטבע.`);
      }
    } else if (Math.abs(amount - r.total) >= 0.01) notes.push(`בקבלה רשום ${r.total.toFixed(2)}, והסכום בטופס נשאר ${amount.toFixed(2)}.`);
  }

  if (isNew) {
    const trip = window.state?.current || {};
    const day = receiptDay(r.date, { start: trip.start, end: trip.end, today: localDay(new Date()) });
    if (day) {
      // On phones the field is plain text, DD/MM/YYYY
      $('expDate').value = $('expDate').type === 'date' ? day : day.split('-').reverse().join('/');
      $('expDate').dataset.isoValue = day;
      $('expDate').dispatchEvent(new Event('change', { bubbles: true }));
      if (r.time) $('expTime').value = r.time;
    }
  }

  if (!r.balanced) notes.push(checking ? 'הפריטים לא מסתכמים לסה״כ, קורא שוב...' : 'הפריטים לא מסתכמים לסה״כ. כדאי לעבור על הרשימה.');
  const count = r.items.length === 1 ? 'פריט אחד' : `${r.items.length} פריטים`;
  say([`נוספו ${count} לתיאור.`, ...notes].join(' '), checking ? 'busy' : notes.length ? 'check' : 'done');
}

// Added to the list when it arrives, unless the list was edited or the dialog closed meanwhile
async function translate(r, mine) {
  const shown = listShown();
  const full = await addHebrew(r);
  if (mine !== scan || full === r || listShown() !== shown) return;
  const block = document.createElement('div');
  block.innerHTML = receiptHtml(full);
  $('expText').querySelector('.rcpt').replaceWith(block.firstChild);
}

const listShown = () => $('expText').querySelector('.rcpt')?.textContent;

// The first answer is already in the form. A second reading replaces it only when it adds up and the list
// wasn't edited meanwhile.
async function readAgain(image, first, mine) {
  const shown = listShown();
  const second = await ask(image, true).catch((e) => { console.warn('second receipt reading failed', e); return null; });
  if (mine !== scan) return;
  const untouched = listShown() === shown;
  if (second?.balanced && untouched) {
    fill(second);
    if (!first.address) placeFromReceipt(second, mine).catch(() => {});
    await translate(second, mine);
  }
  else if (untouched) { fill(first); await translate(first, mine); }
  else say(HINT);
}

async function onPicture(ev) {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  const mine = ++scan;
  const button = $('rcptBtn');
  button.disabled = true;
  say('קורא את הקבלה... קבלה ארוכה יכולה לקחת עד חצי דקה.', 'busy');
  try {
    const image = await shrink(file);
    const receipt = await ask(image);
    if (mine !== scan) return;
    const again = !receipt.balanced && receipt.items.length > 0;
    fill(receipt, again);
    placeFromReceipt(receipt, mine).then((placed) => {
      if (placed && mine === scan && !again) say(`${$('rcptStatus').textContent} המיקום נלקח מהכתובת שבקבלה.`, $('rcptStatus').dataset.kind);
    }, (e) => console.warn('receipt address failed', e));
    button.disabled = false;
    if (again) await readAgain(image, receipt, mine);
    else await translate(receipt, mine);
  } catch (e) {
    if (mine !== scan) return;
    if (!ERRORS[e.message]) console.error('receipt scan failed', e);
    say(ERRORS[e.message] || 'הסריקה נכשלה. נסו שוב.', 'error');
  } finally {
    if (mine === scan) button.disabled = false;
  }
}

function reset() {
  scan++;
  filled = {};
  $('rcptBtn').disabled = false;
  say(HINT);
}

$('rcptBtn').addEventListener('click', () => $('rcptFile').click());
$('rcptFile').addEventListener('change', onPicture);
// The close event can arrive after the dialog was opened again for another expense
$('expenseModal').addEventListener('close', () => { if (!$('expenseModal').open) reset(); });
document.addEventListener('openExpenseModal', reset);
