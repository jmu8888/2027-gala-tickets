/**
 * 2027《华府春晚》售票后台 — Google Sheets + Apps Script (+ PayPal)
 *
 * 网页放在 GitHub Pages；座位状态和售票记录存在这个脚本绑定的 Google 表格里。
 *
 * 付款方式 Payment methods:
 *   PayPal   – 买家在网页上用 PayPal 付款；PayPal 确认收款后，订单自动改为「已付款」，座位售出，并发确认邮件。
 *              未完成付款的订单为「待付款」，座位保留 30 分钟后自动释放。
 *              （需要在 Script Properties 填入 PayPal API 密钥，见 SETUP.md；没填时，PayPal 订单按「已预订」处理，由售票组人工核对。）
 *   现金 / 支票 / 其它 – 订单为「已预订」，座位保留；买家等候售票组联系，或打电话。
 *              售票组收款后在表格里改为「已付款」；改为「已取消」则座位放回可售。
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
  SEND_EMAIL: true,
  PAYPAL_ACCOUNT: 'Ticket@cccaa.org',
  CONTACT: '余本智 202-271-2310',
  PAYPAL_HOLD_MIN: 30,                  // unpaid PayPal orders release their seats after this many minutes
  PAYPAL_ENV: 'live',                   // 'sandbox' while testing with PayPal sandbox keys
  TZ: 'America/New_York',
};
// PayPal API keys go in Project Settings → Script Properties: PAYPAL_CLIENT_ID and PAYPAL_SECRET (see SETUP.md).

const ST = { pending: '待付款', reserved: '已预订', paid: '已付款', cancelled: '已取消' };
const METHODS = ['现金 Cash', '支票 Check', 'PayPal', '其它 Other'];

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

// New columns only ever go at the end, so older rows keep lining up.
const COLS = {
  orders: ['orderNo', 'status', 'createdAt', 'name', 'email', 'phone', 'payMethod', 'seats', 'count', 'subtotal', 'discount', 'total', 'note', 'source', 'paypalOrder', 'paidAt', 'createdMs'],
  blocked: ['seat', 'reason'],
};
const HEAD = {
  orders: ['订单号 orderNo', '状态 status', '下单时间 createdAt', '姓名 name', '邮箱 email', '电话 phone', '付款方式 payMethod', '座位 seats', '张数 count', '原价 subtotal', '折扣 discount', '应付 total', '备注 note', '来源 source', 'PayPal 单号', '付款时间 paidAt', '(系统 system)'],
  blocked: ['座位 seat', '原因 reason'],
};

/* ---------------- HTTP ---------------- */

// GET                → {taken, paypalClientId, paypalEnv, contact, paypalAccount}
// GET ?order=&email= → that order, for the e-ticket view
function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    if (p.order) {
      const o = rows_('orders').find(r => r.orderNo === p.order && String(r.email).toLowerCase() === String(p.email || '').toLowerCase());
      return json_(o ? { ok: true, order: public_(o) } : { ok: false, error: '找不到订单 Order not found' });
    }
    return json_({ ok: true, taken: taken_(), paypalClientId: paypalOn_() ? prop_('PAYPAL_CLIENT_ID') : '', paypalEnv: CONFIG.PAYPAL_ENV, contact: CONFIG.CONTACT, paypalAccount: CONFIG.PAYPAL_ACCOUNT });
  } catch (err) { return json_({ ok: false, error: String(err.message || err) }); }
}

// The page posts text/plain JSON (no CORS preflight): {action, ...}
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (req.website) return json_({ ok: false, error: 'rejected' }); // bot trap field
    lock.waitLock(25000); // one change at a time: no double-booking
    expire_();
    let out;
    switch (req.action) {
      case 'order': out = order_(req); break;
      case 'ppCreate': out = ppCreate_(String(req.orderNo || ''), String(req.email || '')); break;
      case 'ppCapture': out = ppCapture_(String(req.orderNo || ''), String(req.email || ''), String(req.paypalOrder || '')); break;
      default: throw new Error('unknown action');
    }
    SpreadsheetApp.flush();
    return json_({ ok: true, ...out });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err), conflicts: err.conflicts || undefined });
  } finally { try { lock.releaseLock(); } catch (e2) {} }
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------------- core ---------------- */

/** Seats nobody else can order: seats of every order that is not cancelled or an expired PayPal attempt, plus the blocked tab. */
function taken_() {
  const out = [];
  rows_('orders').forEach(o => { if (holds_(o)) out.push(...seatList_(o.seats)); });
  rows_('blocked').forEach(b => out.push(String(b.seat).trim().toUpperCase()));
  return Array.from(new Set(out.filter(Boolean)));
}
function holds_(o) {
  const s = String(o.status);
  if (s.indexOf(ST.cancelled) >= 0) return false;
  if (s === ST.pending && isExpired_(o)) return false;
  return true;
}
function isExpired_(o) { return Number(o.createdMs) > 0 && Date.now() - Number(o.createdMs) > CONFIG.PAYPAL_HOLD_MIN * 60000; }

/** Marks unpaid PayPal orders past the hold time as cancelled. */
function expire_() {
  const sh = sheet_('orders'), v = sh.getDataRange().getValues();
  const iS = COLS.orders.indexOf('status'), iN = COLS.orders.indexOf('note');
  for (let r = 1; r < v.length; r++) {
    const o = obj_(COLS.orders, v[r]);
    if (o.status === ST.pending && isExpired_(o)) {
      sh.getRange(r + 1, iS + 1).setValue(ST.cancelled);
      sh.getRange(r + 1, iN + 1).setValue((o.note ? o.note + ' | ' : '') + 'PayPal 未在 ' + CONFIG.PAYPAL_HOLD_MIN + ' 分钟内付款，自动取消');
    }
  }
}

function order_(req) {
  const name = clean_(req.name, 80), email = clean_(req.email, 120), phone = clean_(req.phone, 40);
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('请填写姓名和有效邮箱 Name and a valid email are required');
  const method = METHODS.indexOf(req.payMethod) >= 0 ? req.payMethod : '';
  if (!method) throw new Error('请选择付款方式 Please choose how you will pay');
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
  const online = method === 'PayPal' && paypalOn_();
  const o = {
    orderNo: 'HF27-' + Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase(),
    status: online ? ST.pending : ST.reserved, createdAt: now_(), name, email, phone,
    payMethod: method, seats: seats.join(' '), count: seats.length,
    subtotal: sub, discount: disc, total: Math.round((sub - disc) * 100) / 100, note: clean_(req.note, 300), source: 'web',
    paypalOrder: '', paidAt: '', createdMs: online ? Date.now() : '',
  };
  sheet_('orders').appendRow(COLS.orders.map(k => o[k]));
  if (!online && CONFIG.SEND_EMAIL) { try { mail_(o, cat); } catch (e) { console.warn('email failed', e); } }
  return { order: public_(o) };
}

/* ---------------- PayPal ---------------- */

function ppCreate_(orderNo, email) {
  const { row, o } = find_(orderNo, email);
  if (o.status === ST.paid) return { order: public_(o) };
  if (o.status !== ST.pending) throw new Error('订单已过期或已取消，请重新选座。This booking expired; please pick seats again.');
  const pp = paypal_('post', '/v2/checkout/orders', {
    intent: 'CAPTURE',
    purchase_units: [{
      reference_id: o.orderNo, custom_id: o.orderNo,
      description: ('2027华府春晚门票 ' + o.count + ' 张 · ' + o.orderNo).slice(0, 127),
      amount: { currency_code: 'USD', value: Number(o.total).toFixed(2) },
    }],
    application_context: { brand_name: '2027华府春晚', shipping_preference: 'NO_SHIPPING', user_action: 'PAY_NOW' },
  });
  o.paypalOrder = pp.id; save_(row, o);
  return { paypalOrder: pp.id };
}

/** Captures the money on the server, checks PayPal says COMPLETED for the right amount, then sells the seats. */
function ppCapture_(orderNo, email, ppId) {
  const { row, o } = find_(orderNo, email);
  if (o.status === ST.paid) return { order: public_(o) };
  if (o.status !== ST.pending) throw new Error('订单已过期或已取消，未扣款。This booking expired; you were not charged.');
  if (!ppId || ppId !== o.paypalOrder) throw new Error('PayPal 单号不符 PayPal order mismatch');
  const res = paypal_('post', '/v2/checkout/orders/' + encodeURIComponent(ppId) + '/capture', {});
  const unit = (res.purchase_units || [])[0] || {};
  const cap = ((unit.payments || {}).captures || [])[0] || {};
  const amountOk = cap.amount && cap.amount.currency_code === 'USD' && Math.abs(Number(cap.amount.value) - Number(o.total)) < 0.005;
  if (res.status !== 'COMPLETED' || cap.status !== 'COMPLETED' || !amountOk) {
    o.note = (o.note ? o.note + ' | ' : '') + 'PayPal 状态 ' + res.status + '/' + cap.status + '，请人工核对';
    save_(row, o);
    throw new Error('PayPal 尚未确认收款，请稍后或联系售票组 ' + CONFIG.CONTACT);
  }
  o.status = ST.paid; o.paidAt = now_(); o.note = (o.note ? o.note + ' | ' : '') + 'PayPal capture ' + cap.id;
  save_(row, o);
  if (CONFIG.SEND_EMAIL) { try { mail_(o, catalog_()); } catch (e) { console.warn('email failed', e); } }
  return { order: public_(o) };
}

function paypalOn_() { return !!(prop_('PAYPAL_CLIENT_ID') && prop_('PAYPAL_SECRET')); }
function paypalBase_() { return CONFIG.PAYPAL_ENV === 'sandbox' ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com'; }
function paypalToken_() {
  const cache = CacheService.getScriptCache(), hit = cache.get('pp_token');
  if (hit) return hit;
  const res = UrlFetchApp.fetch(paypalBase_() + '/v1/oauth2/token', {
    method: 'post', muteHttpExceptions: true, payload: { grant_type: 'client_credentials' },
    headers: { Authorization: 'Basic ' + Utilities.base64Encode(prop_('PAYPAL_CLIENT_ID') + ':' + prop_('PAYPAL_SECRET')) },
  });
  const body = JSON.parse(res.getContentText() || '{}');
  if (!body.access_token) throw new Error('PayPal 登录失败，请检查密钥 PayPal auth failed');
  cache.put('pp_token', body.access_token, Math.min(21600, Math.max(60, (body.expires_in || 3000) - 300)));
  return body.access_token;
}
function paypal_(method, path, body) {
  const res = UrlFetchApp.fetch(paypalBase_() + path, {
    method, muteHttpExceptions: true, contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + paypalToken_(), Prefer: 'return=representation' },
    payload: body ? JSON.stringify(body) : undefined,
  });
  const out = JSON.parse(res.getContentText() || '{}');
  if (res.getResponseCode() >= 300) {
    const d = (out.details && out.details[0]) || {};
    throw new Error('PayPal: ' + (d.issue || out.name || res.getResponseCode()) + (d.description ? ' — ' + d.description : ''));
  }
  return out;
}

/* ---------------- email ---------------- */

function mail_(o, cat) {
  const paid = o.status === ST.paid;
  const list = seatList_(o.seats).map(s => `<li>${esc_(cat[s] ? cat[s].label : s)} — $${cat[s] ? cat[s].p : ''}</li>`).join('');
  const link = CONFIG.PAGE_URL.split('?')[0] + '?order=' + encodeURIComponent(o.orderNo) + '&email=' + encodeURIComponent(o.email);
  const acct = `购票付款 PayPal 账号 PayPal account: <b>${esc_(CONFIG.PAYPAL_ACCOUNT)}</b>`;
  const call = `其它方式付款，请等候售票组回复，或请打电话联系：${esc_(CONFIG.CONTACT)}。For other payment methods, please wait for the ticket team to contact you, or call ${esc_(CONFIG.CONTACT)}.`;
  const payText = paid
    ? `<p style="color:#1f7a4f"><b>PayPal 付款已通过，购票成功，所购座位已标为售出。Your PayPal payment went through: your tickets are confirmed and your seats are sold to you.</b></p><p><a href="${link}">查看电子票 View e-tickets</a></p>`
    : o.payMethod === 'PayPal'
      ? `<p>付款方式 Pay by: PayPal</p><p>${acct}，付款时请在备注中写订单号 ${esc_(o.orderNo)}。Put your order number in the PayPal note.</p><p>PayPal 付款通过后，我们将以电子邮件确认购票，所购座位标为售出。Once your PayPal payment goes through, we email you a ticket confirmation and your seats are marked sold.</p>`
      : `<p>付款方式 Pay by: ${esc_(o.payMethod)}</p><p>${call}</p>`;
  MailApp.sendEmail({
    to: o.email, name: '2027华府春晚售票组',
    subject: paid ? `【2027华府春晚】购票成功 Tickets confirmed ${o.orderNo}` : `【2027华府春晚】订座确认（待付款）Seats reserved ${o.orderNo}`,
    htmlBody: `<div style="font-family:sans-serif;max-width:560px">
<h2 style="color:#9b1b1f">${esc_(CONFIG.EVENT)}</h2>
<p>${esc_(o.name)}，您好！</p>
<p><b>订单号 Order: ${esc_(o.orderNo)}</b><br>${esc_(CONFIG.EVENT_LINE)}</p>
<ul>${list}</ul>
<p>合计 Total: $${Number(o.total).toFixed(2)}${Number(o.discount) ? `（含团体八折 incl. group 20% off −$${Number(o.discount).toFixed(2)}）` : ''}</p>
${payText}</div>`,
  });
}

/* ---------------- helpers ---------------- */

function public_(o) { return { orderNo: o.orderNo, status: o.status, name: o.name, payMethod: o.payMethod, seats: seatList_(o.seats), subtotal: +o.subtotal, discount: +o.discount, total: +o.total, holdMin: CONFIG.PAYPAL_HOLD_MIN }; }
function seatList_(s) { return String(s || '').toUpperCase().split(/[\s,，;；]+/).map(x => x.trim()).filter(Boolean); }
function prop_(k) { return String(PropertiesService.getScriptProperties().getProperty(k) || '').trim(); }

function find_(orderNo, email) {
  const sh = sheet_('orders'), v = sh.getDataRange().getValues();
  for (let r = 1; r < v.length; r++) if (v[r][0] === orderNo) {
    const o = obj_(COLS.orders, v[r]);
    if (String(o.email).toLowerCase() !== String(email).toLowerCase()) break;
    return { row: r + 1, o };
  }
  throw new Error('找不到订单 Order not found');
}
function save_(row, o) { sheet_('orders').getRange(row, 1, 1, COLS.orders.length).setValues([COLS.orders.map(k => o[k] === undefined ? '' : o[k])]); }

function ss_() {
  const id = CONFIG.SHEET_ID || prop_('SHEET_ID');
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
function obj_(h, r) { const o = {}; h.forEach((k, i) => { const x = r[i]; o[k] = x instanceof Date ? Utilities.formatDate(x, CONFIG.TZ, 'yyyy-MM-dd HH:mm:ss') : (x === undefined ? '' : x); }); return o; }
function clean_(s, n) { return String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').replace(/^[=+\-@]/, "'$&").trim().slice(0, n); }
function esc_(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
function now_() { return Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyy-MM-dd HH:mm:ss'); }

/* ---------------- one-time setup (safe to run again) ---------------- */

function setup() {
  let ss;
  if (CONFIG.SHEET_ID) ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  else {
    const saved = prop_('SHEET_ID');
    ss = saved ? SpreadsheetApp.openById(saved) : SpreadsheetApp.create('2027华府春晚 售票记录');
    PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());
  }
  Object.keys(COLS).forEach(name => {
    const sh = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sh.getMaxColumns() < HEAD[name].length) sh.insertColumnsAfter(sh.getMaxColumns(), HEAD[name].length - sh.getMaxColumns());
    sh.getRange(1, 1, 1, HEAD[name].length).setValues([HEAD[name]]).setFontWeight('bold').setBackground('#f6e3e0');
    sh.setFrozenRows(1);
  });
  const ord = ss.getSheetByName('orders');
  ord.getRange('B2:B').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList([ST.reserved, ST.pending, ST.paid, ST.cancelled], true).build());
  ord.getRange('J2:L').setNumberFormat('$#,##0.00');
  ord.hideColumns(COLS.orders.indexOf('createdMs') + 1);
  const sum = ss.getSheetByName('summary') || ss.insertSheet('summary', 0);
  const live = c => `SUMIF(orders!B2:B,"${ST.paid}",orders!${c}2:${c})+SUMIF(orders!B2:B,"${ST.reserved}",orders!${c}2:${c})+SUMIF(orders!B2:B,"${ST.pending}",orders!${c}2:${c})`;
  sum.clear();
  sum.getRange(1, 1, 11, 2).setValues([
    ['项目 Item', '数值 Value'],
    ['已付款座位 Seats paid', `=SUMIF(orders!B2:B,"${ST.paid}",orders!I2:I)`],
    ['已预订待收款座位 Seats reserved, not paid', `=SUMIF(orders!B2:B,"${ST.reserved}",orders!I2:I)`],
    ['PayPal 付款中 PayPal in progress', `=SUMIF(orders!B2:B,"${ST.pending}",orders!I2:I)`],
    ['已收款 Paid ($)', `=SUMIF(orders!B2:B,"${ST.paid}",orders!L2:L)`],
    ['未收款 Not yet paid ($)', `=SUMIF(orders!B2:B,"${ST.reserved}",orders!L2:L)`],
    ['PayPal 已收 Paid by PayPal ($)', `=SUMIFS(orders!L2:L,orders!B2:B,"${ST.paid}",orders!G2:G,"PayPal")`],
    ['预留座位 Blocked seats', '=COUNTA(blocked!A2:A)'],
    ['可售总数 Seats on sale', Object.keys(catalog_()).length],
    ['已占座位 Seats taken', '=' + live('I') + '+B8'],
    ['剩余 Seats left', '=B9-B10'],
  ]);
  sum.getRange('A1:B1').setFontWeight('bold'); sum.getRange('B5:B7').setNumberFormat('$#,##0.00'); sum.autoResizeColumn(1);
  ['Sheet1', '工作表1'].forEach(n => { const s = ss.getSheetByName(n); if (s && ss.getSheets().length > 1) ss.deleteSheet(s); });
  console.log('Sheet: ' + ss.getUrl());
  console.log('Seats on sale: ' + Object.keys(catalog_()).length + ' · PayPal keys set: ' + paypalOn_());
  return ss;
}

/* ---------------- PayPal key check: pick checkPaypal in the editor and click Run, then read the log ---------------- */
function checkPaypal() {
  const id = prop_('PAYPAL_CLIENT_ID'), secret = prop_('PAYPAL_SECRET');
  console.log('PAYPAL_CLIENT_ID: ' + (id ? id.slice(0, 6) + '…' + id.slice(-4) + ' (' + id.length + ' chars)' : 'MISSING'));
  console.log('PAYPAL_SECRET: ' + (secret ? 'set (' + secret.length + ' chars)' : 'MISSING'));
  console.log('CONFIG.PAYPAL_ENV: ' + CONFIG.PAYPAL_ENV);
  if (!id || !secret) return;
  [['live', 'https://api-m.paypal.com'], ['sandbox', 'https://api-m.sandbox.paypal.com']].forEach(([env, base]) => {
    const res = UrlFetchApp.fetch(base + '/v1/oauth2/token', {
      method: 'post', muteHttpExceptions: true, payload: { grant_type: 'client_credentials' },
      headers: { Authorization: 'Basic ' + Utilities.base64Encode(id + ':' + secret) },
    });
    const ok = res.getResponseCode() === 200;
    console.log(env.toUpperCase() + ': ' + (ok ? 'OK — the Client ID and Secret are valid ' + env + ' keys' : 'rejected (' + res.getResponseCode() + ')'));
  });
  const sdk = UrlFetchApp.fetch('https://www.paypal.com/sdk/js?client-id=' + encodeURIComponent(id), { muteHttpExceptions: true });
  console.log('Web page PayPal button: ' + (sdk.getResponseCode() === 200 ? 'loads OK' : 'PayPal refused this Client ID (' + sdk.getResponseCode() + '): ' + sdk.getContentText().slice(0, 200)));
}
