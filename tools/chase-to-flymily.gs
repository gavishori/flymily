// FLYMILY ← Chase card alerts.
// Runs inside your own Google account, every 10 minutes. It first asks FLYMILY whether a trip is under way. If none
// is, it stops there without looking at the mailbox. During a trip it reads only messages from
// no.reply.alerts@chase.com, subject and body, and sends the amount, merchant and time of each purchase to the
// trip. Nothing else in the mailbox is read, and no mail leaves it.
//
// One installation serves every trip. FLYMILY fills in the key below when you copy this script from a trip's
// share screen. Then: script.google.com → New project → paste this file, replace appsscript.json with the one
// from FLYMILY → Services + → Gmail API → Add → run install() once and approve.

const INBOX_KEY = '__INBOX_KEY__';

const API = 'https://flymily-flights.gavishori.workers.dev';
const SENDER = 'no.reply.alerts@chase.com';
// "You made a $6.94 transaction with CVS PHARMACY #11686", and the online/phone variant of it
const PURCHASE = /\$([\d,]+(?:\.\d{1,2})?)\b.*?\btransaction with (.+)$/i;
// Sent instead of the message above when paying at a gas station. It never says how much.
const GAS = /used your card at a gas station/i;

function install() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncChase').timeBased().everyMinutes(10).create();
  syncChase();
}

function syncChase() {
  const windows = JSON.parse(request('/chase/windows', { method: 'get' }).getContentText()).windows;
  const props = PropertiesService.getScriptProperties();
  if (!windows.length) { props.deleteAllProperties(); return; }
  const sent = props.getProperties();
  const from = Math.min.apply(null, windows.map(function (w) { return Date.parse(w.from); }));
  const until = Math.max.apply(null, windows.map(function (w) { return Date.parse(w.until); }));
  const ids = listAlerts(from, until).filter(function (id) { return !sent[id]; });
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const items = batch.map(readAlert).filter(Boolean);
    if (items.length) request('/chase', { method: 'post', contentType: 'application/json', payload: JSON.stringify({ items: items }) });
    // Only after FLYMILY accepted them, so a failed run retries the same alerts next time
    const done = {};
    batch.forEach(function (id) { done[id] = '1'; });
    props.setProperties(done);
    console.log(batch.length + ' new alerts, ' + items.length + ' purchases sent');
  }
}

function request(path, options) {
  options.headers = { 'X-Inbox-Key': INBOX_KEY };
  return UrlFetchApp.fetch(API + path, options);
}

function listAlerts(from, until) {
  const q = 'from:' + SENDER + ' after:' + Math.floor(from / 1000) + ' before:' + Math.ceil(until / 1000);
  const ids = [];
  let page;
  // The built-in Gmail service (added under Services), which needs no Cloud project of its own
  do {
    const r = Gmail.Users.Messages.list('me', { q: q, maxResults: 500, pageToken: page });
    (r.messages || []).forEach(function (m) { ids.push(m.id); });
    page = r.nextPageToken;
  } while (page);
  return ids;
}

function readAlert(id) {
  const m = Gmail.Users.Messages.get('me', id, { format: 'full' });
  const subject = ((m.payload && m.payload.headers) || []).filter(function (h) { return h.name === 'Subject'; })[0];
  const purchase = parseAlert(subject ? subject.value : '', bodyText(m.payload), Number(m.internalDate));
  if (purchase) purchase.id = id;
  return purchase;
}

// The message as one line of plain text
function bodyText(part) {
  const texts = { 'text/html': '', 'text/plain': '' };
  (function walk(p) {
    if (!p) return;
    if (p.mimeType in texts && p.body && p.body.data) texts[p.mimeType] += Utilities.newBlob(bytesOf(p.body.data)).getDataAsString('UTF-8');
    (p.parts || []).forEach(walk);
  })(part);
  return plainText(texts['text/html'] || texts['text/plain']);
}

// The Gmail service hands over the content either as bytes or as web-safe base64
function bytesOf(data) {
  return typeof data === 'string' ? Utilities.base64DecodeWebSafe(data) : data;
}

function plainText(html) {
  return html.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&zwnj;|&#160;|&#8204;/g, ' ').replace(/&#0?39;|&rsquo;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/[\s\u00a0\u200c|]+/g, ' ').trim();
}

// { at, amount, merchant, gas } or null when the message isn't a purchase. The body has the time of the purchase
// itself and the full details; the subject and the arrival time fill in when a detail isn't there.
function parseAlert(subject, body, arrived) {
  const inSubject = PURCHASE.exec(subject);
  const gas = GAS.test(subject);
  if (!inSubject && !gas) return null;
  const when = /\b(?:Date|Posted on) ([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) at (\d{1,2}:\d{2}) ([AP]M) ET\b/.exec(body);
  const merchant = /\bMerchant (.{1,80}?) (?:Amount \$|You (?:enrolled|are receiving))/.exec(body);
  const amount = /\bAmount \$([\d,]+(?:\.\d{1,2})?)/.exec(body);
  let at = arrived;
  if (when) {
    const bought = Utilities.parseDate(when.slice(1).join(' '), 'America/New_York', 'MMM d yyyy h:mm a').getTime();
    // An alert can be late, never early
    if (bought <= arrived + 5 * 60000 && arrived - bought < 5 * 864e5) at = bought;
  }
  const name = merchant ? merchant[1].trim() : inSubject ? inSubject[2].trim() : '';
  if (!name) return null;
  const paid = amount ? amount[1] : inSubject ? inSubject[1] : '0';
  return { at: new Date(at).toISOString(), amount: Number(paid.replace(/,/g, '')), merchant: name, gas: gas };
}
