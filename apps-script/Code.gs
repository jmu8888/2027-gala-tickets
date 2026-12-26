/**
 * 2027《华府春晚》售票后台 — Google Sheets + Apps Script
 *
 * 网页放在 GitHub Pages；座位状态和售票记录存在这个脚本绑定的 Google 表格里。
 * 网页上不做在线支付。流程：
 *   1. 买家在网页选座、填信息、选付款方式（现金 / 支票 / PayPal 转账 / 其它），提交后订单为「已预订」，
 *      座位一直保留到售票组收款或取消订单（不自动释放），买家收到订座确认邮件（含付款方式、订单号）。
 *   2. 现金 / 支票 / PayPal 转账（到 Ticket@cccaa.org，备注订单号）/ 其它：售票组核对收款后，把「状态」改为「已付款」：座位售出，系统自动发「取票通知」邮件（含座位号）。
 *   3. 未付款的订座不会自动释放（HOLD_HOURS = 0）。观众不要了，由售票组「取消订单」，座位放回可售。
 *      以前自动过期的订单：可在管理网页「恢复订座」（座位已被别人订走会提示），再收款出票；
 *      直接改「已付款」时如座位已被别人订走，取票通知不会发出并标红，由售票组退款或换座。
 *   4. 改为「已取消」：座位放回可售。
 *
 * Tabs created by setup():
 *   orders  – one row per order. Seats of 已付款 orders, and of 已预订 orders still inside their hold, are taken.
 *             You can also type rows here by hand for box-office, cast or sponsor sales (status 已付款).
 *   blocked – extra seats to take off sale (sponsor or cast blocks). One seat id per row, e.g. "H-20".
 *   summary – live totals (formulas)
 */

const CONFIG = {
  SHEET_ID: '',  // leave blank: setup() creates a new Sheet and remembers it
  PAGE_URL: 'https://jmu8888.github.io/2027-gala-tickets/',
  EVENT: '2027《华府春晚》 2027 Washington Chinese New Year Gala',
  EVENT_LINE: '2027年2月7日（周日）18:30 开演 Show 6:30 PM · GMU Center for the Arts Concert Hall · 4373 Mason Pond Dr, Fairfax, VA',
  MAX_SEATS: 20,                        // limit for public web orders only; staff orders have no limit
  GROUP_MIN: 10, GROUP_DISCOUNT: 0.20,  // 10+ seats: 20% off
  HOLD_HOURS: 0,                        // 0 = unpaid bookings keep their seats until staff cancel them; a number = auto-release after that many hours
  PAYPAL_ACCOUNT: 'Ticket@cccaa.org',
  CONTACT: '余本智 202-271-2310（benzhiyu@gmail.com）、何洁 240-888-5178、胡荣华 703-568-1388',
  PICKUP: '演出当天（2027年2月7日）下午 4:30 开始取票，地点在剧场前厅。请凭此邮件或订单号取票。Ticket pickup opens at 4:30 PM on show day (Feb 7, 2027) in the theater lobby. Bring this email or your order number.',
  SEND_EMAIL: true,
  TZ: 'America/New_York',
};

const ST = { reserved: '已预订', paid: '已付款', cancelled: '已取消', expired: '已过期', pending: '待付款' /* old rows */ };
const METHODS = ['现金 Cash', '支票 Check', 'PayPal 转账 PayPal transfer', '其它 Other'];
const isPayPal_ = m => String(m).indexOf('PayPal') === 0;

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

// New columns only ever go at the end, so existing rows keep lining up.
const COLS = {
  orders: ['orderNo', 'status', 'createdAt', 'name', 'email', 'phone', 'payMethod', 'seats', 'count', 'subtotal', 'discount', 'total', 'note', 'source', 'paypalTxn', 'paidAt', 'createdMs', 'holdUntil', 'notifiedAt'],
  blocked: ['seat', 'reason', 'by', 'at'],
  staff: ['user', 'password', 'name', 'active'],
  board: ['at', 'by', 'text'],
};
const HEAD = {
  orders: ['订单号 orderNo', '状态 status', '下单时间 createdAt', '姓名 name', '邮箱 email', '电话 phone', '付款方式 payMethod', '座位 seats', '张数 count', '原价 subtotal', '折扣 discount', '应付 total', '备注 note', '来源 source', 'PayPal 交易号（可填）txn', '付款时间 paidAt', '(系统 system)', '保留至 holdUntil', '取票通知 notifiedAt'],
  blocked: ['座位 seat', '原因 reason', '设置人 by', '时间 at'],
  staff: ['账号 user', '密码 password', '姓名 name', '启用 active (是/否)'],
  board: ['时间 at', '留言人 by', '内容 text'],
};
const C = name => COLS.orders.indexOf(name) + 1; // 1-based column number in orders

/* ---------------- HTTP ---------------- */

// GET                → {taken, sold, contact, paypalAccount, holdHours, methods}
// GET ?order=&email= → that order
function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    if (p.order) {
      const o = rows_('orders').find(r => r.orderNo === p.order && String(r.email).toLowerCase() === String(p.email || '').toLowerCase());
      return json_(o ? { ok: true, order: public_(o) } : { ok: false, error: '找不到订单 Order not found' });
    }
    const t = seatStatus_();
    return json_({ ok: true, taken: t.taken, sold: t.sold, contact: CONFIG.CONTACT, paypalAccount: CONFIG.PAYPAL_ACCOUNT, holdHours: CONFIG.HOLD_HOURS, methods: METHODS });
  } catch (err) { return json_({ ok: false, error: String(err.message || err) }); }
}

// The page posts text/plain JSON (no CORS preflight): {action:'order', seats, name, email, phone, payMethod, note}
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (req.website) return json_({ ok: false, error: 'rejected' }); // bot trap field
    lock.waitLock(25000); // one change at a time: no double-booking
    let out;
    if (req.action === 'order') out = order_(req, session_(String(req.token || ''))); // staff only: OnlineTicket.html after login
    else if (String(req.action).indexOf('admin') === 0) out = admin_(req);
    else throw new Error('unknown action');
    SpreadsheetApp.flush();
    return json_({ ok: true, ...out });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err), conflicts: err.conflicts || undefined, relogin: err.relogin || undefined });
  } finally { try { lock.releaseLock(); } catch (e2) {} }
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------------- seat status ---------------- */

/** Does this order hold its seats right now? */
function holds_(o, now) {
  const s = String(o.status).trim();
  if (s === ST.paid) return true;
  if (s === ST.reserved || s === ST.pending) {
    const until = holdMs_(o);
    return !CONFIG.HOLD_HOURS || !until || until > (now || Date.now()); // no auto-release, or rows without a hold time, keep their seats
  }
  return false; // 已取消, 已过期
}
function holdMs_(o) { const v = o.holdUntil; if (v instanceof Date) return v.getTime(); const n = Date.parse(v); return isNaN(n) ? 0 : n; }

function seatStatus_() {
  const sold = [], held = [], now = Date.now();
  rows_('orders').forEach(o => {
    if (!holds_(o, now)) return;
    (String(o.status).trim() === ST.paid ? sold : held).push(...seatList_(o.seats));
  });
  rows_('blocked').forEach(b => sold.push(String(b.seat).trim().toUpperCase()));
  const s = Array.from(new Set(sold.filter(Boolean)));
  return { sold: s, taken: Array.from(new Set(s.concat(held.filter(Boolean)))) };
}

/* ---------------- booking ---------------- */

function order_(req, me) {
  const name = clean_(req.name, 80), email = clean_(req.email, 120), phone = clean_(req.phone, 40);
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('请填写姓名和有效邮箱 Name and a valid email are required');
  const method = METHODS.indexOf(req.payMethod) >= 0 ? req.payMethod : '';
  if (!method) throw new Error('请选择付款方式 Please choose how you will pay');
  const cat = catalog_();
  const seats = Array.from(new Set((req.seats || []).map(s => String(s).toUpperCase())));
  if (!seats.length) throw new Error('请先选座 Pick at least one seat');
  if (!me && seats.length > CONFIG.MAX_SEATS) throw new Error('每单最多 ' + CONFIG.MAX_SEATS + ' 张 Max ' + CONFIG.MAX_SEATS + ' seats per order');
  const bad = seats.filter(s => !cat[s]);
  if (bad.length) throw Object.assign(new Error('这些座位不出售 Not for sale'), { conflicts: bad });
  const taken = new Set(seatStatus_().taken);
  const conflicts = seats.filter(s => taken.has(s));
  if (conflicts.length) throw Object.assign(new Error('座位刚被别人订走 Some seats were just taken'), { conflicts });

  const sub = seats.reduce((a, s) => a + cat[s].p, 0);
  const disc = seats.length >= CONFIG.GROUP_MIN ? Math.round(sub * CONFIG.GROUP_DISCOUNT * 100) / 100 : 0;
  const now = new Date();
  const o = {
    orderNo: 'HF27-' + Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase(),
    status: ST.reserved, createdAt: fmt_(now), name, email, phone,
    payMethod: method, seats: seats.join(' '), count: seats.length,
    subtotal: sub, discount: disc, total: Math.round((sub - disc) * 100) / 100, note: (me ? fmt_(new Date()) + ' 售票组订座 by ' + me.name + (req.note ? '：' : '') : '') + clean_(req.note, 300), source: me ? 'staff' : 'web',
    paypalTxn: '', paidAt: '', createdMs: now.getTime(),
    holdUntil: CONFIG.HOLD_HOURS ? new Date(now.getTime() + CONFIG.HOLD_HOURS * 3600000) : '', notifiedAt: '',
  };
  const sh = sheet_('orders');
  sh.appendRow(COLS.orders.map(k => o[k]));
  sh.getRange(sh.getLastRow(), C('holdUntil')).setNumberFormat('yyyy-mm-dd hh:mm');
  if (CONFIG.SEND_EMAIL) { try { mailBooked_(o, cat); } catch (e) { console.warn('email failed', e); } }
  return { order: public_(o) };
}

/* ---------------- staff side: triggers and menu ---------------- */

/** Every 10 minutes (set up by setup()): expire unpaid bookings, send any pickup notices not yet sent. */
function sweep() {
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    expire_(); notifyPaid_();
  } finally { lock.releaseLock(); }
}

/** Installable on-edit trigger on the Sheet: a status changed to 已付款 sends the pickup notice right away. */
function onSheetEdit(e) {
  try {
    if (!e || !e.range || e.range.getSheet().getName() !== 'orders') return;
    const c1 = e.range.getColumn(), c2 = c1 + e.range.getNumColumns() - 1;
    if (C('status') < c1 || C('status') > c2) return;
    withLock_(notifyPaid_);
  } catch (err) { console.warn(err); }
}

function onSheetOpen() {
  const m = SpreadsheetApp.getUi().createMenu('售票 Tickets')
    .addItem('立即发送取票通知（已付款）Send pickup emails now', 'menuNotify');
  if (CONFIG.HOLD_HOURS) m.addItem('选中订单延长保留 ' + CONFIG.HOLD_HOURS + ' 小时 Extend hold for selected rows', 'menuExtend')
    .addItem('立即释放超时订座 Release expired bookings now', 'menuExpire');
  m.addToUi();
}
function menuNotify() { const n = withLock_(notifyPaid_); SpreadsheetApp.getActive().toast('已发送 ' + n + ' 封取票通知 Sent ' + n + ' pickup email(s)'); }
function menuExpire() { const n = withLock_(expire_); SpreadsheetApp.getActive().toast('已释放 ' + n + ' 个超时订单 Released ' + n + ' booking(s)'); }
function menuExtend() {
  const sh = SpreadsheetApp.getActiveSheet();
  if (sh.getName() !== 'orders') { SpreadsheetApp.getUi().alert('请先在 orders 表里选中要延长的订单行。Select rows in the orders tab first.'); return; }
  const r = sh.getActiveRange(), until = new Date(Date.now() + CONFIG.HOLD_HOURS * 3600000);
  const n = withLock_(() => {
    const taken = new Set(seatStatus_().taken);
    let k = 0, clash = [];
    for (let row = Math.max(2, r.getRow()); row <= r.getLastRow(); row++) {
      const st = String(sh.getRange(row, C('status')).getValue()).trim();
      if (st !== ST.reserved && st !== ST.expired) continue;
      if (st === ST.expired) {
        const lost = seatList_(sh.getRange(row, C('seats')).getValue()).filter(s => taken.has(s));
        if (lost.length) { clash.push(sh.getRange(row, 1).getValue() + ': ' + lost.join(' ')); continue; }
        sh.getRange(row, C('status')).setValue(ST.reserved);
      }
      sh.getRange(row, C('holdUntil')).setValue(until).setNumberFormat('yyyy-mm-dd hh:mm');
      k++;
    }
    if (clash.length) SpreadsheetApp.getUi().alert('这些已过期订单的座位已被别人订走，未恢复 Seats already taken, not restored:\n' + clash.join('\n'));
    return k;
  });
  SpreadsheetApp.getActive().toast('已延长 ' + n + ' 个订单至 ' + fmt_(until) + ' Extended ' + n + ' booking(s)');
}
function withLock_(fn) { const lock = LockService.getScriptLock(); lock.waitLock(25000); try { return fn(); } finally { lock.releaseLock(); } }

/** 已预订 rows past their hold time become 已过期; their seats go back on sale. Returns how many. */
function expire_() {
  if (!CONFIG.HOLD_HOURS) return 0; // auto-release is off
  const sh = sheet_('orders'), v = sh.getDataRange().getValues(), now = Date.now(), cat = catalog_();
  let n = 0;
  for (let i = 1; i < v.length; i++) {
    const o = obj_(COLS.orders, v[i]), st = String(o.status).trim();
    if ((st !== ST.reserved && st !== ST.pending) || !holdMs_(o) || holdMs_(o) > now) continue;
    sh.getRange(i + 1, C('status')).setValue(ST.expired);
    sh.getRange(i + 1, C('note')).setValue((o.note ? o.note + ' | ' : '') + fmt_(new Date()) + ' 超过 ' + CONFIG.HOLD_HOURS + ' 小时未付款，座位已释放');
    o.status = ST.expired;
    if (CONFIG.SEND_EMAIL && o.email) { try { mailExpired_(o, cat); } catch (e) { console.warn('email failed', e); } }
    n++;
  }
  return n;
}

/** For each 已付款 row with an email and an empty 取票通知 cell: check its seats are not double-sold, then email the pickup notice. */
function notifyPaid_() {
  const sh = sheet_('orders'), v = sh.getDataRange().getValues(), cat = catalog_(), now = Date.now();
  const all = v.slice(1).map(r => obj_(COLS.orders, r)), blocked = rows_('blocked').map(b => String(b.seat).trim().toUpperCase());
  let n = 0;
  all.forEach((o, i) => {
    if (String(o.status).trim() !== ST.paid || String(o.notifiedAt).trim() || !String(o.email).trim()) return;
    const row = i + 2, clash = clashes_(o, all, i, blocked, now);
    if (clash.length) { flag_(sh, row, '未发送：座位冲突 ' + clash.join(' ')); return; }
    if (!o.paidAt) sh.getRange(row, C('paidAt')).setValue(fmt_(new Date()));
    try { mailPickup_(o, cat); sh.getRange(row, C('notifiedAt')).setValue(fmt_(new Date())).setBackground(null); n++; }
    catch (e) { flag_(sh, row, '未发送：' + String(e.message || e).slice(0, 80)); }
  });
  return n;
}
/** Seats of order o (at index i) that another live order or the blocked tab also holds. */
function clashes_(o, all, i, blocked, now) {
  const mine = new Set(seatList_(o.seats)), out = [];
  all.forEach((p, j) => { if (j !== i && p.orderNo && holds_(p, now)) seatList_(p.seats).forEach(s => { if (mine.has(s)) out.push(s + '(' + p.orderNo + ')'); }); });
  blocked.forEach(s => { if (mine.has(s)) out.push(s + '(blocked)'); });
  return out;
}
function flag_(sh, row, text) { sh.getRange(row, C('notifiedAt')).setValue(text).setBackground('#f4c7c3'); }

/* ---------------- 票务管理 staff admin (admin.html) ---------------- */
// Staff accounts live in the private "staff" tab of the Sheet, never in the web page or GitHub.
// Login gives a session token kept 6 hours in the script cache; every admin action checks it.

const SESSION_HOURS = 6; // Apps Script cache keeps entries at most 6 hours

function admin_(req) {
  if (req.action === 'adminLogin') return adminLogin_(String(req.user || '').trim(), String(req.pass || ''));
  const me = session_(String(req.token || ''));
  switch (req.action) {
    case 'adminData': return adminData_(me);
    case 'adminWho': return { me: me.name };
    case 'adminPay': return adminPay_(me, String(req.orderNo || ''), clean_(req.payMethod, 40), clean_(req.note, 200));
    case 'adminCancel': return adminSet_(me, String(req.orderNo || ''), 'cancel', clean_(req.note, 200));
    case 'adminExtend': return adminSet_(me, String(req.orderNo || ''), 'extend', '');
    case 'adminResend': return adminSet_(me, String(req.orderNo || ''), 'resend', '');
    case 'adminPost': return adminPost_(me, clean_(req.text, 1000));
    case 'adminSeats': return adminSeats_();
    case 'adminReserve': return adminReserve_(me, req.seats, clean_(req.reason, 120));
    case 'adminRelease': return adminRelease_(me, req.seats);
    case 'adminSellReserved': return adminSellReserved_(me, req);
    case 'adminSell': return adminSellReserved_(me, req);
    case 'adminBook': return order_(req, me); // 订座待付款: 2-hour hold, booking email
    case 'adminLogout': CacheService.getScriptCache().remove('adm_' + req.token); return {};
    default: throw new Error('unknown action');
  }
}

function adminLogin_(user, pass) {
  const cache = CacheService.getScriptCache(), key = 'admfail_' + user.toLowerCase();
  const fails = Number(cache.get(key) || 0);
  if (fails >= 8) throw new Error('登录失败次数过多，请 15 分钟后再试。Too many attempts; try again in 15 minutes.');
  const acct = rows_('staff').find(r => String(r.user).trim().toLowerCase() === user.toLowerCase() && String(r.active).trim() !== '否');
  if (!user || !acct || String(acct.password) !== pass || !pass) {
    cache.put(key, String(fails + 1), 900);
    throw new Error('账号或密码不对。Wrong user name or password.');
  }
  cache.remove(key);
  const token = Utilities.getUuid() + Utilities.getUuid().slice(0, 8);
  const me = { user: String(acct.user).trim(), name: String(acct.name || acct.user).trim() };
  cache.put('adm_' + token, JSON.stringify(me), SESSION_HOURS * 3600);
  return { token, name: me.name };
}
function session_(token) {
  const hit = token && CacheService.getScriptCache().get('adm_' + token);
  if (!hit) throw Object.assign(new Error('请重新登录。Please log in again.'), { relogin: true });
  return JSON.parse(hit);
}

function adminData_(me) {
  expire_();
  const now = Date.now(), cat = catalog_();
  const orders = rows_('orders').map(o => ({
    orderNo: o.orderNo, status: String(o.status).trim(), createdAt: String(o.createdAt), name: o.name, email: o.email, phone: String(o.phone),
    payMethod: o.payMethod, seats: seatList_(o.seats), seatLabels: seatList_(o.seats).map(s => cat[s] ? cat[s].label : s),
    count: +o.count || seatList_(o.seats).length, subtotal: +o.subtotal || 0, discount: +o.discount || 0, total: +o.total || 0,
    note: String(o.note), paidAt: String(o.paidAt), holdUntil: CONFIG.HOLD_HOURS && holdMs_(o) ? fmt_(new Date(holdMs_(o))) : '', overdue: !!CONFIG.HOLD_HOURS && !!holdMs_(o) && holdMs_(o) < now,
    notifiedAt: String(o.notifiedAt), source: String(o.source),
  }));
  const board = rows_('board').slice(-200).reverse().map(m => ({ at: String(m.at), by: m.by, text: m.text }));
  const st = seatStatus_();
  return { me: me.name, orders, board, seatsOnSale: Object.keys(cat).length, sold: st.sold.length, taken: st.taken.length, now: fmt_(new Date()) };
}

function findOrder_(orderNo) {
  const sh = sheet_('orders'), v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) if (String(v[i][0]) === orderNo) return { sh, row: i + 1, idx: i - 1, all: v.slice(1).map(r => obj_(COLS.orders, r)) };
  throw new Error('找不到订单 ' + orderNo);
}
function addNote_(sh, row, text) {
  const cur = String(sh.getRange(row, C('note')).getValue() || '');
  sh.getRange(row, C('note')).setValue((cur ? cur + ' | ' : '') + text);
}

/** 收款 → 出票: mark paid, then send the pickup email with seat numbers. */
function adminPay_(me, orderNo, payMethod, note) {
  const f = findOrder_(orderNo), o = f.all[f.idx], st = String(o.status).trim();
  if (st === ST.paid) throw new Error('此订单已经是已付款。Already paid.');
  if (st === ST.cancelled) throw new Error('此订单已取消，不能收款。This order was cancelled.');
  const blocked = rows_('blocked').map(b => String(b.seat).trim().toUpperCase());
  const clash = clashes_(o, f.all, f.idx, blocked, Date.now());
  if (clash.length) throw new Error('座位已被别的订单占用，不能出票：' + clash.join(' ') + '。请联系订票人换座或退款。');
  f.sh.getRange(f.row, C('status')).setValue(ST.paid);
  f.sh.getRange(f.row, C('paidAt')).setValue(fmt_(new Date()));
  if (payMethod && METHODS.indexOf(payMethod) >= 0) f.sh.getRange(f.row, C('payMethod')).setValue(payMethod);
  addNote_(f.sh, f.row, fmt_(new Date()) + ' 收款出票 by ' + me.name + (note ? '：' + note : ''));
  SpreadsheetApp.flush();
  notifyPaid_();
  const sent = String(f.sh.getRange(f.row, C('notifiedAt')).getValue());
  return { notified: sent, emailed: /^\d{4}-/.test(sent) };
}

function adminSet_(me, orderNo, what, note) {
  const f = findOrder_(orderNo), o = f.all[f.idx], st = String(o.status).trim(), stamp = fmt_(new Date());
  if (what === 'cancel') {
    if (st === ST.cancelled) return {};
    f.sh.getRange(f.row, C('status')).setValue(ST.cancelled);
    addNote_(f.sh, f.row, stamp + ' 取消订单 by ' + me.name + (st === ST.paid ? '（原为已付款，请处理退款）' : '') + (note ? '：' + note : ''));
    return {};
  }
  if (what === 'extend') {
    if (st !== ST.reserved && st !== ST.pending && st !== ST.expired) throw new Error('只有待付款或已过期的订单可以延长。');
    if (st === ST.expired) {
      const taken = new Set(seatStatus_().taken), lost = seatList_(o.seats).filter(s => taken.has(s));
      if (lost.length) throw new Error('座位已被别人订走，不能恢复：' + lost.join(' '));
      f.sh.getRange(f.row, C('status')).setValue(ST.reserved);
    }
    if (!CONFIG.HOLD_HOURS) {
      f.sh.getRange(f.row, C('holdUntil')).setValue('');
      addNote_(f.sh, f.row, stamp + ' 恢复订座（不限时）by ' + me.name);
      return { holdUntil: '' };
    }
    const until = new Date(Date.now() + CONFIG.HOLD_HOURS * 3600000);
    f.sh.getRange(f.row, C('holdUntil')).setValue(until).setNumberFormat('yyyy-mm-dd hh:mm');
    addNote_(f.sh, f.row, stamp + ' 延长保留至 ' + fmt_(until) + ' by ' + me.name);
    return { holdUntil: fmt_(until) };
  }
  if (what === 'resend') {
    if (st !== ST.paid) throw new Error('只有已付款的订单可以补发取票通知。');
    f.sh.getRange(f.row, C('notifiedAt')).setValue('').setBackground(null);
    addNote_(f.sh, f.row, stamp + ' 补发取票通知 by ' + me.name);
    SpreadsheetApp.flush();
    notifyPaid_();
    const sent = String(f.sh.getRange(f.row, C('notifiedAt')).getValue());
    return { notified: sent, emailed: /^\d{4}-/.test(sent) };
  }
  throw new Error('unknown');
}

/* ---- 预留座位 reserved seats (the blocked tab): buyers see them as sold ---- */

function adminSeats_() {
  const st = seatStatus_(), sold = new Set(st.sold);
  const reserved = rows_('blocked').map(b => ({ seat: String(b.seat).trim().toUpperCase(), reason: String(b.reason || ''), by: String(b.by || ''), at: String(b.at || '') })).filter(b => b.seat);
  const rs = new Set(reserved.map(b => b.seat));
  return { reserved, sold: st.sold.filter(x => !rs.has(x)), held: st.taken.filter(x => !sold.has(x)) };
}
function seatArg_(list) {
  const cat = catalog_(), seats = Array.from(new Set((list || []).map(x => String(x).trim().toUpperCase()).filter(Boolean)));
  if (!seats.length) throw new Error('请先在座位图上选座位。');
  const bad = seats.filter(x => !cat[x]);
  if (bad.length) throw new Error('这些座位不在售票范围内：' + bad.join(' '));
  return seats;
}
function adminReserve_(me, list, reason) {
  const seats = seatArg_(list), taken = new Set(seatStatus_().taken);
  const busy = seats.filter(x => taken.has(x));
  if (busy.length) throw new Error('这些座位已售出、已被订或已预留，不能设为预留：' + busy.join(' '));
  const sh = sheet_('blocked'), at = fmt_(new Date());
  sh.getRange(sh.getLastRow() + 1, 1, seats.length, 4).setValues(seats.map(x => [x, reason || '预留', me.name, at]));
  return { count: seats.length };
}
/** Deletes these seats' rows from the blocked tab. Returns the seats actually removed. */
function unblock_(seats) {
  const want = new Set(seats), sh = sheet_('blocked'), v = sh.getDataRange().getValues(), gone = [];
  for (let r = v.length - 1; r >= 1; r--) {
    const x = String(v[r][0]).trim().toUpperCase();
    if (want.has(x)) { sh.deleteRow(r + 1); gone.push(x); }
  }
  return gone;
}
function adminRelease_(me, list) {
  const seats = seatArg_(list), gone = unblock_(seats);
  const miss = seats.filter(x => gone.indexOf(x) < 0);
  if (miss.length && !gone.length) throw new Error('这些座位不是预留座位：' + miss.join(' '));
  return { count: new Set(gone).size, skipped: miss };
}
/** Sell reserved seats to someone: creates a 已付款 order (or a 赠票 comp at $0) and emails the pickup notice. */
/** Staff sale on the spot: open seats and/or reserved seats become a 已付款 order (or a $0 comp), pickup email sent. */
function adminSellReserved_(me, req) {
  const seats = seatArg_(req.seats), reservedSet = new Set(rows_('blocked').map(b => String(b.seat).trim().toUpperCase()));
  const taken = new Set(seatStatus_().taken);
  const busy = seats.filter(x => taken.has(x) && !reservedSet.has(x));
  if (busy.length) throw Object.assign(new Error('这些座位刚被订走或已售出：' + busy.join(' ')), { conflicts: busy });
  const name = clean_(req.name, 80), email = clean_(req.email, 120), phone = clean_(req.phone, 40);
  if (!name) throw new Error('请填写观众姓名。');
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('邮箱格式不对。');
  const comp = !!req.comp, cat = catalog_();
  const method = comp ? '赠票 Comp' : (METHODS.indexOf(req.payMethod) >= 0 ? req.payMethod : '');
  if (!method) throw new Error('请选择收款方式。');
  const sub = seats.reduce((a, x) => a + cat[x].p, 0);
  const disc = comp ? sub : (seats.length >= CONFIG.GROUP_MIN ? Math.round(sub * CONFIG.GROUP_DISCOUNT * 100) / 100 : 0);
  unblock_(seats);
  const now = new Date();
  const o = {
    orderNo: 'HF27-' + Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase(), status: ST.paid, createdAt: fmt_(now), name, email, phone,
    payMethod: method, seats: seats.join(' '), count: seats.length, subtotal: sub, discount: disc, total: Math.round((sub - disc) * 100) / 100,
    note: fmt_(now) + ' 售票组售出 by ' + me.name + (req.note ? '：' + clean_(req.note, 200) : ''), source: 'staff',
    paypalTxn: '', paidAt: fmt_(now), createdMs: now.getTime(), holdUntil: '', notifiedAt: email ? '' : '（无邮箱，未发送）',
  };
  sheet_('orders').appendRow(COLS.orders.map(k => o[k]));
  SpreadsheetApp.flush();
  if (email) notifyPaid_();
  return { orderNo: o.orderNo, emailed: !!email, total: o.total };
}

function adminPost_(me, text) {
  if (!text) throw new Error('留言不能为空。');
  sheet_('board').appendRow([fmt_(new Date()), me.name, text]);
  return {};
}

/* ---------------- emails ---------------- */

function seatsHtml_(o, cat) { return '<ul>' + seatList_(o.seats).map(s => `<li><b>${esc_(cat[s] ? cat[s].label : s)}</b>${cat[s] ? ' — $' + cat[s].p : ''}</li>`).join('') + '</ul>'; }
function totalHtml_(o) { return `<p>合计 Total: $${Number(o.total).toFixed(2)}${Number(o.discount) ? `（含团体八折 incl. group 20% off −$${Number(o.discount).toFixed(2)}）` : ''}</p>`; }
function howToPay_(o) {
  return isPayPal_(o.payMethod)
    ? `<p>PayPal 转账至 Send PayPal payment to: <b>${esc_(CONFIG.PAYPAL_ACCOUNT)}</b>（金额 Amount: <b>$${Number(o.total).toFixed(2)}</b>）<br>
<b>请务必在付款备注中写订单号 ${esc_(o.orderNo)}</b>。Be sure to put your order number <b>${esc_(o.orderNo)}</b> in the PayPal note.<br>
售票组核对到账后，座位标为售出，并用电子邮件发送取票通知（含座位号）。Once the ticket team confirms your payment, the seats are marked sold and we email your pickup notice with your seat numbers.</p>`
    : `<p>请等候售票组回复，或请打电话联系：${esc_(CONFIG.CONTACT)}。Please wait for the ticket team to contact you, or call ${esc_(CONFIG.CONTACT)}.<br>
售票组确认收款后，会用电子邮件发送取票通知（含座位号）。Once the ticket team confirms your payment, we email your pickup notice with your seat numbers.</p>`;
}
function send_(o, subject, body) {
  MailApp.sendEmail({ to: o.email, name: '2027华府春晚售票组', subject, htmlBody: `<div style="font-family:sans-serif;max-width:560px">
<h2 style="color:#9b1b1f">${esc_(CONFIG.EVENT)}</h2><p>${esc_(o.name)}，您好！</p>
<p><b>订单号 Order: ${esc_(o.orderNo)}</b><br>${esc_(CONFIG.EVENT_LINE)}</p>${body}
<p style="color:#666;font-size:13px">如有疑问请联系 Questions: ${esc_(CONFIG.CONTACT)}</p></div>` });
}
function mailBooked_(o, cat) {
  const due = o.holdUntil ? fmtShort_(o.holdUntil) : '';
  send_(o, `【2027华府春晚】订座确认，${due ? '请于 ' + due + ' 前付款' : '请尽快付款'} Seats reserved ${o.orderNo}`,
    `<p>您的座位已保留，尚未付款。Your seats are reserved; payment is due.</p>${seatsHtml_(o, cat)}${totalHtml_(o)}
<p style="color:#9b1b1f"><b>${due ? `请在 ${due}（美东时间）前付款，逾期座位将自动释放。Please pay by ${due} (Eastern time); after that the seats are released.` : '请尽快付款。售票组确认收款后，会发送取票通知。Please pay soon; we email your pickup notice once payment is confirmed.'}</b></p>
<p>付款方式 Pay by: ${esc_(o.payMethod)}</p>${howToPay_(o)}`);
}
function mailExpired_(o, cat) {
  send_(o, `【2027华府春晚】订座已过期 Booking expired ${o.orderNo}`,
    `<p>此订单在 ${CONFIG.HOLD_HOURS} 小时内未确认付款，座位已释放。This booking was not paid within ${CONFIG.HOLD_HOURS} hours, so the seats were released.</p>${seatsHtml_(o, cat)}
<p>如您已经付款，请联系 ${esc_(CONFIG.CONTACT)}。If you have already paid, please contact us.</p>
<p>如仍需购票，请致电售票组 ${esc_(CONFIG.CONTACT)} 重新订座。To book again, please call the ticket team: <a href="${CONFIG.PAGE_URL}">${CONFIG.PAGE_URL}</a></p>`);
}
function mailPickup_(o, cat) {
  send_(o, `【2027华府春晚】取票通知 Ticket pickup ${o.orderNo}`,
    `<p style="color:#1f7a4f"><b>${String(o.payMethod).indexOf('赠票') === 0 ? '以下座位为赠票，已为您保留。These complimentary seats are reserved for you.' : '已收到您的付款，以下座位已为您售出。We have received your payment; these seats are yours.'}</b></p>
${seatsHtml_(o, cat)}${totalHtml_(o)}<p><b>${esc_(CONFIG.PICKUP)}</b></p>`);
}

/* ---------------- helpers ---------------- */

function public_(o) {
  return { orderNo: o.orderNo, status: String(o.status).trim(), name: o.name, payMethod: o.payMethod, seats: seatList_(o.seats),
    subtotal: +o.subtotal, discount: +o.discount, total: +o.total, holdUntil: CONFIG.HOLD_HOURS && holdMs_(o) ? fmtShort_(new Date(holdMs_(o))) : '', holdHours: CONFIG.HOLD_HOURS };
}
function seatList_(s) { return String(s || '').toUpperCase().split(/[\s,，;；]+/).map(x => x.trim()).filter(Boolean); }
function prop_(k) { return String(PropertiesService.getScriptProperties().getProperty(k) || '').trim(); }

function ss_() {
  const id = CONFIG.SHEET_ID || prop_('SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  const active = SpreadsheetApp.getActive();
  if (active && active.getSheetByName('orders')) return active;
  return setup();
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
function obj_(h, r) {
  const o = {};
  h.forEach((k, i) => { const x = r[i]; o[k] = x === undefined ? '' : (x instanceof Date && k !== 'holdUntil') ? fmt_(x) : x; });
  return o;
}
function clean_(s, n) { return String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').replace(/^[=+\-@]/, "'$&").trim().slice(0, n); }
function esc_(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
function fmt_(d) { return Utilities.formatDate(d, CONFIG.TZ, 'yyyy-MM-dd HH:mm:ss'); }
function fmtShort_(d) { d = d instanceof Date ? d : new Date(d); return Utilities.formatDate(d, CONFIG.TZ, 'M月d日 HH:mm'); }

/* ---------------- one-time setup (safe to run again; keeps all orders) ---------------- */

function setup() {
  let ss;
  if (CONFIG.SHEET_ID) ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  else {
    const saved = prop_('SHEET_ID');
    ss = saved ? SpreadsheetApp.openById(saved) : SpreadsheetApp.create('2027华府春晚 售票记录');
    PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());
  }
  ss.setSpreadsheetTimeZone(CONFIG.TZ);
  Object.keys(COLS).forEach(name => {
    const sh = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sh.getMaxColumns() < HEAD[name].length) sh.insertColumnsAfter(sh.getMaxColumns(), HEAD[name].length - sh.getMaxColumns());
    sh.getRange(1, 1, 1, HEAD[name].length).setValues([HEAD[name]]).setFontWeight('bold').setBackground('#f6e3e0');
    sh.setFrozenRows(1);
  });
  const staff = ss.getSheetByName('staff');
  if (staff.getLastRow() < 2) {
    const pw = Utilities.getUuid().replace(/-/g, '').slice(0, 10);
    staff.appendRow(['admin', pw, '管理员', '是']);
    console.log('票务管理首个账号 First staff login → 账号 user: admin  密码 password: ' + pw + '（可在 staff 表里修改 change it in the staff tab）');
  }
  const ord = ss.getSheetByName('orders');
  ord.getRange(2, C('status'), ord.getMaxRows() - 1, 1).setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList([ST.reserved, ST.paid, ST.cancelled, ST.expired, ST.pending], true).build());
  ord.getRange('J2:L').setNumberFormat('$#,##0.00');
  ord.getRange(2, C('holdUntil'), ord.getMaxRows() - 1, 1).setNumberFormat('yyyy-mm-dd hh:mm');
  try { ord.showColumns(C('paypalTxn')); ord.hideColumns(C('createdMs')); } catch (e) {}

  // Existing paid orders: don't email them out of the blue. Clear the cell to send one on purpose.
  const v = ord.getDataRange().getValues();
  let marked = 0;
  for (let i = 1; i < v.length; i++) {
    const o = obj_(COLS.orders, v[i]);
    if (o.orderNo && String(o.status).trim() === ST.paid && !String(o.notifiedAt).trim()) {
      ord.getRange(i + 1, C('notifiedAt')).setValue('（升级前已付款，未自动发送；清空此格可补发）'); marked++;
    }
  }

  const sum = ss.getSheetByName('summary') || ss.insertSheet('summary', 0);
  const cnt = st => `SUMIF(orders!B2:B,"${st}",orders!I2:I)`, amt = st => `SUMIF(orders!B2:B,"${st}",orders!L2:L)`;
  sum.clear();
  sum.getRange(1, 1, 10, 2).setValues([
    ['项目 Item', '数值 Value'],
    ['已售座位（已付款）Seats sold (paid)', '=' + cnt(ST.paid)],
    ['已预订待付款座位 Seats reserved, not paid', '=' + cnt(ST.reserved) + '+' + cnt(ST.pending)],
    ['已收款 Paid ($)', '=' + amt(ST.paid)],
    ['待收款 Awaiting payment ($)', '=' + amt(ST.reserved) + '+' + amt(ST.pending)],
    ['已过期订单 Expired bookings', `=COUNTIF(orders!B2:B,"${ST.expired}")`],
    ['预留座位 Blocked seats', '=COUNTA(blocked!A2:A)'],
    ['可售总数 Seats on sale', Object.keys(catalog_()).length],
    ['剩余可选 Seats left', '=B8-B2-B3-B7'],
    ['取票通知未发出（需处理）Pickup emails not sent', `=COUNTIF(orders!S2:S,"未发送*")`],
  ]);
  sum.getRange('A1:B1').setFontWeight('bold'); sum.getRange('B4:B5').setNumberFormat('$#,##0.00'); sum.autoResizeColumn(1);
  ['Sheet1', '工作表1'].forEach(n => { const s = ss.getSheetByName(n); if (s && ss.getSheets().length > 1) ss.deleteSheet(s); });

  const mine = ['sweep', 'onSheetEdit', 'onSheetOpen', 'reconcile'];
  ScriptApp.getProjectTriggers().filter(t => mine.indexOf(t.getHandlerFunction()) >= 0).forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sweep').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('onSheetEdit').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('onSheetOpen').forSpreadsheet(ss).onOpen().create();

  console.log('Sheet: ' + ss.getUrl());
  console.log('Seats on sale: ' + Object.keys(catalog_()).length + ' · old paid orders marked so they are not emailed: ' + marked);
  return ss;
}
