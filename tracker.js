// "מעקב מחירים" tab: what the scheduled scans of one route found. The flymily-flights Worker does the scanning
// (worker/src/tracker.js) and answers only to the owner's sign-in; totals are worked out here, so a bag fee
// the owner fills in applies to earlier scans too.

import { agencyDeals, airlineTable, bestInCell, cellQuotes, flexDates, headline, scanKey, searchesPerScan } from './tracker-calc.js?v=tracker-20261219-1';

const API = 'https://flymily-flights.gavishori.workers.dev';
const REFRESH_MS = 60_000;
const CELL_OFFERS = 5;

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (n) => `<bdi>$${Math.round(n).toLocaleString('en-US')}</bdi>`;
const plain = (n) => Math.round(n).toLocaleString('en-US');
const dateOf = (key) => { const [y, m, d] = key.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
const day = (key) => dateOf(key).toLocaleDateString('he-IL', { day: 'numeric', month: 'long' });
const shortDay = (key) => dateOf(key).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' });
const weekday = (key) => dateOf(key).toLocaleDateString('he-IL', { weekday: 'narrow' });
const moment = (iso) => new Date(iso).toLocaleDateString('he-IL', { day: 'numeric', month: 'long', year: 'numeric' });
const duration = (m) => (m ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} שע׳` : '');
const clock = (t) => (t || '').split(' ')[1] || '';

const view = { data: null, scans: new Map(), cell: null, series: 'best', timer: null, loading: false, showTable: false };

async function call(path, options = {}) {
  const user = window.auth?.currentUser;
  if (!user) throw Object.assign(new Error('sign-in'), { code: 'sign-in' });
  const r = await fetch(`${API}${path}`, {
    ...options, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error || r.status), { code: body.error });
  return body;
}

// Finished scans that searched for what the settings say now, newest first
const comparable = () => view.data.index.scans.filter((s) => s.status === 'done' && s.key === scanKey(view.data.config));
const latest = () => view.scans.get(comparable()[0]?.id);
const previous = () => view.scans.get(comparable()[1]?.id);

async function load() {
  if (view.loading) return;
  view.loading = true;
  try {
    view.data = await call('/tracker');
    announceQuota();
    const missing = comparable().filter((s) => !view.scans.has(s.id));
    (await Promise.all(missing.map((s) => call(`/tracker/scan/${s.id}`).catch(() => null))))
      .forEach((scan) => scan && view.scans.set(scan.id, scan));
    render();
  } catch (e) {
    if (!e.code) console.error('tracker failed', e);
    // With prices already on screen, a failed refresh leaves them there
    if (!document.querySelector('#tkBody .tk-head')) showError(e.code);
  } finally {
    view.loading = false;
  }
  clearTimeout(view.timer);
  if (document.body.dataset.homeTab === 'tracker' && view.data) view.timer = setTimeout(load, REFRESH_MS);
}

function announceQuota() {
  const { left, renews } = view.data.index.quota || {};
  document.dispatchEvent(new CustomEvent('flymily:quota', { detail: { left, renews } }));
}

function showError(code) {
  $('tkBody').innerHTML = `<div class="sx-empty"><strong>${code === 'not-owner' ? 'המעקב פתוח רק לבעל החשבון' : code === 'sign-in' ? 'צריך להתחבר כדי לראות את המעקב' : 'לא הצלחנו לטעון את המעקב'}</strong>
    ${code === 'not-owner' || code === 'sign-in' ? '' : '<button type="button" class="btn" data-tk="reload">נסו שוב</button>'}</div>`;
}

// ---------- Parts of the screen ----------

function stopsText(q) {
  return q.stops ? `${q.stops === 1 ? 'עצירה' : `${q.stops} עצירות`} ב־<bdi>${esc(q.via.join(', '))}</bdi>` : 'ישירה';
}

function bagText(q) {
  if (!q.bagKnown) return '<span class="tk-tag tk-warn">עלות מזוודה לא ידועה</span>';
  return `<span class="tk-tag">${q.bags ? `כולל מזוודות ${usd(q.bags)}` : 'מזוודה כלולה'}</span>`;
}

const sellerText = (q) => (q.direct
  ? `<span class="tk-tag tk-ok">✓ נמכר אצל ${esc(q.seller)}</span>`
  : '<span class="tk-tag">לא אומת</span>');

function flightLine(q, label) {
  return `<div class="tk-flight"><span>${label}</span><div><strong>${esc(q.airlines.join(' + '))}</strong>
    <span class="muted"><bdi>${esc(clock(q.departs))}</bdi> · ${duration(q.minutes)} · ${stopsText(q)}</span></div></div>`;
}

function ticketDates(q) {
  if (q.kind === 'rt') return `${day(q.d)} – ${day(q.r)}`;
  return day(q.kind === 'out' ? q.d : q.r);
}

function bestCard(title, total, dates, lines, tags, winner) {
  return `<article class="tk-best${winner ? ' is-winner' : ''}">
    <div class="tk-best-top"><h3>${title}</h3>${winner ? '<span class="tk-winner">הזול ביותר</span>' : ''}</div>
    <div class="tk-price">${usd(total)}</div>
    <div class="tk-dates">${dates}</div>
    ${lines}
    <div class="tk-tags">${tags}</div>
  </article>`;
}

function bestSection(scan, config) {
  const { roundTrip: rt, pair } = headline(scan, config);
  if (!rt && !pair) return '<div class="sx-empty"><strong>בסריקה האחרונה לא נמצאו טיסות שמתאימות להגדרות</strong></div>';
  const pairWins = pair && (!rt || pair.total < rt.total);
  const cards = [
    rt && bestCard('כרטיס הלוך־חזור', rt.total, ticketDates(rt),
      flightLine(rt, 'הלוך') + (rt.homeward ? flightLine(rt.homeward, 'חזור') : '<div class="tk-flight"><span>חזור</span><div class="muted">הטיסה הזולה ביותר באותו מחיר</div></div>'), bagText(rt) + sellerText(rt), !pairWins),
    pair && bestCard('שני כרטיסים נפרדים', pair.total, `${ticketDates(pair.out)} – ${ticketDates(pair.back)}`,
      flightLine(pair.out, 'הלוך') + flightLine(pair.back, 'חזור'),
      `<span class="tk-split">הלוך ${usd(pair.out.total)} ${bagText(pair.out)} ${sellerText(pair.out)}</span>
       <span class="tk-split">חזור ${usd(pair.back.total)} ${bagText(pair.back)} ${sellerText(pair.back)}</span>`, pairWins),
  ].filter(Boolean);
  const gap = rt && pair ? Math.abs(rt.total - pair.total) : 0;
  return `<div class="tk-bests">${cards.join('')}</div>
    ${gap >= 1 ? `<p class="tk-verdict">${pairWins ? 'שני כרטיסים נפרדים זולים' : 'כרטיס אחד זול'} ב־${usd(gap)}. ${pairWins ? 'שימו לב: ביטול או שינוי בכרטיס אחד לא משפיע על השני.' : ''}</p>` : ''}
    ${agencyDeals(scan, config).slice(0, 2).map((q) => `<p class="tk-agency"><strong>סוכנות</strong> ${esc(q.agency.name)} מציעה ${usd(q.agency.price)} ל${esc(q.airlines.join(' + '))}, ${ticketDates(q)}. אצל החברה: ${usd(q.base)}.</p>`).join('')}`;
}

// Five steps of one colour: the cheaper, the stronger
function heat(value, low, high) {
  if (high <= low) return 5;
  return 5 - Math.min(4, Math.floor(((value - low) / (high - low)) * 5));
}

function board(scan, config) {
  const departs = flexDates(config.depart, config.flexDays);
  const returns = flexDates(config.back, config.flexDays);
  const best = new Map();
  for (const r of returns) for (const d of departs) best.set(`rt|${d}|${r}`, bestInCell(scan, `rt|${d}|${r}`, config));
  const totals = [...best.values()].filter(Boolean).map((q) => q.total);
  const low = Math.min(...totals), high = Math.max(...totals);

  const cell = (id, label, oneWay = false) => {
    const q = oneWay ? bestInCell(scan, id, config) : best.get(id);
    if (!q) return '<td><span class="tk-none" aria-label="אין טיסות">–</span></td>';
    const cheapest = !oneWay && q.total === low;
    return `<td><button type="button" class="tk-cell${cheapest ? ' is-cheapest' : ''}${oneWay ? ' is-oneway' : ''}" data-cell="${id}" ${oneWay ? '' : `data-heat="${heat(q.total, low, high)}"`}
      aria-pressed="${view.cell === id}" title="${esc(label)}: $${plain(q.total)} · ${esc(q.airlines.join(' + '))}${q.bagKnown ? '' : ' · עלות מזוודה לא ידועה'}">${plain(q.total)}</button></td>`;
  };
  const head = (key) => `<span>${shortDay(key)}</span><small>${weekday(key)}</small>`;
  return `<section class="tk-section">
    <div class="tk-section-head"><h3>לוח מחירים</h3>
      <div class="tk-legend" aria-hidden="true"><span>זול</span>${[5, 4, 3, 2, 1].map((n) => `<i data-heat="${n}"></i>`).join('')}<span>יקר</span></div></div>
    <p class="muted">בדולרים, ל־${config.adults === 1 ? 'נוסע אחד' : `${config.adults} נוסעים`}. לחצו על מחיר כדי לראות את הטיסות.</p>
    <div class="tk-board-wrap"><table class="tk-board">
      <thead><tr><th scope="col" class="tk-corner">חזרה ↓ יציאה ←</th>${departs.map((d) => `<th scope="col">${head(d)}</th>`).join('')}<th scope="col" class="tk-oneway">חזור<br>בלבד</th></tr></thead>
      <tbody>${returns.map((r) => `<tr><th scope="row">${head(r)}</th>${departs.map((d) => cell(`rt|${d}|${r}`, `${day(d)} – ${day(r)}`)).join('')}${cell(`back|${r}`, `חזור ${day(r)}`, true)}</tr>`).join('')}
        <tr class="tk-oneway-row"><th scope="row">הלוך<br>בלבד</th>${departs.map((d) => cell(`out|${d}`, `הלוך ${day(d)}`, true)).join('')}<td></td></tr></tbody>
    </table></div>
    <div id="tkCell">${cellDetail(scan, config)}</div>
  </section>`;
}

function cellDetail(scan, config) {
  if (!view.cell) return '';
  const quotes = cellQuotes(scan, view.cell, config).slice(0, CELL_OFFERS);
  if (!quotes.length) return '';
  return `<div class="tk-detail">
    <div class="tk-section-head"><h4>${ticketDates(quotes[0])}</h4>
      <button type="button" class="btn" data-tk="search-cell">חיפוש חי בתאריכים האלה</button></div>
    <ul>${quotes.map((q) => `<li><div><strong>${esc(q.airlines.join(' + '))}</strong>
        <span class="muted"><bdi>${esc(q.flights.join(', '))}</bdi> · ${duration(q.minutes)} · ${stopsText(q)}</span>
        <span class="tk-tags">${bagText(q)}${sellerText(q)}</span></div>
      <span class="tk-row-price">${usd(q.total)}</span></li>`).join('')}</ul>
  </div>`;
}

// ---------- Price over time ----------

const SERIES = { best: 'הלוך־חזור הזול מכולם', pair: 'שני כרטיסים נפרדים' };

function seriesValue(scan, config) {
  if (view.series === 'best') return headline(scan, config).roundTrip?.total ?? null;
  if (view.series === 'pair') return headline(scan, config).pair?.total ?? null;
  return bestInCell(scan, view.series, config)?.total ?? null;
}

function seriesPoints(config) {
  return comparable().map((s) => view.scans.get(s.id)).filter(Boolean)
    .map((scan) => ({ at: scan.startedAt, value: seriesValue(scan, config) })).filter((p) => p.value != null).reverse();
}

function chartSection(config) {
  const pairs = flexDates(config.depart, config.flexDays).flatMap((d) => flexDates(config.back, config.flexDays).map((r) => [`rt|${d}|${r}`, `${shortDay(d)} – ${shortDay(r)}`]));
  const option = ([value, label]) => `<option value="${value}" ${view.series === value ? 'selected' : ''}>${label}</option>`;
  return `<section class="tk-section">
    <div class="tk-section-head"><h3>המחיר לאורך זמן</h3>
      <label class="tk-series">הצגה <select id="tkSeries" class="input">${Object.entries(SERIES).map(option).join('')}<optgroup label="תאריכים מסוימים">${pairs.map(option).join('')}</optgroup></select></label></div>
    <div id="tkChart"></div>
  </section>`;
}

// A rounded step that gives three or four gridlines
function niceStep(span) {
  const rough = span / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 5, 10].map((n) => n * power).find((n) => n >= rough);
}

function drawChart() {
  const box = $('tkChart');
  if (!box) return;
  const points = seriesPoints(view.data.config);
  if (points.length < 2) {
    box.innerHTML = `<p class="muted">${points.length ? `בסריקה של ${moment(points[0].at)}: ${usd(points[0].value)}. הגרף יופיע אחרי הסריקה השנייה.` : 'אין עדיין נתונים לתאריכים האלה.'}</p>`;
    return;
  }
  const W = Math.max(300, box.clientWidth), H = 220, pad = { l: 52, r: 18, t: 14, b: 28 };
  const values = points.map((p) => p.value);
  const step = niceStep(Math.max(40, Math.max(...values) - Math.min(...values)));
  const lo = Math.floor(Math.min(...values) / step) * step;
  const hi = Math.max(lo + step, Math.ceil(Math.max(...values) / step) * step);
  const times = points.map((p) => Date.parse(p.at));
  const x = (t) => pad.l + ((t - times[0]) / (times.at(-1) - times[0])) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const ticks = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step);
  const every = Math.ceil(points.length / Math.max(2, Math.floor(W / 90)));
  const last = points.length - 1;
  box.innerHTML = `<div class="tk-chart" dir="ltr">
    <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="מחיר בכל סריקה, מ־$${plain(values[0])} ל־$${plain(values[last])}">
      ${ticks.map((v) => `<line class="tk-grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/><text class="tk-axis" x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end">$${plain(v)}</text>`).join('')}
      ${points.map((p, i) => ((last - i) % every ? '' : `<text class="tk-axis" x="${x(times[i])}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === last ? 'end' : 'middle'}">${shortDay(p.at)}</text>`)).join('')}
      <line class="tk-hair" y1="${pad.t}" y2="${H - pad.b}" visibility="hidden"/>
      <polyline class="tk-line" points="${points.map((p, i) => `${x(times[i])},${y(p.value)}`).join(' ')}"/>
      ${points.map((p, i) => `<circle class="tk-dot" cx="${x(times[i])}" cy="${y(p.value)}" r="4.5"/>`).join('')}
    </svg><div class="tk-tip" hidden></div></div>
    <button type="button" class="tk-link" data-tk="table" aria-expanded="${view.showTable}">${view.showTable ? 'הסתרת הטבלה' : 'הצגה כטבלה'}</button>
    ${view.showTable ? `<table class="tk-table"><thead><tr><th>תאריך הסריקה</th><th>מחיר</th></tr></thead><tbody>${[...points].reverse().map((p) => `<tr><td>${moment(p.at)}</td><td>${usd(p.value)}</td></tr>`).join('')}</tbody></table>` : ''}`;

  const chart = box.querySelector('.tk-chart'), tip = box.querySelector('.tk-tip'), hair = box.querySelector('.tk-hair');
  chart.addEventListener('pointermove', (ev) => {
    const at = ev.clientX - chart.getBoundingClientRect().left;
    const i = times.reduce((best, t, n) => (Math.abs(x(t) - at) < Math.abs(x(times[best]) - at) ? n : best), 0);
    const left = x(times[i]);
    hair.setAttribute('x1', left); hair.setAttribute('x2', left); hair.setAttribute('visibility', 'visible');
    tip.innerHTML = `<strong>${usd(points[i].value)}</strong><span dir="rtl">${moment(points[i].at)}</span>`;
    tip.hidden = false;
    tip.style.left = `${Math.min(W - 70, Math.max(70, left))}px`;
    tip.style.top = `${Math.max(0, y(points[i].value) - 62)}px`;
  });
  chart.addEventListener('pointerleave', () => { tip.hidden = true; hair.setAttribute('visibility', 'hidden'); });
}

function airlinesSection(scan, config) {
  const rows = airlineTable(scan, previous(), config);
  if (!rows.length) return '';
  const change = (n) => {
    if (n == null) return '<span class="muted">–</span>';
    if (Math.abs(n) < 1) return '<span class="muted">ללא שינוי</span>';
    return `<span class="${n < 0 ? 'tk-down' : 'tk-up'}">${n < 0 ? 'ירד' : 'עלה'} ב־${usd(Math.abs(n))}</span>`;
  };
  return `<section class="tk-section">
    <div class="tk-section-head"><h3>השוואת חברות</h3><span class="muted">הלוך־חזור הזול ביותר לכל חברה</span></div>
    <table class="tk-table tk-airlines"><thead><tr><th>חברה</th><th>מחיר</th><th>מאז הסריקה הקודמת</th></tr></thead>
    <tbody>${rows.map(({ name, quote: q, change: c }) => `<tr><td><strong>${esc(name)}</strong><span class="muted">${shortDay(q.d)} – ${shortDay(q.r)}</span></td>
      <td><strong>${usd(q.total)}</strong>${q.bagKnown ? '' : '<span class="muted">בלי מזוודה</span>'}</td><td>${change(c)}</td></tr>`).join('')}</tbody></table>
    <button type="button" class="tk-link" data-tk="settings">עדכון עלויות המזוודה של החברות</button>
  </section>`;
}

const SCAN_STATUS = { done: 'הושלמה', failed: 'נכשלה', skipped: 'דולגה' };

function historySection(index) {
  if (!index.scans.length) return '';
  const detail = (s) => (s.status === 'skipped' ? `נשארו ${s.left ?? 'פחות'} חיפושים, דרושים ${s.needed}` : `${s.used} חיפושים${s.errors ? `, ${s.errors} נכשלו` : ''}`);
  return `<details class="tk-section tk-history"><summary>יומן הסריקות</summary>
    <ul>${index.scans.slice(0, 30).map((s) => `<li><span>${moment(s.startedAt)}</span><span class="${s.status === 'failed' ? 'tk-up' : ''}">${SCAN_STATUS[s.status]}</span><span class="muted">${detail(s)}</span></li>`).join('')}</ul></details>`;
}

function statusLine() {
  const { index, running, config, endsOn } = view.data;
  const ended = new Date().toISOString().slice(0, 10) >= endsOn;
  const parts = [];
  if (latest()) parts.push(`המחירים מהסריקה של ${moment(latest().startedAt)}`);
  if (running) parts.push(running.done < running.total ? `סריקה פועלת עכשיו: ${running.done} מתוך ${running.total}` : 'הסריקה מאמתת את המחירים הזולים');
  else if (ended) parts.push(`המעקב הסתיים ב־${day(endsOn)}, והנתונים נשמרים כאן`);
  else if (config.paused) parts.push('המעקב מושהה');
  else if (index.nextAt && Date.parse(index.nextAt) > Date.now()) parts.push(`הסריקה הבאה ב־${moment(index.nextAt)}`);
  else parts.push('סריקה תתחיל בדקות הקרובות');
  const last = index.scans[0];
  const alert = last?.status === 'failed' ? `הסריקה של ${moment(last.startedAt)} נכשלה. המחירים כאן מהסריקה שלפניה.`
    : last?.status === 'skipped' ? `הסריקה של ${moment(last.startedAt)} דולגה כי לא נשארו מספיק חיפושים החודש.` : '';
  return `<p class="tk-status" role="status">${parts.join(' · ')}</p>
    ${running ? `<div class="tk-progress"><i style="width:${Math.round((running.done / running.total) * 100)}%"></i></div>` : ''}
    ${alert ? `<p class="tk-alert">${alert}</p>` : ''}`;
}

function render() {
  const { config, index, running } = view.data;
  const scan = latest();
  const city = window.flymilyDest?.byCode?.(config.to)?.he || config.to;
  const stops = ['ישירות בלבד', 'עד עצירה אחת', 'עד 2 עצירות'][config.maxStops];
  $('tkBody').innerHTML = `
    <div class="tk-head">
      <div><h2>תל אביב – ${esc(city)}</h2>
        <p>${day(config.depart)} – ${day(config.back)}${config.flexDays ? `, גמישות של ${config.flexDays} ימים לכל צד` : ''} · ${config.adults === 1 ? 'נוסע אחד' : `${config.adults} נוסעים`} · ${stops} · המחיר כולל מזוודה</p></div>
      <div class="tk-actions">
        <button type="button" class="btn" data-tk="settings">הגדרות</button>
        <button type="button" class="btn" data-tk="scan" ${running ? 'disabled' : ''}>סריקה עכשיו</button>
      </div>
    </div>
    ${statusLine()}
    ${scan ? `${bestSection(scan, config)}${board(scan, config)}${chartSection(config)}${airlinesSection(scan, config)}`
    : `<div class="sx-empty"><strong>${running ? 'הסריקה הראשונה בעבודה' : 'עוד אין תוצאות למסלול הזה'}</strong><p>${running ? 'זה לוקח בערך שעה, ואפשר לסגור את הדף. התוצאות יופיעו כאן.' : 'כשהסריקה הראשונה תסתיים יופיעו כאן המחיר הזול, לוח התאריכים והשוואת החברות.'}</p></div>`}
    ${historySection(index)}`;
  drawChart();
}

// ---------- Settings ----------

function airlinesSeen() {
  const names = new Set(Object.keys(view.data.config.bagFees));
  const learned = new Map();
  for (const q of Object.values(latest()?.cells || {}).flat()) {
    q.airlines.forEach((a) => names.add(a));
    // What Google said about this airline's bag, offered as a hint
    if (q.bag != null && q.airlines.length === 1) learned.set(q.airlines[0], Math.round(q.bag / view.data.config.adults / (q.kind === 'rt' ? 2 : 1)));
  }
  return [...names].sort().map((name) => ({ name, fee: view.data.config.bagFees[name], hint: learned.get(name) }));
}

function openSettings() {
  const c = view.data.config;
  const city = window.flymilyDest?.byCode?.(c.to)?.he || c.to;
  const airlines = airlinesSeen();
  const options = (list, value) => list.map(([v, label]) => `<option value="${v}" ${Number(v) === value ? 'selected' : ''}>${label}</option>`).join('');
  $('tkSettingsForm').innerHTML = `
    <h2>הגדרות המעקב</h2>
    <div class="tk-fields">
      <label class="tk-wide fl-to">יעד<input id="tkTo" class="input" value="${esc(city)}" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="tkSuggest"><ul id="tkSuggest" class="fl-suggest" role="listbox" aria-label="יעדים מוצעים" hidden></ul></label>
      <label>יציאה<input name="depart" class="input" type="date" value="${c.depart}" required></label>
      <label>חזרה<input name="back" class="input" type="date" value="${c.back}" required></label>
      <label>גמישות בתאריכים<select name="flexDays" class="input">${options([[0, 'בלי'], [1, 'יום לכל צד'], [2, 'יומיים לכל צד'], [3, '3 ימים לכל צד']], c.flexDays)}</select></label>
      <label>עצירות<select name="maxStops" class="input">${options([[0, 'ישירות בלבד'], [1, 'עד עצירה אחת'], [2, 'עד 2 עצירות']], c.maxStops)}</select></label>
      <label>מבוגרים<input name="adults" class="input" type="number" min="1" max="9" value="${c.adults}" required></label>
      <label>סריקה כל (ימים)<input name="intervalDays" class="input" type="number" min="7" max="60" value="${c.intervalDays}" required></label>
      <label class="tk-wide">להציג סוכנות ישראלית כשהיא זולה מהחברה לפחות ב־(%)<input name="agencyMinSavingPct" class="input" type="number" min="1" max="90" value="${c.agencyMinSavingPct}" required></label>
    </div>
    <p id="tkCost" class="muted"></p>
    <details class="tk-fees" ${airlines.some((a) => a.fee == null) ? 'open' : ''}><summary>עלות מזוודה רשומה לפי חברה</summary>
      <p class="muted">בדולרים, לנוסע ולכיוון. 0 אם היא כלולה במחיר. שדה ריק יוצג כ״לא ידועה״.</p>
      ${airlines.length ? `<div class="tk-fee-list">${airlines.map((a) => `<label>${esc(a.name)}<input class="input" type="number" min="0" max="1000" inputmode="numeric" data-fee="${esc(a.name)}" value="${a.fee ?? ''}" placeholder="${a.hint != null ? `לפי גוגל ${a.hint}` : ''}"></label>`).join('')}</div>` : '<p class="muted">רשימת החברות תופיע אחרי הסריקה הראשונה.</p>'}
    </details>
    <label class="sx-chip"><input name="paused" type="checkbox" ${c.paused ? 'checked' : ''}> השהיית המעקב</label>
    <p id="tkSettingsError" class="tk-alert" role="alert" hidden></p>
    <div class="tk-dialog-foot"><button type="submit" class="btn primary">שמירה</button><button type="button" class="btn" data-tk="close">ביטול</button></div>`;
  window.flymilyDest?.wire($('tkTo'), $('tkSuggest'));
  showCost();
  $('tkSettings').showModal();
}

function formValues() {
  const form = $('tkSettingsForm');
  const value = (name) => form.elements[name].value;
  return {
    depart: value('depart'), back: value('back'), paused: form.elements.paused.checked,
    ...Object.fromEntries(['flexDays', 'maxStops', 'adults', 'intervalDays', 'agencyMinSavingPct'].map((n) => [n, Number(value(n))])),
    bagFees: Object.fromEntries([...form.querySelectorAll('[data-fee]')].filter((i) => i.value !== '').map((i) => [i.dataset.fee, Number(i.value)])),
  };
}

function showCost() {
  const v = formValues();
  if (!v.depart || !v.back || v.intervalDays < 1) { $('tkCost').textContent = ''; return; }
  const each = searchesPerScan(v);
  $('tkCost').textContent = `כל סריקה משתמשת ב־${each} חיפושים, כלומר כ־${Math.round((each * 30) / v.intervalDays)} בחודש מתוך 250.`;
}

const SETTINGS_ERRORS = { to: 'לא זיהינו את היעד. בחרו מהרשימה.', back: 'החזרה צריכה להיות אחרי היציאה, גם עם ימי הגמישות.' };

async function saveSettings(ev) {
  ev.preventDefault();
  const error = $('tkSettingsError');
  const typed = $('tkTo').value.trim();
  const known = window.flymilyDest?.find(typed) || (typed === view.data.config.to ? { code: typed } : null);
  const fail = (code) => { error.textContent = SETTINGS_ERRORS[code] || 'השמירה נכשלה. נסו שוב.'; error.hidden = false; };
  if (!known) { fail('to'); return; }
  const button = ev.submitter;
  if (button) button.disabled = true;
  try {
    Object.assign(view.data, await call('/tracker/settings', { method: 'POST', body: JSON.stringify({ ...formValues(), to: known.code }) }));
    view.cell = null;
    view.series = 'best';
    $('tkSettings').close();
    await load();
    render();
  } catch (e) {
    fail(e.code);
  } finally {
    if (button) button.disabled = false;
  }
}

async function scanNow() {
  const { perScan, index } = view.data;
  const left = index.quota?.left;
  if (left != null && left < perScan) { window.showToast?.(`נשארו ${left} חיפושים החודש, וסריקה צריכה ${perScan}.`); return; }
  if (!window.confirm(`הסריקה תשתמש ב־${perScan} מתוך ${left ?? 250} החיפושים שנשארו החודש. להתחיל?`)) return;
  try {
    view.data.index.nextAt = (await call('/tracker/scan', { method: 'POST', body: '{}' })).nextAt;
    render();
  } catch (e) {
    window.showToast?.(e.code === 'running' ? 'סריקה כבר פועלת.' : e.code === 'quota' ? 'לא נשארו מספיק חיפושים החודש.' : 'לא הצלחנו להתחיל סריקה. נסו שוב.');
  }
}

// Opens the flight tab with the chosen dates filled in; searching stays the person's own click
function searchCell() {
  const [kind, a, b] = view.cell.split('|');
  if (kind === 'back') { window.showToast?.('החיפוש החי יוצא מתל אביב. בחרו תאריכי הלוך־חזור.'); return; }
  const c = view.data.config;
  window.flymilyFlights?.prefill({ to: c.to, depart: a, back: b || '', adults: c.adults });
}

function onClick(ev) {
  const cell = ev.target.closest('[data-cell]');
  if (cell) {
    view.cell = view.cell === cell.dataset.cell ? null : cell.dataset.cell;
    if (view.cell?.startsWith('rt|')) { view.series = view.cell; $('tkSeries').value = view.cell; drawChart(); }
    $('tkBody').querySelectorAll('[data-cell]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cell === view.cell)));
    $('tkCell').innerHTML = cellDetail(latest(), view.data.config);
    return;
  }
  const action = ev.target.closest('[data-tk]')?.dataset.tk;
  if (action === 'settings') openSettings();
  else if (action === 'scan') scanNow();
  else if (action === 'reload') load();
  else if (action === 'search-cell') searchCell();
  else if (action === 'close') $('tkSettings').close();
  else if (action === 'table') { view.showTable = !view.showTable; drawChart(); }
}

function init() {
  $('trackerPanel').addEventListener('click', onClick);
  $('tkSettingsForm').addEventListener('submit', saveSettings);
  $('tkSettingsForm').addEventListener('input', showCost);
  $('trackerPanel').addEventListener('change', (ev) => {
    if (ev.target.id !== 'tkSeries') return;
    view.series = ev.target.value;
    drawChart();
  });
  let resizing;
  window.addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(() => view.data && !$('trackerPanel').hidden && drawChart(), 150); });
  document.addEventListener('flymily:tab', ({ detail }) => { if (detail === 'tracker') load(); else clearTimeout(view.timer); });
  // The sign-in finishes after the page loads
  window.auth?.onAuthStateChanged?.((user) => { if (user && document.body.dataset.homeTab === 'tracker') load(); });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
