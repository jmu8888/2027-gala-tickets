/**
 * 2027《华府春晚》售票后台 — Google Sheets + Apps Script
 *
 * 网页放在 GitHub Pages；座位状态和售票记录存在这个脚本绑定的 Google 表格里。
 * 网页不收款：每张订单记为「已预订」，票务组收款后在表格里改为「已付款」；
 * 改为「已取消」的订单，座位自动放回可售。
 * 部署步骤见 SETUP.md。
 *
 * Tabs created by setup():
 *   orders  – one row per order. Seats in every order that is not 已取消 are taken.
 *             You can also type rows here by hand for box-office, cast or sponsor sales.
 *   blocked – extra seats to take off sale (sponsor or cast blocks). One seat id per row, e.g. "H-20".
 *   summary – live totals (formulas)
 */

const CONFIG = {
  SHEET_ID: '',  // leave blank: setup() creates a new Sheet and remembers it
  PAGE_URL: 'https://jmu8888.github.io/2027-gala-tickets/',
  EVENT: '2027《华府春晚》 2027 Washington Chinese New Year Gala',
  EVENT_LINE: '2027年2月7日（周日）18:30 开演 Show 6:30 PM · GMU Center for the Arts Concert Hall · 4373 Mason Pond Dr, Fairfax, VA',
  MAX_SEATS: 20,
  GROUP_MIN: 10, GROUP_DISCOUNT: 0.20,  // 10+ seats: 20% off
  SEND_EMAIL: true,                     // email the buyer a confirmation
  PAY_NOTE: '票务组会与您联系收款事宜。The ticket team will contact you about payment.',
  TZ: 'America/New_York',
};
const ST = { reserved: '已预订', paid: '已付款', cancelled: '已取消' };

/* ------------ seat layout: keep in sync with index.html ------------ */
const ORCH = [['A',[[1,4,30],[5,20,50],[21,24,30]]],['B',[[1,5,30],[6,21,50],[22,26,30]]],['C',[[1,5,30],[6,21,50],[22,26,30]]],
['D',[[1,6,30],[7,24,100],[25,30,30]]],['E',[[1,9,30],[10,28,100],[29,37,30]],'guest'],['F',[[1,9,30],[10,29,100],[30,38,30]]],
['G',[[1,9,30],[10,28,100],[29,37,30]],'wc'],['H',[[1,12,30],[13,32,100],[33,44,30]]],['J',[[1,12,25],[13,33,50],[34,45,25]]],
['K',[[1,13,25],[14,35,50],[36,48,25]]],['L',[[1,14,25],[15,37,30],[38,51,25]]],['M',[[1,12,25],[13,36,30],[37,47,25]]],
['N',[[1,12,25],[13,37,30],[38,49,25]]],['P',[[1,16,25],[17,40,25],[41,56,25]]],['Q',[[1,16,25],[17,42,25],[43,59,25]]],
['R',[[1,17,25],[18,43,25],[44,60,25]]]];
const UP = [['AA',[[1,14,25],[15,42,30],[43,56,25]]],['BB',[[1,14,25],[15,42,30],[43,56,25]]],['CC',[[1,13,25],[14,41,30],[42,54,25]]],
['DD',[[1,15,25],[16,43,30],[44,58,25]]],['EE',[[1,60,25]]],['FF',[[1,58,25]]],['GG',[[1,58,25]]],['HH',[[1,60,25]]],['JJ',[[1,58,25]]]];

/** id → {p: price, label}; only seats that are on sale (row E guests excluded). */
function catalog_() {
  const c = {};
  ORCH.forEach(([r, segs, flag]) => {
    if (flag === 'guest') return;
    segs.forEach(([a, b, p]) => { for (let n = a; n <= b; n++) c[r + '-' + n] = { p, label: `第一层 Orchestra ${r}排 ${n}号` }; });
    if (flag === 'wc') [101, 102, 138, 139].forEach(n => c[r + '-' + n] = { p: 30, label: `第一层 Orchestra ${r}排 轮椅位 Wheelchair ${n}` });
  });
  UP.forEach(([r, segs]) => segs.forEach(([a, b, p]) => { for (let n = a; n <= b; n++) c[r + '-' + n] = { p, label: `楼座 Upper ${r}排 ${n}号` }; }));
  return c;
}

const COLS = {
  orders: ['orderNo', 'status', 'createdAt', 'name', 'email', 'phone', 'payMethod', 'seats', 'count', 'subtotal', 'discount', 'total', 'note', 'source'],
  blocked: ['seat', 'reason'],
};
const HEAD = {
  orders: ['订单号 orderNo', '状态 status', '下单时间 createdAt', '姓名 name', '邮箱 email', '电话 phone', '付款方式 payMethod', '座位 seats', '张数 count', '原价 subtotal', '折扣 discount', '应付 total', '备注 note', '来源 source'],
  blocked: ['座位 seat', '原因 reason'],
};

/* ---------------- HTTP ---------------- */

// GET            → {taken:[seat ids]}
// GET ?order=&email= → that order, for the e-ticket view
function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    if (p.order) {
      const o = rows_('orders').find(r => r.orderNo === p.order && String(r.email).toLowerCase() === String(p.email || '').toLowerCase());
      return json_(o ? { ok: true, order: public_(o) } : { ok: false, error: '找不到订单 Order not found' });
    }
    return json_({ ok: true, taken: taken_() });
  } catch (err) { return json_({ ok: false, error: String(err.message || err) }); }
}

// The page posts text/plain JSON (no CORS preflight): {action:'order', seats, name, email, phone, payMethod, note}
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (req.website) return json_({ ok: false, error: 'rejected' }); // bot trap field
    if (req.action !== 'order') throw new Error('unknown action');
    lock.waitLock(25000); // one order at a time: no double-booking
    const out = order_(req);
    SpreadsheetApp.flush();
    return json_({ ok: true, ...out });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err), conflicts: err.conflicts || undefined });
  } finally { try { lock.releaseLock(); } catch (e2) {} }
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------------- core ---------------- */

/** Seats nobody else can order: seats of every non-cancelled order, plus the blocked tab. */
function taken_() {
  const out = [];
  rows_('orders').forEach(o => { if (String(o.status).indexOf(ST.cancelled) < 0) out.push(...seatList_(o.seats)); });
  rows_('blocked').forEach(b => out.push(String(b.seat).trim().toUpperCase()));
  return Array.from(new Set(out.filter(Boolean)));
}

function order_(req) {
  const name = clean_(req.name, 80), email = clean_(req.email, 120), phone = clean_(req.phone, 40);
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('请填写姓名和有效邮箱 Name and a valid email are required');
  const cat = catalog_();
  const seats = Array.from(new Set((req.seats || []).map(s => String(s).toUpperCase())));
  if (!seats.length) throw new Error('请先选座 Pick at least one seat');
  if (seats.length > CONFIG.MAX_SEATS) throw new Error('每单最多 ' + CONFIG.MAX_SEATS + ' 张 Max ' + CONFIG.MAX_SEATS + ' seats per order');
  const bad = seats.filter(s => !cat[s]);
  if (bad.length) throw Object.assign(new Error('这些座位不出售 Not for sale'), { conflicts: bad });
  const taken = new Set(taken_());
  const conflicts = seats.filter(s => taken.has(s));
  if (conflicts.length) throw Object.assign(new Error('座位刚被别人订走 Some seats were just taken'), { conflicts });

  const sub = seats.reduce((a, s) => a + cat[s].p, 0);
  const disc = seats.length >= CONFIG.GROUP_MIN ? Math.round(sub * CONFIG.GROUP_DISCOUNT * 100) / 100 : 0;
  const o = {
    orderNo: 'HF27-' + Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase(),
    status: ST.reserved, createdAt: now_(), name, email, phone,
    payMethod: clean_(req.payMethod, 30), seats: seats.join(' '), count: seats.length,
    subtotal: sub, discount: disc, total: sub - disc, note: clean_(req.note, 300), source: 'web',
  };
  sheet_('orders').appendRow(COLS.orders.map(k => o[k]));
  if (CONFIG.SEND_EMAIL) { try { mail_(o, cat); } catch (e) { console.warn('email failed', e); } }
  return { order: public_(o) };
}

/* ---------------- email ---------------- */

function mail_(o, cat) {
  const list = seatList_(o.seats).map(s => `<li>${esc_(cat[s] ? cat[s].label : s)} — $${cat[s] ? cat[s].p : ''}</li>`).join('');
  const link = CONFIG.PAGE_URL.split('?')[0] + '?order=' + encodeURIComponent(o.orderNo) + '&email=' + encodeURIComponent(o.email);
  MailApp.sendEmail({
    to: o.email, name: '2027华府春晚票务组',
    subject: `【2027华府春晚】订票确认 Booking ${o.orderNo}`,
    htmlBody: `<div style="font-family:sans-serif;max-width:560px">
<h2 style="color:#9b1b1f">${esc_(CONFIG.EVENT)}</h2>
<p>${esc_(o.name)}，您好！您的座位已预订。Your seats are booked.</p>
<p><b>订单号 Order: ${esc_(o.orderNo)}</b><br>${esc_(CONFIG.EVENT_LINE)}</p>
<ul>${list}</ul>
<p>合计 Total: $${Number(o.total).toFixed(2)}${o.discount ? `（含团体八折 incl. group 20% off −$${Number(o.discount).toFixed(2)}）` : ''}</p>
<p>${esc_(CONFIG.PAY_NOTE)}</p>
<p><a href="${link}">查看电子票 View e-tickets</a></p></div>`,
  });
}

/* ---------------- helpers ---------------- */

function public_(o) { return { orderNo: o.orderNo, status: o.status, name: o.name, seats: seatList_(o.seats), subtotal: +o.subtotal, discount: +o.discount, total: +o.total }; }
function seatList_(s) { return String(s || '').toUpperCase().split(/[\s,，;；]+/).map(x => x.trim()).filter(Boolean); }

function ss_() {
  const id = CONFIG.SHEET_ID || PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  const active = SpreadsheetApp.getActive(); // script made from inside a Sheet (Extensions → Apps Script)
  if (active && active.getSheetByName('orders')) return active;
  return setup(); // first run: create the Sheet automatically
}
function sheet_(name) {
  const sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('missing tab ' + name + ' — run setup()');
  return sh;
}
function rows_(name) {
  const v = sheet_(name).getDataRange().getValues();
  v.shift();
  return v.filter(r => r[0] !== '').map(r => obj_(COLS[name], r));
}
function obj_(h, r) { const o = {}; h.forEach((k, i) => o[k] = r[i] instanceof Date ? Utilities.formatDate(r[i], CONFIG.TZ, 'yyyy-MM-dd HH:mm') : r[i]); return o; }
function clean_(s, n) { return String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').replace(/^[=+\-@]/, "'$&").trim().slice(0, n); }
function esc_(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
function now_() { return Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyy-MM-dd HH:mm:ss'); }

/* ---------------- one-time setup ---------------- */

function setup() {
  let ss;
  if (CONFIG.SHEET_ID) ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  else {
    const saved = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
    ss = saved ? SpreadsheetApp.openById(saved) : SpreadsheetApp.create('2027华府春晚 售票记录');
    PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());
  }
  Object.keys(COLS).forEach(name => {
    const sh = ss.getSheetByName(name) || ss.insertSheet(name);
    sh.getRange(1, 1, 1, HEAD[name].length).setValues([HEAD[name]]).setFontWeight('bold').setBackground('#f6e3e0');
    sh.setFrozenRows(1);
  });
  const ord = ss.getSheetByName('orders');
  ord.getRange('B2:B').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList([ST.reserved, ST.paid, ST.cancelled], true).build());
  ord.getRange('J2:L').setNumberFormat('$#,##0.00');
  const sum = ss.getSheetByName('summary') || ss.insertSheet('summary', 0);
  sum.getRange(1, 1, 9, 2).setValues([
    ['项目 Item', '数值 Value'],
    ['有效订单 Active orders', `=COUNTIF(orders!B2:B,"${ST.reserved}")+COUNTIF(orders!B2:B,"${ST.paid}")`],
    ['已售座位 Seats sold', `=SUMIF(orders!B2:B,"${ST.reserved}",orders!I2:I)+SUMIF(orders!B2:B,"${ST.paid}",orders!I2:I)`],
    ['应收票款 Amount due (all active)', `=SUMIF(orders!B2:B,"${ST.reserved}",orders!L2:L)+SUMIF(orders!B2:B,"${ST.paid}",orders!L2:L)`],
    ['已收款 Paid', `=SUMIF(orders!B2:B,"${ST.paid}",orders!L2:L)`],
    ['未收款 Not yet paid', `=SUMIF(orders!B2:B,"${ST.reserved}",orders!L2:L)`],
    ['预留座位 Blocked seats', '=COUNTA(blocked!A2:A)'],
    ['可售总数 Seats on sale', Object.keys(catalog_()).length],
    ['剩余 Seats left', '=B8-B3-B7'],
  ]);
  sum.getRange('A1:B1').setFontWeight('bold'); sum.getRange('B4:B6').setNumberFormat('$#,##0.00'); sum.autoResizeColumn(1);
  ['Sheet1', '工作表1'].forEach(n => { const s = ss.getSheetByName(n); if (s && ss.getSheets().length > 1) ss.deleteSheet(s); });
  console.log('Sheet: ' + ss.getUrl());
  console.log('Seats on sale: ' + Object.keys(catalog_()).length);
  return ss;
}
