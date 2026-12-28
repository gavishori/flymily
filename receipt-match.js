// Which expense a photographed receipt belongs to, and that expense with the receipt written into it.
// No DOM and no network here, so the tests run it as is. The screen is in receipts.js.

import { RECEIPT_HEADING, receiptDay, receiptHtml, receiptPlain } from './receipt-text.js?v=trip-20261228-1';
import { PLACE_GUESS_HEADING, PLACE_HEADING } from './place-text.js?v=trip-20261222-1';

const HOUR = 36e5;
const MINUTE = 6e4;

// ---------- When and where the photo was taken, from the picture file itself ----------

// { local: "2026-12-14T08:21:35", offset: "-08:00" or "", lat, lng }, each only when the file has it
export function readExif(buffer) {
  try { return exif(new DataView(buffer)); } catch { return {}; }
}

function exif(view) {
  if (view.getUint16(0) !== 0xffd8) return {};
  let at = 2;
  while (at + 4 < view.byteLength) {
    const marker = view.getUint16(at), size = view.getUint16(at + 2);
    if (marker === 0xffe1 && view.getUint32(at + 4) === 0x45786966) return tiff(view, at + 10);
    if (marker === 0xffda || (marker & 0xff00) !== 0xff00) break;
    at += 2 + size;
  }
  return {};
}

function tiff(view, base) {
  const little = view.getUint16(base) === 0x4949;
  const u16 = (o) => view.getUint16(base + o, little), u32 = (o) => view.getUint32(base + o, little);
  const table = (start) => {
    const tags = new Map();
    if (start) for (let i = 0, n = u16(start); i < n; i++) tags.set(u16(start + 2 + i * 12), start + 2 + i * 12);
    return tags;
  };
  const text = (entry) => {
    if (entry == null) return '';
    const count = u32(entry + 4), from = count > 4 ? u32(entry + 8) : entry + 8;
    return Array.from({ length: count }, (_, i) => String.fromCharCode(view.getUint8(base + from + i))).join('').replace(/\0.*$/, '').trim();
  };
  const degrees = (entry) => {
    const from = u32(entry + 8);
    const [d, m, s] = [0, 8, 16].map((o) => u32(from + o) / (u32(from + o + 4) || 1));
    return d + m / 60 + s / 3600;
  };
  const main = table(u32(4));
  const details = main.has(0x8769) ? table(u32(main.get(0x8769) + 8)) : new Map();
  const gps = main.has(0x8825) ? table(u32(main.get(0x8825) + 8)) : new Map();
  const out = {};
  const taken = /^(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)/.exec(text(details.get(0x9003)));
  if (taken) out.local = `${taken[1]}-${taken[2]}-${taken[3]}T${taken[4]}`;
  const offset = text(details.get(0x9011)) || text(details.get(0x9010));
  if (/^[+-]\d\d:\d\d$/.test(offset)) out.offset = offset;
  if (gps.has(2) && gps.has(4)) {
    const lat = degrees(gps.get(2)) * (text(gps.get(1)) === 'S' ? -1 : 1);
    const lng = degrees(gps.get(4)) * (text(gps.get(3)) === 'W' ? -1 : 1);
    if (Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng)) Object.assign(out, { lat, lng });
  }
  return out;
}

// ---------- The match ----------

// A receipt prints the shop's clock without a time zone. The photo's zone says which moment it was.
// { from, to, near }: the purchase was between from and to, most likely at near. null when nothing tells.
export function purchaseTime(r, shot, trip) {
  const day = receiptDay(r.date, trip);
  const zone = shot.offset || '';
  if (day && r.time) {
    const wall = Date.parse(`${day}T${r.time}:00Z`);
    if (zone) {
      const near = Date.parse(`${day}T${r.time}:00${zone}`);
      return { near, from: near - 2 * HOUR, to: near + 2 * HOUR, exact: true };
    }
    // Any zone on earth
    return { near: wall, from: wall - 14 * HOUR, to: wall + 12 * HOUR, exact: false };
  }
  if (day) {
    const wall = Date.parse(`${day}T12:00:00Z`);
    return { near: wall, from: wall - 26 * HOUR, to: wall + 26 * HOUR, exact: false };
  }
  if (shot.local) {
    // Only the photo's own time: receipts are often photographed later, never earlier
    const taken = Date.parse(shot.local + (zone || 'Z'));
    const slack = zone ? 10 * MINUTE : 14 * HOUR;
    return { near: taken, from: taken - 72 * HOUR, to: taken + slack, exact: false, taken: !!zone };
  }
  return null;
}

export const hasReceipt = (e) => String(e?.desc || '').includes(RECEIPT_HEADING);
const momentOf = (e) => new Date(e.dateIso || e.createdAt).getTime();

// { id, why: 'amount' | 'time' }, { already: id } when that purchase has its receipt, or null
export function matchReceipt(r, shot, trip, today) {
  const when = purchaseTime(r, shot, { start: trip.start, end: trip.end, today });
  if (!when || r.total == null) return null;
  const all = Object.entries(trip.expenses || {})
    .map(([id, e]) => ({ id, e, amount: Number(e?.amount), away: Math.abs(momentOf(e) - when.near), at: momentOf(e) }))
    .filter((c) => Number.isFinite(c.at) && c.at >= when.from && c.at <= when.to && c.amount >= 0)
    .filter((c) => !r.currency || !c.e.currency || c.e.currency === r.currency || c.e.currency === 'local')
    .sort((a, b) => a.away - b.away);
  const same = all.filter((c) => Math.abs(c.amount - r.total) < 0.015);
  const free = same.find((c) => !hasReceipt(c.e));
  if (free) return { id: free.id, why: 'amount' };
  if (same.length) return { already: same[0].id };
  // Not the same amount: a tip added by hand, or a gas station whose alert names no amount. The minute decides,
  // and only when a single purchase fits.
  const minute = when.exact || when.taken;
  const close = minute ? all.filter((c) => c.away <= 20 * MINUTE && (c.amount === 0
    || (Math.max(c.amount, r.total) <= Math.min(c.amount, r.total) * 1.35 && /מסעדות/.test(c.e.category || '')))) : [];
  if (close.length !== 1) return null;
  return hasReceipt(close[0].e) ? { already: close[0].id } : { id: close[0].id, why: 'time' };
}

// ---------- The expense with the receipt in it ----------

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const OLD_ADDRESS = `(?:${PLACE_HEADING}|${PLACE_GUESS_HEADING}|טלפון)`;

// The fields to write. Everything the owner wrote stays; an address that was only looked up gives way to the
// printed one, and an amount is filled in only where there was none.
export function withReceipt(e, r) {
  let desc = String(e.desc || '').trim();
  let html = String(e.descHtml || '') || (desc ? `<div>${esc(desc).replace(/\n/g, '<br>')}</div>` : '');
  if (r.address && html.includes('class="auto-place"')) {
    desc = desc.split('\n').filter((l) => !new RegExp(`^${OLD_ADDRESS}: `).test(l.trim())).join('\n');
    html = html.replace(new RegExp(`<div>${OLD_ADDRESS}: <bdi>[^<]*</bdi></div>\\n?`, 'g'), '');
  }
  const out = {
    desc: [desc, receiptPlain(r)].filter(Boolean).join('\n'),
    descHtml: [html, receiptHtml(r)].filter(Boolean).join('\n'),
  };
  if (!(Number(e.amount) > 0) && r.total > 0) out.amount = r.total;
  return out;
}

// A place chosen or saved by the owner stays. One that is missing or only guessed is replaced.
export const placeOpen = (e) => e.lat == null || e.lat === '' || !!e.placeGuess;
