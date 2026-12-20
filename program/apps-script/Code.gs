/**
 * 2027《华府春晚》节目信息平台 — Google Apps Script 后台 + 网页
 *
 * 数据存在 Google 表格里；网页 index.html 放在 GitHub Pages，通过本脚本的 Web app 网址读写。
 * 部署：运行 setup() → Deploy → New deployment → Web app，
 *       Execute as = Me，Who has access = Anyone。
 */

const CONFIG = {
  SHEET_ID: '',                 // 留空则 setup() 自动新建并记住
  STAFF_KEY: '',                // 工作人员口令。留空则 setup() 随机生成并存进脚本属性（不要把口令写进公开的 GitHub 仓库）
  FORM_SHEET_ID: '', // Google 表单的回复表，可一键导入
  TZ: 'America/New_York',
};

const TEAMS = ['导演组', '节目组', '技术组', '后勤组'];
const STATUSES = ['已提交', '审核中', '已入选', '待定', '未入选'];

const SUBMIT_F = ['titleZh', 'titleEn', 'type', 'leadZh', 'leadEn', 'phone', 'email', 'group',
  'castCount', 'cast', 'descZh', 'descEn', 'instrZh', 'instrEn', 'leadsZh', 'leadsEn',
  'groupZh', 'groupEn', 'otherPromo', 'media'];
const MANAGE_F = ['status', 'published', 'order', 'duration', 'ageGroup', 'directorNote',
  'audio', 'mics', 'lighting', 'video', 'props', 'techNote',
  'arrival', 'dressing', 'meals', 'logisticsNote'];
const PUBLIC_F = ['id', 'titleZh', 'titleEn', 'type', 'leadZh', 'leadEn', 'group', 'castCount', 'cast',
  'descZh', 'descEn', 'instrZh', 'instrEn', 'leadsZh', 'leadsEn', 'groupZh', 'groupEn',
  'otherPromo', 'media', 'order', 'status'];

const COLS = {
  programs: ['id', 'createdAt', 'updatedAt', 'updatedBy', 'editCode', 'source'].concat(SUBMIT_F, MANAGE_F),
  notices: ['id', 'at', 'title', 'body', 'by', 'pinned'],
  tasks: ['id', 'team', 'title', 'owner', 'due', 'status', 'programId', 'notes', 'updatedAt', 'updatedBy'],
  members: ['id', 'team', 'name', 'role', 'contact'],
  // 演出流程 Tech Sheet：type=segment（致辞、主持串场、谢幕等环节，after=START/节目id/END）或 cue（parent=节目id或环节id）
  techsheet: ['id', 'type', 'parent', 'after', 'seq', 'titleEn', 'titleZh', 'length', 'performers',
    'soundCue', 'soundNotes', 'video', 'lxCue', 'lxNotes', 'staging', 'updatedAt', 'updatedBy'],
};

/* ---------------- HTTP 接口（网页在 GitHub Pages 上） ---------------- */

const API_FNS = {
  getPublic: getPublic, submitProgram: submitProgram, getMine: getMine, staffCheck: staffCheck,
  staffData: staffData, staffSaveProgram: staffSaveProgram, staffDeleteProgram: staffDeleteProgram,
  staffReorder: staffReorder, staffSave: staffSave, staffDelete: staffDelete,
  staffImportForm: staffImportForm, staffExportPromo: staffExportPromo, staffTech: staffTech,
};

function doGet() {
  try { return json_({ ok: true, data: getPublic() }); }
  catch (err) { return json_({ ok: false, error: String(err.message || err) }); }
}

// 网页以 text/plain 发送 JSON（避免 CORS 预检）：{fn, args}
function doPost(e) {
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const fn = API_FNS[req.fn];
    if (!fn) throw new Error('unknown fn');
    return json_({ ok: true, data: fn.apply(null, req.args || []) });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- 初始化 ---------------- */

function setup() {
  const ss = ss_();
  Object.keys(COLS).forEach(function (n) { sheet_(n); });
  const first = ss.getSheetByName('Sheet1') || ss.getSheetByName('工作表1');
  if (first && ss.getSheets().length > 1) ss.deleteSheet(first);
  if (!rows_('notices').length) {
    append_('notices', {
      id: id_(), at: now_(), by: '导演组', pinned: 'TRUE',
      title: '欢迎各节目组提交节目信息 / Welcome',
      body: '请各节目负责人（指导老师）在“提交节目信息”页填写节目资料，中英文均可，如果没有中文/英文，导演组将自行翻译。\n' +
            'Program leads, please submit your program information on the "Submit" page. Chinese and/or English are both welcome; the directing team will translate.'
    });
  }
  const props = PropertiesService.getScriptProperties();
  if (!CONFIG.STAFF_KEY && !props.getProperty('STAFF_KEY')) {
    props.setProperty('STAFF_KEY', 'cw' + Utilities.getUuid().replace(/-/g, '').slice(0, 8));
  }
  Logger.log('数据表 Sheet: ' + ss.getUrl());
  Logger.log('演出管理密码: ' + staffKey_() + '（项目设置 → 脚本属性 STAFF_KEY）；提交节目信息密码：脚本属性 SUBMIT_KEY');
}

/* ---------------- 公开接口 ---------------- */

function getPublic() {
  const progs = rows_('programs').filter(function (p) { return truthy_(p.published); })
    .map(function (p) { return pick_(p, PUBLIC_F); });
  sortPrograms_(progs);
  return { notices: sortNotices_(rows_('notices')), programs: progs, teams: TEAMS, statuses: STATUSES };
}

function submitProgram(data, editCode) {
  data = data || {};
  if (data.website) return { ok: true, id: 'x', editCode: 'x' }; // 防机器人
  if (!clean_(data.titleZh) && !clean_(data.titleEn)) throw new Error('请填写节目名称 / Program title is required');
  if (!clean_(data.leadZh) && !clean_(data.leadEn)) throw new Error('请填写负责人姓名 / Lead name is required');
  if (!clean_(data.phone) && !clean_(data.email)) throw new Error('请至少填写电话或邮箱 / Phone or email is required');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const patch = {};
    SUBMIT_F.forEach(function (f) { if (f in data) patch[f] = clean_(data[f], 5000); });
    if (editCode) {
      const p = rows_('programs').filter(function (r) { return r.editCode === String(editCode); })[0];
      if (!p) throw new Error('修改链接无效 / Invalid edit link');
      patch.updatedAt = now_(); patch.updatedBy = '节目组';
      update_('programs', p.id, patch);
      return { ok: true, id: p.id, editCode: p.editCode, updated: true };
    }
    const code = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    const rec = Object.assign({ id: id_(), createdAt: now_(), updatedAt: now_(), updatedBy: '节目组',
      editCode: code, source: 'web', status: '已提交', published: 'FALSE' }, patch);
    append_('programs', rec);
    return { ok: true, id: rec.id, editCode: code };
  } finally { lock.releaseLock(); }
}

function getMine(editCode) {
  const p = rows_('programs').filter(function (r) { return editCode && r.editCode === String(editCode); })[0];
  if (!p) throw new Error('修改链接无效 / Invalid edit link');
  return pick_(p, ['id'].concat(SUBMIT_F, ['status']));
}

/* ---------------- 工作人员接口 ---------------- */

// 两级密码：STAFF_KEY = 演出管理（全部权限）；SUBMIT_KEY = 提交节目信息（只能看节目单、填写/修改节目资料、调顺序）
function staffCheck(key) { return level_(key) || false; }

function staffData(key) {
  const lv = authAny_(key);
  const progs = rows_('programs').map(function (p) { const o = Object.assign({}, p); delete o.editCode; return o; });
  sortPrograms_(progs);
  return {
    programs: progs, notices: sortNotices_(rows_('notices')), level: lv, techsheet: rows_('techsheet'),
    tasks: lv === 'manage' ? rows_('tasks') : [], members: lv === 'manage' ? rows_('members') : [],
    teams: TEAMS, statuses: STATUSES, sheetUrl: lv === 'manage' ? ss_().getUrl() : ''
  };
}

function staffSaveProgram(key, id, patch, by) {
  const lv = authAny_(key);
  const allowed = lv === 'manage' ? SUBMIT_F.concat(MANAGE_F) : SUBMIT_F.concat(['order']), clean = {};
  Object.keys(patch || {}).forEach(function (k) { if (allowed.indexOf(k) >= 0) clean[k] = clean_(patch[k], 5000); });
  clean.updatedAt = now_(); clean.updatedBy = clean_(by, 40) || '工作人员';
  return withLock_(function () {
    if (!id) {
      const rec = Object.assign({ id: id_(), createdAt: now_(), editCode: Utilities.getUuid().replace(/-/g, '').slice(0, 16),
        source: 'staff', status: '已提交', published: 'FALSE' }, clean);
      append_('programs', rec); return { id: rec.id };
    }
    update_('programs', id, clean); return { id: id };
  });
}

function staffDeleteProgram(key, id) { auth_(key); return withLock_(function () { delete_('programs', id); return {}; }); }

function staffReorder(key, ids) {
  auth_(key);
  return withLock_(function () {
    const sh = sheet_('programs'), vals = sh.getDataRange().getValues(), H = vals[0];
    const ci = H.indexOf('id'), co = H.indexOf('order');
    for (let r = 1; r < vals.length; r++) {
      const i = ids.indexOf(String(vals[r][ci]));
      if (i >= 0) sh.getRange(r + 1, co + 1).setValue(i + 1);
    }
    return {};
  });
}

function staffSave(key, kind, obj, by) {
  auth_(key);
  if (['notices', 'tasks', 'members'].indexOf(kind) < 0) throw new Error('bad kind');
  const rec = {};
  COLS[kind].forEach(function (c) { if (obj && c in obj) rec[c] = clean_(obj[c], 5000); });
  return withLock_(function () {
    if (kind === 'tasks') { rec.updatedAt = now_(); rec.updatedBy = clean_(by, 40); }
    if (rec.id) { update_(kind, rec.id, rec); return { id: rec.id }; }
    rec.id = id_();
    if (kind === 'notices') { rec.at = now_(); rec.by = rec.by || clean_(by, 40); }
    append_(kind, rec); return { id: rec.id };
  });
}

/** Tech Sheet 批量保存/删除。saves 里 id 以 tmp 开头的是新建，parent 可引用同批的 tmp id */
function staffTech(key, saves, dels, by) {
  auth_(key);
  return withLock_(function () {
    const map = {}, out = [];
    (saves || []).forEach(function (o) {
      const rec = {};
      COLS.techsheet.forEach(function (c) { if (o && c in o) rec[c] = clean_(o[c], 5000); });
      rec.updatedAt = now_(); rec.updatedBy = clean_(by, 40);
      if (rec.parent && map[rec.parent]) rec.parent = map[rec.parent];
      if (rec.id && !/^tmp/.test(rec.id)) { update_('techsheet', rec.id, rec); }
      else { const tmp = rec.id; rec.id = id_(); if (tmp) map[tmp] = rec.id; append_('techsheet', rec); }
      out.push(rec);
    });
    (dels || []).forEach(function (id) { delete_('techsheet', String(id)); });
    return { saved: out, ids: map };
  });
}

function staffDelete(key, kind, id) {
  auth_(key);
  if (['notices', 'tasks', 'members'].indexOf(kind) < 0) throw new Error('bad kind');
  return withLock_(function () { delete_(kind, id); return {}; });
}

/** 从 Google 表单回复表导入（按时间戳+邮箱去重） */
function staffImportForm(key) {
  auth_(key);
  if (!CONFIG.FORM_SHEET_ID) throw new Error('未设置 FORM_SHEET_ID');
  const src = SpreadsheetApp.openById(CONFIG.FORM_SHEET_ID).getSheets()[0];
  const vals = src.getDataRange().getValues();
  if (vals.length < 2) return { imported: 0 };
  const H = vals[0].map(String);
  const MAP = [
    ['titleZh', /节目名称（中文）/], ['titleEn', /节目名称（英文）/], ['type', /节目类型/],
    ['leadZh', /负责人姓名（中文）/], ['leadEn', /负责人姓名（英文）/], ['phone', /联系电话/],
    ['email', /^(Email|Email Address|电子邮件地址|电子邮件)$/i], ['group', /演出团体 \/ 单位/],
    ['castCount', /演员人数/], ['cast', /^演员名单/], ['descZh', /节目简介（中文）/], ['descEn', /节目简介（英文）/],
    ['instrZh', /指导老师介绍（中文）/], ['instrEn', /指导老师介绍（英文）/],
    ['leadsZh', /主要演员介绍（中文）/], ['leadsEn', /主要演员介绍（英文）/],
    ['groupZh', /演出团体介绍（中文）/], ['groupEn', /演出团体介绍（英文）/],
    ['otherPromo', /其它希望帮助宣传/], ['media', /照片 \/ 视频链接/]
  ];
  const idx = {};
  MAP.forEach(function (m) { const i = H.findIndex(function (h) { return m[1].test(h.trim()); }); if (i >= 0) idx[m[0]] = i; });
  const ts = H.findIndex(function (h) { return /Timestamp|时间戳/i.test(h); });
  return withLock_(function () {
    const have = {}; rows_('programs').forEach(function (p) { have[p.source] = p; });
    let n = 0, u = 0;
    for (let r = 1; r < vals.length; r++) {
      const row = vals[r];
      const stamp = ts >= 0 && row[ts] instanceof Date ? row[ts].toISOString() : String(row[ts >= 0 ? ts : 0]);
      const src = 'form:' + stamp + ':' + (idx.email >= 0 ? row[idx.email] : '');
      const rec = {};
      Object.keys(idx).forEach(function (f) { rec[f] = clean_(row[idx[f]], 5000); });
      if (have[src]) {  // 表单回复被修改过：更新提交内容
        update_('programs', have[src].id, Object.assign(rec, { updatedAt: now_(), updatedBy: 'Google 表单' })); u++;
        continue;
      }
      append_('programs', Object.assign({ id: id_(), createdAt: now_(), updatedAt: now_(), updatedBy: 'Google 表单',
        editCode: Utilities.getUuid().replace(/-/g, '').slice(0, 16), source: src, status: '已提交', published: 'FALSE' }, rec));
      n++;
    }
    return { imported: n, updated: u };
  });
}

/** 把宣传材料写进数据表的“宣传材料汇总”工作表，方便下载 Excel/CSV */
function staffExportPromo(key) {
  auth_(key);
  const ss = ss_();
  let sh = ss.getSheetByName('宣传材料汇总');
  if (sh) sh.clear(); else sh = ss.insertSheet('宣传材料汇总');
  const head = ['序号', '节目名称', 'Program Title', '类型', '演出团体', '指导老师', 'Instructor', '演员人数', '演员名单',
    '节目简介', 'Description', '指导老师介绍', 'Instructor Bio', '主要演员介绍', 'Lead Performers',
    '演出团体介绍', 'Group Introduction', '其它宣传内容', '照片/视频链接', '状态'];
  const progs = rows_('programs'); sortPrograms_(progs);
  const out = [head].concat(progs.map(function (p) {
    return [p.order, p.titleZh, p.titleEn, p.type, p.group, p.leadZh, p.leadEn, p.castCount, p.cast,
      p.descZh, p.descEn, p.instrZh, p.instrEn, p.leadsZh, p.leadsEn, p.groupZh, p.groupEn, p.otherPromo, p.media, p.status];
  }));
  sh.getRange(1, 1, out.length, head.length).setNumberFormat('@').setValues(out).setWrap(true).setVerticalAlignment('top');
  sh.getRange(1, 1, 1, head.length).setFontWeight('bold').setBackground('#f6ecd4');
  sh.setFrozenRows(1);
  return { url: ss.getUrl() + '#gid=' + sh.getSheetId() };
}

/* ---------------- 工具 ---------------- */

function ss_() {
  const props = PropertiesService.getScriptProperties();
  const id = CONFIG.SHEET_ID || props.getProperty('SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  const ss = SpreadsheetApp.create('2027华府春晚 节目信息平台数据');
  props.setProperty('SHEET_ID', ss.getId());
  return ss;
}

function sheet_(name) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  const cols = COLS[name];
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1000, cols.length).setNumberFormat('@');
  } else {
    const H = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
    const missing = cols.filter(function (c) { return H.indexOf(c) < 0; });
    if (missing.length) sh.getRange(1, H.filter(String).length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
  }
  return sh;
}

function rows_(name) {
  const vals = sheet_(name).getDataRange().getValues();
  const H = vals.shift() || [];
  return vals.filter(function (r) { return r[0] !== ''; }).map(function (r) {
    const o = {};
    H.forEach(function (h, i) {
      if (!h) return;
      const v = r[i];
      o[h] = v instanceof Date ? Utilities.formatDate(v, CONFIG.TZ, h === 'due' ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm')
        : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v);
    });
    return o;
  });
}

function append_(name, obj) {
  const sh = sheet_(name);
  const H = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.appendRow(H.map(function (h) { return h in obj ? obj[h] : ''; }));
}

function update_(name, id, patch) {
  const sh = sheet_(name), vals = sh.getDataRange().getValues(), H = vals[0];
  for (let r = 1; r < vals.length; r++) {
    if (String(vals[r][0]) === String(id)) {
      Object.keys(patch).forEach(function (k) {
        const c = H.indexOf(k); if (c >= 0 && k !== 'id') sh.getRange(r + 1, c + 1).setValue(patch[k]);
      });
      return;
    }
  }
  throw new Error('找不到记录 / Not found');
}

function delete_(name, id) {
  const sh = sheet_(name), vals = sh.getDataRange().getValues();
  for (let r = vals.length - 1; r >= 1; r--) if (String(vals[r][0]) === String(id)) sh.deleteRow(r + 1);
}

function withLock_(fn) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { const out = fn(); SpreadsheetApp.flush(); return out; } finally { lock.releaseLock(); }
}

function staffKey_() { return CONFIG.STAFF_KEY || PropertiesService.getScriptProperties().getProperty('STAFF_KEY') || ''; }
function submitKey_() { return PropertiesService.getScriptProperties().getProperty('SUBMIT_KEY') || ''; }
function level_(key) {
  key = String(key || '');
  if (staffKey_() && key === staffKey_()) return 'manage';
  if (submitKey_() && key === submitKey_()) return 'submit';
  return '';
}
function auth_(key) { if (level_(key) !== 'manage') throw new Error('需要演出管理密码 / Manager password required'); }
function authAny_(key) { const lv = level_(key); if (!lv) throw new Error('口令错误 / Wrong password'); return lv; }
function id_() { return Utilities.getUuid().slice(0, 8); }
function now_() { return Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyy-MM-dd HH:mm'); }
function truthy_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
function pick_(o, f) { const r = {}; f.forEach(function (k) { r[k] = o[k] || ''; }); return r; }
function clean_(v, max) {
  let s = v == null ? '' : String(v).trim().slice(0, max || 500);
  if (/^[=+\-@]/.test(s)) s = "'" + s;   // 防止表格公式注入
  return s;
}
function sortPrograms_(a) {
  a.sort(function (x, y) {
    const ox = Number(x.order) || 9999, oy = Number(y.order) || 9999;
    return ox - oy || String(x.createdAt).localeCompare(String(y.createdAt));
  });
}
function sortNotices_(a) {
  return a.sort(function (x, y) {
    return (truthy_(y.pinned) - truthy_(x.pinned)) || String(y.at).localeCompare(String(x.at));
  });
}
