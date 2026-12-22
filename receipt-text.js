// A scanned receipt as text: what goes into the expense's description, and which day it is from.
// No DOM here, so the tests run it as is.

export const RECEIPT_HEADING = 'פירוט קבלה';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (n) => n.toFixed(2);

// One line per item. The line breaks between the divs keep the plain-text copy (search, Excel, Word) readable.
export function receiptHtml(r) {
  const line = (name, price, qty = 1) => `<div><bdi>${esc(name)}</bdi>${qty !== 1 ? ` ×${qty}` : ''} – <bdi>${money(price)}</bdi></div>`;
  return `<div class="rcpt">${[
    `<div><b>${RECEIPT_HEADING}${r.store ? `: <bdi>${esc(r.store)}</bdi>` : ''}</b></div>`,
    ...(r.address ? [`<div>כתובת: <bdi>${esc(r.address)}</bdi></div>`] : []),
    ...r.items.map((i) => line(i.name, i.price, i.qty)),
    ...r.extras.map((e) => line(e.name, e.price)),
    ...(r.total != null ? [`<div><b>סה״כ – <bdi>${money(r.total)}</bdi></b></div>`] : []),
  ].join('\n')}</div>`;
}

// 06/02/27 can be read three ways. The trip's dates decide; when they can't, the date is left alone.
export function receiptDay(printed, { start, end, today }) {
  const parts = String(printed || '').match(/\d+/g);
  if (parts?.length !== 3) return '';
  const [a, b, c] = parts;
  const orders = a.length === 4 ? [[a, b, c]] : [[c, b, a], [c, a, b], [a, b, c]];
  const days = new Set();
  for (const [y, m, d] of orders) {
    const year = y.length === 4 ? Number(y) : y.length === 2 ? 2000 + Number(y) : 0;
    const date = new Date(Date.UTC(year, m - 1, d));
    if (year && date.getUTCMonth() === m - 1 && date.getUTCDate() === Number(d)) days.add(date.toISOString().slice(0, 10));
  }
  const possible = [...days].filter((day) => day <= today && (!start || day >= start) && (!end || day <= end));
  return possible.length === 1 ? possible[0] : possible.includes(today) ? today : '';
}
