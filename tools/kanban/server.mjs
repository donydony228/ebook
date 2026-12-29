/**
 * 治理看板 — 零依賴本地 server
 *
 * 啟動：node tools/kanban/server.mjs（或 npm run kanban）
 * 資料：tools/kanban/cards/*.json（一檔一卡，git tracked）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const HOST = '127.0.0.1';
const PORT = 4430;

const ROOT = import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname);
const CARDS_DIR = path.join(ROOT, 'cards');
const INDEX_HTML = path.join(ROOT, 'index.html');
const EPICS_JSON = path.join(ROOT, 'epics.json');
const NOW_MD = path.join(ROOT, 'NOW.md');
const STATUS_JSON = path.join(ROOT, 'status.json');

fs.mkdirSync(CARDS_DIR, { recursive: true });

// Customize this per project (e.g. team or product initials). Card IDs are
// generated as `${ID_PREFIX}-001`, `${ID_PREFIX}-002`, ...
const ID_PREFIX = 'TASK';

// 新卡片 owner 與看板留言作者的預設值：取本機 git 身分（這個看板本來就以
// git 為同步機制），沒有 git 或沒設 user.name 時留空字串（未指派）。
const DEFAULT_OWNER = (() => {
  try {
    return execSync('git config user.name', { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
})();
const ID_RE = new RegExp('^' + ID_PREFIX + '-\\d{3,}$');
const STAGES = ['backlog', 'blocked', 'ready', 'implementing', 'verify', 'done'];
const ADVANCED_STAGES = ['ready', 'implementing', 'verify', 'done'];
const RISKS = ['low', 'medium', 'high'];
// 風險高低的比較用序數。調高隨時可以，調降要人工核准（見 checkRiskDowngrade）。
const RISK_ORDER = { low: 0, medium: 1, high: 2 };
const TRACKS = ['frontend', 'backend', 'integration', 'n/a'];
const READINESS_KEYS = [
  'problem_clear', 'non_goals_clear', 'acceptance_testable', 'files_known',
  'scope_defined', 'verification_contract', 'human_approval_recorded'
];
const GATE_KEYS = ['product', 'ui', 'architecture', 'security', 'test', 'code_review'];
// 卡片的完整欄位集，同時決定寫檔的 key 順序（固定順序可壓低 git diff 噪音）。
// validateCard 會據此拒絕未知欄位 —— 寧可寫入失敗，也不要成功回應卻把資料丟掉。
const CARD_KEYS = [
  'id', 'title', 'content', 'stage', 'risk', 'owner', 'agent', 'reviewers',
  'blockedReason', 'progressNote', 'claimedAt', 'approvalRequired', 'createdAt',
  'updatedAt', 'epic', 'userStory', 'track', 'dependsOn', 'order', 'readiness',
  'gates', 'links', 'refs', 'evidence', 'comments'
];
const LINK_KEYS = ['featureSpec', 'screenSpec', 'mockupDecision', 'taskCard', 'verificationReport', 'pr'];

/* ── helpers ── */

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function validateCard(c) {
  if (!isPlainObject(c)) return 'card 必須是 object';
  const unknown = Object.keys(c).filter((k) => !CARD_KEYS.includes(k));
  if (unknown.length) return '不支援的欄位：' + unknown.join('、');
  if (typeof c.id !== 'string' || !ID_RE.test(c.id)) return 'id 必須符合 ^' + ID_PREFIX + '-\\d{3,}$';
  if (typeof c.title !== 'string' || c.title.trim() === '') return 'title 必須是非空字串';
  if (typeof c.content !== 'string') return 'content 必須是字串';
  if (!STAGES.includes(c.stage)) return 'stage 只允許 ' + STAGES.join('/');
  if (!RISKS.includes(c.risk)) return 'risk 只允許 ' + RISKS.join('/');
  if (typeof c.owner !== 'string') return 'owner 必須是字串';
  if (typeof c.agent !== 'string') return 'agent 必須是字串';
  if (!Array.isArray(c.reviewers) || c.reviewers.some((x) => typeof x !== 'string')) {
    return 'reviewers 必須是字串陣列（可多人加入驗證／審查）';
  }
  if (typeof c.blockedReason !== 'string') return 'blockedReason 必須是字串';
  if (typeof c.progressNote !== 'string') return 'progressNote 必須是字串';
  if (typeof c.claimedAt !== 'string') return 'claimedAt 必須是字串';
  if (typeof c.approvalRequired !== 'boolean') return 'approvalRequired 必須是 boolean';
  if (typeof c.createdAt !== 'string') return 'createdAt 必須是字串';
  if (typeof c.updatedAt !== 'string') return 'updatedAt 必須是字串';
  if (!Number.isInteger(c.order) || c.order < 1) return 'order 必須是 >= 1 的整數';
  if (typeof c.epic !== 'string') return 'epic 必須是字串';
  if (typeof c.userStory !== 'string') return 'userStory 必須是字串';
  if (!TRACKS.includes(c.track)) return 'track 只允許 ' + TRACKS.join('/');
  if (!Array.isArray(c.dependsOn) || c.dependsOn.some((x) => typeof x !== 'string' || !ID_RE.test(x))) {
    return 'dependsOn 必須是字串陣列，且每個元素需符合 id 格式 ^' + ID_PREFIX + '-\\d{3,}$';
  }
  if (c.dependsOn.includes(c.id)) return 'dependsOn 不可包含自己的 id';

  if (!isPlainObject(c.readiness)) return 'readiness 必須是 object';
  for (const k of READINESS_KEYS) {
    if (typeof c.readiness[k] !== 'boolean') return 'readiness.' + k + ' 必須是 boolean';
  }
  if (!isPlainObject(c.gates)) return 'gates 必須是 object';
  for (const k of GATE_KEYS) {
    if (typeof c.gates[k] !== 'boolean') return 'gates.' + k + ' 必須是 boolean';
  }
  if (!isPlainObject(c.links)) return 'links 必須是 object';
  for (const k of LINK_KEYS) {
    if (typeof c.links[k] !== 'string') return 'links.' + k + ' 必須是字串';
  }
  if (!Array.isArray(c.refs) || c.refs.some((r) => typeof r !== 'string')) {
    return 'refs 必須是字串陣列';
  }
  if (!isPlainObject(c.evidence)) return 'evidence 必須是 object';
  if (!Array.isArray(c.evidence.commands) || c.evidence.commands.some((x) => typeof x !== 'string')) {
    return 'evidence.commands 必須是字串陣列';
  }
  if (!Array.isArray(c.evidence.findings) || c.evidence.findings.some((x) => typeof x !== 'string')) {
    return 'evidence.findings 必須是字串陣列';
  }
  if (typeof c.evidence.residual !== 'string') return 'evidence.residual 必須是字串';
  if (!Array.isArray(c.comments)) return 'comments 必須是陣列';
  for (const item of c.comments) {
    if (!isPlainObject(item)) return 'comments 每項必須是 { name, time, text } object';
    if (typeof item.name !== 'string') return 'comments[].name 必須是字串';
    if (typeof item.time !== 'string') return 'comments[].time 必須是字串';
    if (typeof item.text !== 'string') return 'comments[].text 必須是字串';
  }
  return null;
}

function defaultObj(keys, value) {
  const o = {};
  for (const k of keys) o[k] = value;
  return o;
}

/** 舊資料 / 精簡 client 相容：缺少的欄位補預設值（in-place） */
function fillDefaults(c) {
  if (!isPlainObject(c)) return c;
  if (c.content === undefined) c.content = '';
  if (c.agent === undefined) c.agent = '';
  if (!Array.isArray(c.reviewers)) c.reviewers = [];
  if (c.blockedReason === undefined) c.blockedReason = '';
  if (c.progressNote === undefined) c.progressNote = '';
  if (c.claimedAt === undefined) c.claimedAt = '';
  if (c.updatedAt === undefined) c.updatedAt = '';
  if (c.approvalRequired === undefined) c.approvalRequired = false;
  if (c.epic === undefined) c.epic = '';
  if (c.userStory === undefined) c.userStory = '';
  if (c.track === undefined) c.track = 'n/a';
  if (!Array.isArray(c.dependsOn)) c.dependsOn = [];
  if (!isPlainObject(c.readiness)) c.readiness = defaultObj(READINESS_KEYS, false);
  else for (const k of READINESS_KEYS) if (c.readiness[k] === undefined) c.readiness[k] = false;
  if (!isPlainObject(c.gates)) c.gates = defaultObj(GATE_KEYS, false);
  else for (const k of GATE_KEYS) if (c.gates[k] === undefined) c.gates[k] = false;
  if (!isPlainObject(c.links)) c.links = defaultObj(LINK_KEYS, '');
  else for (const k of LINK_KEYS) if (c.links[k] === undefined) c.links[k] = '';
  if (!Array.isArray(c.refs)) c.refs = [];
  if (!isPlainObject(c.evidence)) c.evidence = { commands: [], findings: [], residual: '' };
  if (!Array.isArray(c.comments)) c.comments = [];
  // 現場可見性：進入 implementing / blocked 時補齊可顯示的最小資訊
  if (c.stage === 'implementing') {
    if (!String(c.agent || '').trim()) c.agent = DEFAULT_OWNER || 'unassigned';
    if (!String(c.claimedAt || '').trim()) c.claimedAt = nowIso();
  }
  if (c.stage === 'blocked' && !String(c.blockedReason || '').trim()) {
    c.blockedReason = '原因未填 — 請補上卡關原因';
  }
  return c;
}

/** 固定 key 順序寫檔，2 空格縮排 + 結尾換行，減少 git diff 噪音 */
/** 蓋上新版本戳記並序列化。所有寫入路徑都經過這裡，版本才不會有漏網的。 */
function serializeCard(c) {
  c.updatedAt = nextVersion();
  const normalized = {};
  for (const k of CARD_KEYS) normalized[k] = c[k];
  return {
    file: path.join(CARDS_DIR, c.id + '.json'),
    data: JSON.stringify(normalized, null, 2) + '\n'
  };
}

function writeCard(c) {
  const { file, data } = serializeCard(c);
  writeFileAtomic(file, data);
}

/**
 * 多張卡的兩階段寫入：先把所有內容寫進暫存檔，全部成功後才一起 rename。
 * 逐張 writeCard 的話，第 3 張 I/O 失敗會留下前 2 張已更新的狀態。
 */
function writeCards(cards) {
  const staged = [];
  try {
    for (const c of cards) {
      const { file, data } = serializeCard(c);
      staged.push(stageFile(file, data));
    }
  } catch (err) {
    discardStaged(staged);
    throw err;
  }
  commitStaged(staged);
}

/**
 * 原子寫檔：先寫暫存檔並 fsync，再 rename 覆蓋目標。
 * rename 在同一檔案系統上是原子操作，因此讀者永遠看到完整的舊檔或完整的新檔，
 * 不會讀到被截斷或寫到一半的 JSON。
 */
let tmpSeq = 0;

/** 第一階段：內容完整落到暫存檔（含 fsync），回傳待 rename 的配對。 */
function stageFile(file, data) {
  const tmp = file + '.tmp-' + process.pid + '-' + tmpSeq++;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, data, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return { tmp, file };
}

function discardStaged(staged) {
  for (const s of staged) {
    try { fs.unlinkSync(s.tmp); } catch { /* 可能還沒建立 */ }
  }
}

/** 第二階段：只剩 rename。全部內容都已在磁碟上，這裡的失敗窗口極小。 */
function commitStaged(staged) {
  for (const s of staged) fs.renameSync(s.tmp, s.file);
}

function writeFileAtomic(file, data) {
  let staged = null;
  try {
    staged = stageFile(file, data);
    commitStaged([staged]);
  } catch (err) {
    if (staged) discardStaged([staged]);
    throw err;
  }
}

const LOCK_DIR = path.join(ROOT, '.write-lock');
const LOCK_STALE_MS = 15000;
const LOCK_TIMEOUT_MS = 5000;

/** 同步 sleep：所有寫入路徑都是同步 I/O，不能用 await 讓出事件迴圈。 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 跨 process 互斥鎖。mkdir 是原子操作，成功建立目錄的人取得鎖。
 *
 * 單一 server process 內，每個 handler 從讀檔到寫檔之間沒有 await，Node 不會
 * 切換請求，所以本來就沒有 TOCTOU。這把鎖是為了「同時開兩個 server」或
 * 「一邊跑 server 一邊手改 cards/*.json」的情況 —— 那才是 read-modify-write
 * 會互相覆蓋的地方。
 */
function withLock(fn) {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      fs.mkdirSync(LOCK_DIR);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      // 持鎖的 process 若崩潰會留下孤兒鎖，超過閾值就強制回收
      let age = 0;
      try { age = Date.now() - fs.statSync(LOCK_DIR).mtimeMs; } catch { age = 0; }
      if (age > LOCK_STALE_MS) {
        try { fs.rmdirSync(LOCK_DIR); } catch { /* 已被別人回收 */ }
        continue;
      }
      if (Date.now() > deadline) {
        const e = new Error('取得寫入鎖逾時（另一個 server process 或手動編輯可能正在寫入）');
        e.statusCode = 503;
        throw e;
      }
      sleepSync(20);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.rmdirSync(LOCK_DIR); } catch { /* 已被 stale 回收 */ }
  }
}

function nowIso() {
  return new Date().toISOString();
}

/**
 * 卡片版本戳記。刻意不直接用 nowIso()：同一毫秒內的兩次寫入會產生相同字串，
 * 讓持有舊版本的 client 誤判為「版本相同」而繞過樂觀鎖。這裡保證嚴格遞增。
 */
let lastVersion = 0;
function nextVersion() {
  const t = Math.max(Date.now(), lastVersion + 1);
  lastVersion = t;
  return new Date(t).toISOString();
}

function readEpicsSafe() {
  try {
    return JSON.parse(fs.readFileSync(EPICS_JSON, 'utf8'));
  } catch {
    return { epics: [] };
  }
}

function epicOrderMap(epicsData) {
  const map = new Map();
  (epicsData.epics || []).forEach((e, i) => map.set(e.name, i));
  return map;
}

/** 建議下一張可領的 ready 卡：先依 epics.json 順序，再依 order */
function pickNextReady(cards, epicsData) {
  const eOrder = epicOrderMap(epicsData);
  const ready = cards.filter((c) => c.stage === 'ready');
  ready.sort((a, b) => {
    const ea = eOrder.has(a.epic) ? eOrder.get(a.epic) : 999;
    const eb = eOrder.has(b.epic) ? eOrder.get(b.epic) : 999;
    return ea - eb || a.order - b.order || a.id.localeCompare(b.id);
  });
  return ready[0] || null;
}

function summarizeCard(c) {
  return {
    id: c.id,
    title: c.title,
    stage: c.stage,
    epic: c.epic,
    userStory: c.userStory,
    agent: c.agent,
    reviewers: c.reviewers,
    blockedReason: c.blockedReason,
    progressNote: c.progressNote,
    claimedAt: c.claimedAt,
    risk: c.risk,
    track: c.track,
    dependsOn: c.dependsOn,
    links: c.links,
    contentPreview: (c.content || '').slice(0, 280)
  };
}

function buildStatus(cards) {
  const epicsData = readEpicsSafe();
  const byStage = {};
  for (const s of STAGES) byStage[s] = cards.filter((c) => c.stage === s).map(summarizeCard);
  const nextReady = pickNextReady(cards, epicsData);
  const implementing = byStage.implementing;
  const verify = byStage.verify;
  const blocked = byStage.blocked;
  const ready = byStage.ready;
  return {
    updatedAt: nowIso(),
    broken: brokenCards,
    counts: Object.fromEntries(STAGES.map((s) => [s, byStage[s].length])),
    implementing,
    verify,
    blocked,
    ready,
    nextClaim: nextReady ? summarizeCard(nextReady) : null,
    done: byStage.done,
    backlog: byStage.backlog,
    epics: epicsData.epics || [],
    handoff: {
      readFirst: [
        'tools/kanban/NOW.md',
        'tools/kanban/status.json',
        'ai/process/session-handoff.md',
        'ai/context/project-map.md',
        'AGENTS.md'
      ],
      rules: [
        '新 session 或 context 清空後：先讀 NOW.md，再決定領卡或加入驗證。',
        '一次只 claim 一張 ready → implementing，寫入 agent + progressNote + claimedAt。',
        'verify 可多人：把自己加入 reviewers[]，在 evidence.findings 追加發現。',
        '卡住時 stage=blocked 且必填 blockedReason；解除後回到 ready 或 implementing。',
        '不要重做 implementing 上已有其他 agent 的卡，除非 progressNote 寫明可接手。'
      ]
    }
  };
}

function renderNowMd(status) {
  const lines = [];
  lines.push('# 現場狀態（NOW）');
  lines.push('');
  lines.push('> 本檔由 `tools/kanban/server.mjs` 在每次寫入卡片後自動覆寫。');
  lines.push('> **任何新 session／清掉 context 的 agent 請先讀這份**，再讀 `ai/process/session-handoff.md`。');
  lines.push('');
  lines.push('更新時間：`' + status.updatedAt + '`');
  lines.push('');
  if (status.broken && status.broken.length) {
    lines.push('## ⚠️ 讀取失敗的卡片');
    lines.push('');
    lines.push('下列檔案無法載入，**已從看板排除**，請先修復再繼續：');
    lines.push('');
    status.broken.forEach((b) => lines.push('- `cards/' + b.file + '` — ' + b.error));
    lines.push('');
  }
  lines.push('## 計數');
  lines.push('');
  lines.push('| backlog | blocked | ready | implementing | verify | done |');
  lines.push('| ---: | ---: | ---: | ---: | ---: | ---: |');
  lines.push(
    '| ' +
      status.counts.backlog +
      ' | ' +
      status.counts.blocked +
      ' | ' +
      status.counts.ready +
      ' | ' +
      status.counts.implementing +
      ' | ' +
      status.counts.verify +
      ' | ' +
      status.counts.done +
      ' |'
  );
  lines.push('');

  lines.push('## 進行中（implementing）— 誰正在做什麼');
  lines.push('');
  if (!status.implementing.length) {
    lines.push('_目前沒有 agent 在實作。_');
  } else {
    for (const c of status.implementing) {
      lines.push(
        '- **' +
          c.id +
          '** ' +
          c.title +
          ' — agent: `' +
          (c.agent || '？') +
          '`' +
          (c.claimedAt ? ' · claimed ' + c.claimedAt : '')
      );
      if (c.progressNote) lines.push('  - 進度：' + c.progressNote.replace(/\n/g, ' '));
      if (c.epic) lines.push('  - Epic / Story：' + c.epic + (c.userStory ? ' → ' + c.userStory : ''));
    }
  }
  lines.push('');

  lines.push('## 驗證中（verify）— 可多人加入');
  lines.push('');
  if (!status.verify.length) {
    lines.push('_目前沒有待驗證卡片。_');
  } else {
    for (const c of status.verify) {
      const revs = (c.reviewers && c.reviewers.length ? c.reviewers.join(', ') : '尚無人') ;
      lines.push(
        '- **' +
          c.id +
          '** ' +
          c.title +
          ' — 實作 agent: `' +
          (c.agent || '—') +
          '` · reviewers: `' +
          revs +
          '`'
      );
      if (c.progressNote) lines.push('  - 備註：' + c.progressNote.replace(/\n/g, ' '));
      lines.push('  - 加入方式：`POST /api/cards/' + c.id + '/join-verify` body `{"agent":"你的名字"}` 或直接改 JSON 的 `reviewers`');
    }
  }
  lines.push('');

  lines.push('## 阻塞（blocked）');
  lines.push('');
  if (!status.blocked.length) {
    lines.push('_無_');
  } else {
    for (const c of status.blocked) {
      lines.push('- **' + c.id + '** ' + c.title + ' — 原因：' + (c.blockedReason || '（未填）'));
    }
  }
  lines.push('');

  lines.push('## 就緒可領（ready）');
  lines.push('');
  if (!status.ready.length) {
    lines.push('_沒有 ready 卡。請從 backlog 推進，或先解 blocked / 補齊 dependsOn。_');
  } else {
    for (const c of status.ready) {
      lines.push(
        '- **' +
          c.id +
          '** ' +
          c.title +
          (c.epic ? ' · ' + c.epic : '') +
          (c.dependsOn && c.dependsOn.length ? ' · dependsOn: ' + c.dependsOn.join(', ') : '')
      );
    }
  }
  lines.push('');

  lines.push('## 建議下一張（nextClaim）');
  lines.push('');
  if (!status.nextClaim) {
    lines.push('_無建議。_');
  } else {
    const n = status.nextClaim;
    lines.push('**' + n.id + '** — ' + n.title);
    lines.push('');
    lines.push('- Epic / Story：' + (n.epic || '—') + (n.userStory ? ' / ' + n.userStory : ''));
    lines.push('- risk / track：' + n.risk + ' / ' + n.track);
    lines.push('- dependsOn：' + (n.dependsOn && n.dependsOn.length ? n.dependsOn.join(', ') : '無'));
    if (n.contentPreview) {
      lines.push('- content 預覽：');
      lines.push('');
      lines.push('```');
      lines.push(n.contentPreview);
      lines.push('```');
    }
    lines.push('');
    lines.push('領取：`POST /api/cards/' + n.id + '/claim` body `{"agent":"Grok|Codex|Claude|…","note":"本 session 要做的事"}`');
  }
  lines.push('');

  lines.push('## 新 session 最短路徑');
  lines.push('');
  status.handoff.rules.forEach((r, i) => lines.push(i + 1 + '. ' + r));
  lines.push('');
  lines.push('詳見 `ai/process/session-handoff.md`。');
  lines.push('');
  return lines.join('\n');
}

function refreshSnapshot() {
  const cards = readAllCards();
  const status = buildStatus(cards);
  writeFileAtomic(STATUS_JSON, JSON.stringify(status, null, 2) + '\n');
  writeFileAtomic(NOW_MD, renderNowMd(status));
  return status;
}

/**
 * 讀不起來的卡片（JSON 損毀、權限問題…）。逐檔隔離，一張壞卡不會讓整個看板失效。
 * 每次 readAllCards() 重算，並經由 /api/status 與 NOW.md 曝光，避免壞檔被無聲忽略。
 */
let brokenCards = [];

/** 從檔名而非解析後的卡片推導既有 id，壞掉的卡才不會被重新配發同一個 id。 */
function usedIdNumbers() {
  return fs
    .readdirSync(CARDS_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const m = f.slice(0, -5).match(new RegExp('^' + ID_PREFIX + '-(\\d{3,})$'));
      return m ? parseInt(m[1], 10) : 0;
    })
    .filter((n) => Number.isInteger(n) && n > 0);
}

function readAllCards() {
  const files = fs.readdirSync(CARDS_DIR).filter((f) => f.endsWith('.json'));
  const cards = [];
  const broken = [];
  for (const f of files) {
    try {
      const card = fillDefaults(JSON.parse(fs.readFileSync(path.join(CARDS_DIR, f), 'utf8')));
      const err = validateCard(card);
      if (err) {
        broken.push({ file: f, error: err });
        continue;
      }
      cards.push(card);
    } catch (err) {
      broken.push({ file: f, error: String(err && err.message ? err.message : err) });
    }
  }
  brokenCards = broken;
  if (broken.length) {
    console.warn('[kanban] 有 ' + broken.length + ' 張卡讀取失敗，已跳過：' +
      broken.map((b) => b.file + '（' + b.error + '）').join('、'));
  }
  cards.sort((a, b) =>
    STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) ||
    a.order - b.order ||
    a.id.localeCompare(b.id)
  );
  return cards;
}

/**
 * 從 startId 沿 dependsOn 邊做 DFS，找出第一個可達的循環。
 * cardMap 必須包含這次請求裡「即將寫入」的最新版本（覆蓋掉舊檔內容）。
 * 回傳循環路徑（含重複的起點，方便顯示 "A -> B -> A"），沒有循環回傳 null。
 */
function detectCycle(startId, cardMap) {
  const path = [];
  const onPath = new Set();
  function visit(id) {
    if (onPath.has(id)) return path.slice(path.indexOf(id)).concat(id);
    const card = cardMap.get(id);
    if (!card || !Array.isArray(card.dependsOn)) return null;
    path.push(id);
    onPath.add(id);
    for (const dep of card.dependsOn) {
      const cycle = visit(dep);
      if (cycle) return cycle;
    }
    path.pop();
    onPath.delete(id);
    return null;
  }
  return visit(startId);
}

/**
 * 檢查一張卡的 dependsOn：參照是否存在、是否形成循環、
 * 若要推進到 ready/implementing/verify/done，前置任務是否皆已 done。
 * cardMap 必須包含這次請求裡「即將寫入」的最新版本。回傳錯誤字串，沒有問題回傳 null。
 */
function checkDependsOn(card, cardMap) {
  const missing = card.dependsOn.filter((depId) => !cardMap.has(depId));
  if (missing.length) return card.id + ': dependsOn 參照到不存在的卡片：' + missing.join(', ');

  const cycle = detectCycle(card.id, cardMap);
  if (cycle) return card.id + ': 偵測到循環依賴：' + cycle.join(' -> ');

  if (ADVANCED_STAGES.includes(card.stage)) {
    const unmet = card.dependsOn.map((depId) => cardMap.get(depId)).filter((dep) => dep.stage !== 'done');
    if (unmet.length) {
      return (
        card.id + ': 前置任務尚未完成（' +
        unmet.map((d) => d.id + ' ' + d.title).join('、') +
        '），無法推進到 ' + card.stage
      );
    }
  }
  return null;
}

/**
 * 進入 done 的關卡。前置的人工拆解核准之後，只有高風險的卡需要停下來等人決策，
 * 其餘由 agent 自行推進，所以這裡只擋「這次寫入才變成 done」的轉換：
 * 本來就是 done 的卡（含手改 JSON 塞進來的）再次寫入不追溯，以免無法修正。
 * 回傳錯誤字串，沒有問題回傳 null。
 */
/**
 * 風險等級是人工決策：它決定這張卡進 done 前會不會停下來等人。
 * 調高隨時放行 —— 發現風險被低估時主動調高不該有阻力。
 * 調降等於撤掉那個停等點，因此需要人工核准過這張卡才允許。
 */
function checkRiskDowngrade(card, stored) {
  if (!stored) return null;
  if (RISK_ORDER[card.risk] >= RISK_ORDER[stored.risk]) return null;
  if (card.readiness.human_approval_recorded) return null;
  return (
    card.id + ': 風險等級由人工選定，不可自行從 ' + stored.risk + ' 調降為 ' + card.risk +
    '。調降會讓這張卡不再停下來等人，必須由人工確認後把 readiness.human_approval_recorded 設為 true 才能調降。' +
    '（調高不受限制；實作中發現風險被低估時請主動調高並在 progressNote 說明。）'
  );
}

function checkDoneGate(card, stored) {
  if (card.stage !== 'done') return null;
  if (stored && stored.stage === 'done') return null;
  const hasEvidence =
    card.evidence.commands.length > 0 ||
    card.evidence.findings.length > 0 ||
    card.links.verificationReport.trim() !== '';
  if (!hasEvidence) {
    return (
      card.id + ': 推進到 done 需要驗證證據，但 evidence.commands、evidence.findings 都是空的，' +
      'links.verificationReport 也沒填。請補上實際執行過的指令到 evidence.commands，' +
      '或用 POST /api/cards/' + card.id + '/join-verify 的 finding 寫入 evidence.findings，' +
      '或把驗證報告路徑填進 links.verificationReport。'
    );
  }
  if ((card.risk === 'high' || card.approvalRequired === true) && !card.readiness.human_approval_recorded) {
    return (
      card.id + ': 這張卡' + (card.risk === 'high' ? '是高風險（risk=high）' : '標了 approvalRequired') +
      '，推進到 done 需要人工決策。請由人工確認後把 readiness.human_approval_recorded 設為 true 再送出。'
    );
  }
  return null;
}

function todayStr() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

/* ── route handlers ── */

function handleList(res) {
  sendJson(res, 200, readAllCards());
}

function handleEpics(res) {
  try {
    const epics = JSON.parse(fs.readFileSync(EPICS_JSON, 'utf8'));
    sendJson(res, 200, epics);
  } catch (err) {
    sendJson(res, 500, { error: '讀取 epics.json 失敗：' + err.message });
  }
}

/**
 * 樂觀鎖：比對 client 帶上來的 updatedAt 與磁碟上的版本。
 * 回傳磁碟上的卡片代表「衝突」，回傳 null 代表可以安全寫入。
 * stored.updatedAt 為空字串時視為舊資料（尚未納管版本），放行並由本次寫入蓋上戳記。
 */
function findConflict(incoming, stored) {
  if (!stored) return null;
  if (!stored.updatedAt) return null;
  if (incoming.updatedAt === stored.updatedAt) return null;
  return stored;
}

function conflictPayload(stored) {
  // 只認 agent（實際在做這張卡的人）；owner 只是卡片歸屬，不代表這次的改動者
  const who = String(stored.agent || '').trim();
  return {
    error:
      stored.id + ' 在你編輯期間已被' + (who ? ' ' + who + ' ' : '其他人') +
      '更新（伺服器版本 ' + stored.updatedAt + '）。本次修改未寫入，請重新載入後再改。',
    conflict: true,
    card: stored
  };
}

function handlePutOne(res, id, body) {
  const c = fillDefaults(JSON.parse(body));
  if (!isPlainObject(c)) return sendJson(res, 400, { error: 'body 必須是完整 card object' });
  if (c.id !== id) return sendJson(res, 400, { error: 'body 的 id 與 URL 不一致' });
  const err = validateCard(c);
  if (err) return sendJson(res, 400, { error: err });
  const existing = readAllCards();
  const stored = existing.filter((x) => x.id === id)[0] || null;
  const conflict = findConflict(c, stored);
  if (conflict) return sendJson(res, 409, conflictPayload(conflict));
  const cardMap = new Map(existing.map((x) => [x.id, x]));
  cardMap.set(c.id, c);
  const depErr = checkDependsOn(c, cardMap);
  if (depErr) return sendJson(res, 400, { error: depErr });
  const riskErr = checkRiskDowngrade(c, stored);
  if (riskErr) return sendJson(res, 400, { error: riskErr });
  const doneErr = checkDoneGate(c, stored);
  if (doneErr) return sendJson(res, 400, { error: doneErr });
  writeCard(c);
  refreshSnapshot();
  sendJson(res, 200, c);
}

function handlePutBulk(res, body) {
  const list = JSON.parse(body);
  if (!Array.isArray(list)) return sendJson(res, 400, { error: 'body 必須是 card 陣列' });
  const filled = list.map((c) => fillDefaults(c));
  for (const c of filled) {
    const err = validateCard(c);
    if (err) return sendJson(res, 400, { error: (c && c.id ? c.id + ': ' : '') + err });
  }
  // 同一批出現重複 id 會讓兩筆都通過版本比對，寫入時後者蓋掉前者
  const seen = new Set();
  const dupes = filled.map((c) => c.id).filter((id) => (seen.has(id) ? true : (seen.add(id), false)));
  if (dupes.length) {
    return sendJson(res, 400, {
      error: '同一批不可重複同一張卡：' + Array.from(new Set(dupes)).join('、')
    });
  }
  const existing = readAllCards();
  const storedMap = new Map(existing.map((x) => [x.id, x]));
  // 全有全無：只要有一張卡版本過期，整批都不寫入
  const conflicts = filled
    .map((c) => findConflict(c, storedMap.get(c.id) || null))
    .filter(Boolean);
  if (conflicts.length) {
    return sendJson(res, 409, {
      error:
        '下列卡片在你操作期間已被其他人更新：' + conflicts.map((x) => x.id).join('、') +
        '。整批修改均未寫入，請重新載入後再操作。',
      conflict: true,
      cards: conflicts
    });
  }
  const cardMap = new Map(existing.map((x) => [x.id, x]));
  for (const c of filled) cardMap.set(c.id, c);
  for (const c of filled) {
    const depErr = checkDependsOn(c, cardMap);
    if (depErr) return sendJson(res, 400, { error: depErr });
    const riskErr = checkRiskDowngrade(c, storedMap.get(c.id) || null);
    if (riskErr) return sendJson(res, 400, { error: riskErr });
    const doneErr = checkDoneGate(c, storedMap.get(c.id) || null);
    if (doneErr) return sendJson(res, 400, { error: doneErr });
  }
  writeCards(filled);
  refreshSnapshot();
  // 回傳寫入後的卡片（含新的 updatedAt），讓 client 能接續編輯而不會誤判衝突
  sendJson(res, 200, { updated: filled.length, cards: filled });
}

function handlePost(res, body) {
  const input = JSON.parse(body);
  if (!isPlainObject(input)) return sendJson(res, 400, { error: 'body 必須是 object' });
  const existing = readAllCards();
  // 用檔名而非 existing：壞掉而被跳過的卡仍佔用它的 id，不能被重新配發
  const maxNum = usedIdNumbers().reduce((m, n) => Math.max(m, n), 0);
  const stage = STAGES.includes(input.stage) ? input.stage : 'backlog';
  const inColumn = existing.filter((c) => c.stage === stage);
  const card = fillDefaults({
    id: ID_PREFIX + '-' + String(maxNum + 1).padStart(3, '0'),
    title: typeof input.title === 'string' ? input.title.trim() : '',
    content: typeof input.content === 'string' ? input.content : '',
    stage,
    risk: RISKS.includes(input.risk) ? input.risk : 'low',
    owner: typeof input.owner === 'string' ? input.owner : DEFAULT_OWNER,
    agent: typeof input.agent === 'string' ? input.agent : '',
    reviewers: Array.isArray(input.reviewers) ? input.reviewers : [],
    blockedReason: typeof input.blockedReason === 'string' ? input.blockedReason : '',
    progressNote: typeof input.progressNote === 'string' ? input.progressNote : '',
    claimedAt: typeof input.claimedAt === 'string' ? input.claimedAt : '',
    approvalRequired: !!input.approvalRequired,
    createdAt: todayStr(),
    epic: typeof input.epic === 'string' ? input.epic : '',
    userStory: typeof input.userStory === 'string' ? input.userStory : '',
    track: TRACKS.includes(input.track) ? input.track : 'n/a',
    dependsOn: Array.isArray(input.dependsOn) ? input.dependsOn : [],
    order: inColumn.length + 1,
    readiness: input.readiness,
    gates: input.gates,
    links: input.links,
    refs: Array.isArray(input.refs) ? input.refs : [],
    evidence: input.evidence,
    comments: []
  });
  const err = validateCard(card);
  if (err) return sendJson(res, 400, { error: err });
  const cardMap = new Map(existing.map((x) => [x.id, x]));
  cardMap.set(card.id, card);
  const depErr = checkDependsOn(card, cardMap);
  if (depErr) return sendJson(res, 400, { error: depErr });
  writeCard(card);
  refreshSnapshot();
  sendJson(res, 201, card);
}

function handleDelete(res, id) {
  const file = path.join(CARDS_DIR, id + '.json');
  if (!fs.existsSync(file)) return sendJson(res, 404, { error: id + ' 不存在' });
  fs.unlinkSync(file);
  refreshSnapshot();
  sendJson(res, 200, { deleted: id });
}

/**
 * action 端點（claim/release/join-verify）的可選樂觀鎖。
 * client 帶了 expectedUpdatedAt 才比對，讓既有的 curl 工作流不受影響；
 * 看板前端會帶，因此「開著 modal 期間卡片被別人動過」仍會被擋下。
 */
function actionConflict(input, c) {
  if (typeof input.expectedUpdatedAt !== 'string' || !input.expectedUpdatedAt) return null;
  if (input.expectedUpdatedAt === c.updatedAt) return null;
  return c;
}

function loadCard(id) {
  const file = path.join(CARDS_DIR, id + '.json');
  if (!fs.existsSync(file)) return null;
  return fillDefaults(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/** 領卡：ready/blocked → implementing，寫入 agent + progressNote */
function handleClaim(res, id, body) {
  const input = JSON.parse(body || '{}');
  const agent = typeof input.agent === 'string' ? input.agent.trim() : '';
  if (!agent) return sendJson(res, 400, { error: 'agent 必填（例如 Grok / Codex / Claude）' });
  const c = loadCard(id);
  if (!c) return sendJson(res, 404, { error: id + ' 不存在' });
  const claimStale = actionConflict(input, c);
  if (claimStale) return sendJson(res, 409, conflictPayload(claimStale));
  if (c.stage === 'implementing' && c.agent && c.agent !== agent) {
    const force = input.force === true;
    if (!force) {
      return sendJson(res, 409, {
        error: '卡片已被 ' + c.agent + ' 領取。若確定要接手，傳 {"force":true,"agent":"' + agent + '","note":"接手原因…"}',
        card: c
      });
    }
  }
  if (!['ready', 'blocked', 'implementing'].includes(c.stage)) {
    return sendJson(res, 400, {
      error: '只能從 ready / blocked / implementing 領卡，目前是 ' + c.stage
    });
  }
  c.stage = 'implementing';
  c.agent = agent;
  c.claimedAt = nowIso();
  c.blockedReason = '';
  if (typeof input.note === 'string') c.progressNote = input.note;
  else if (!c.progressNote) c.progressNote = agent + ' 開始實作';
  const err = validateCard(c);
  if (err) return sendJson(res, 400, { error: err });
  const cardMap = new Map(readAllCards().map((x) => [x.id, x]));
  cardMap.set(c.id, c);
  const depErr = checkDependsOn(c, cardMap);
  if (depErr) return sendJson(res, 400, { error: depErr });
  writeCard(c);
  refreshSnapshot();
  sendJson(res, 200, c);
}

/** 釋放領取：implementing → ready，清 agent（可選保留 progressNote） */
function handleRelease(res, id, body) {
  const input = JSON.parse(body || '{}');
  const c = loadCard(id);
  if (!c) return sendJson(res, 404, { error: id + ' 不存在' });
  const relStale = actionConflict(input, c);
  if (relStale) return sendJson(res, 409, conflictPayload(relStale));
  if (c.stage !== 'implementing') {
    return sendJson(res, 400, { error: '只有 implementing 可 release，目前是 ' + c.stage });
  }
  // 授權：釋放別人正在做的卡必須是明確動作，不能隨手打一個端點就把人踢掉
  const releaser = typeof input.agent === 'string' ? input.agent.trim() : '';
  if (c.agent && releaser !== c.agent && input.force !== true) {
    return sendJson(res, 403, {
      error:
        id + ' 目前由 ' + c.agent + ' 領取。' +
        (releaser
          ? '你是 ' + releaser + '，無法直接釋放他人的卡。'
          : 'release 需帶 {"agent":"你的名字"}。') +
        ' 若確定要強制釋放，傳 {"force":true,"agent":"你的名字","note":"原因…"}',
      card: c
    });
  }
  if (typeof input.note === 'string' && input.note.trim()) {
    c.progressNote = input.note.trim();
  } else if (c.progressNote) {
    c.progressNote = '[已釋放] ' + c.progressNote;
  } else {
    c.progressNote = '已釋放，可重新 claim';
  }
  c.stage = 'ready';
  c.agent = '';
  c.claimedAt = '';
  const err = validateCard(c);
  if (err) return sendJson(res, 400, { error: err });
  writeCard(c);
  refreshSnapshot();
  sendJson(res, 200, c);
}

/** 加入驗證：確保 stage=verify，reviewers 追加 agent */
function handleJoinVerify(res, id, body) {
  const input = JSON.parse(body || '{}');
  const agent = typeof input.agent === 'string' ? input.agent.trim() : '';
  if (!agent) return sendJson(res, 400, { error: 'agent 必填' });
  const c = loadCard(id);
  if (!c) return sendJson(res, 404, { error: id + ' 不存在' });
  const jvStale = actionConflict(input, c);
  if (jvStale) return sendJson(res, 409, conflictPayload(jvStale));
  if (!['implementing', 'verify'].includes(c.stage)) {
    return sendJson(res, 400, {
      error: '只能對 implementing 或 verify 加入驗證，目前是 ' + c.stage
    });
  }
  if (c.stage === 'implementing') {
    c.stage = 'verify';
    if (!c.progressNote) c.progressNote = '進入驗證';
  }
  if (!c.reviewers.includes(agent)) c.reviewers = c.reviewers.concat([agent]);
  if (typeof input.note === 'string' && input.note.trim()) {
    c.progressNote = input.note.trim();
  }
  if (typeof input.finding === 'string' && input.finding.trim()) {
    c.evidence.findings = c.evidence.findings.concat([
      '[' + agent + '] ' + input.finding.trim()
    ]);
  }
  const err = validateCard(c);
  if (err) return sendJson(res, 400, { error: err });
  const cardMap = new Map(readAllCards().map((x) => [x.id, x]));
  cardMap.set(c.id, c);
  const depErr = checkDependsOn(c, cardMap);
  if (depErr) return sendJson(res, 400, { error: depErr });
  writeCard(c);
  refreshSnapshot();
  sendJson(res, 200, c);
}

/* ── server ── */

const server = http.createServer(async (req, res) => {
  const pathname = (req.url || '/').split('?')[0];
  try {
    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(INDEX_HTML));
      return;
    }

    if (pathname === '/api/config') {
      if (req.method === 'GET') return sendJson(res, 200, { owner: DEFAULT_OWNER });
      return sendJson(res, 405, { error: 'method not allowed' });
    }

    if (pathname === '/api/status') {
      if (req.method === 'GET') return sendJson(res, 200, withLock(() => refreshSnapshot()));
      return sendJson(res, 405, { error: 'method not allowed' });
    }

    if (pathname === '/api/epics') {
      if (req.method === 'GET') return handleEpics(res);
      return sendJson(res, 405, { error: 'method not allowed' });
    }

    if (pathname === '/api/cards') {
      if (req.method === 'GET') return handleList(res);
      if (req.method === 'PUT') { const b = await readBody(req); return withLock(() => handlePutBulk(res, b)); }
      if (req.method === 'POST') { const b = await readBody(req); return withLock(() => handlePost(res, b)); }
      return sendJson(res, 405, { error: 'method not allowed' });
    }

    const actionMatch = pathname.match(/^\/api\/cards\/([^/]+)\/(claim|release|join-verify)$/);
    if (actionMatch) {
      const id = decodeURIComponent(actionMatch[1]);
      const action = actionMatch[2];
      if (!ID_RE.test(id)) return sendJson(res, 400, { error: 'id 必須符合 ^' + ID_PREFIX + '-\\d{3,}$' });
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
      const body = await readBody(req);
      if (action === 'claim') return withLock(() => handleClaim(res, id, body));
      if (action === 'release') return withLock(() => handleRelease(res, id, body));
      if (action === 'join-verify') return withLock(() => handleJoinVerify(res, id, body));
    }

    const match = pathname.match(/^\/api\/cards\/([^/]+)$/);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (!ID_RE.test(id)) return sendJson(res, 400, { error: 'id 必須符合 ^' + ID_PREFIX + '-\\d{3,}$' });
      if (req.method === 'GET') {
        const card = readAllCards().find(c => c.id === id);
        return sendJson(res, card ? 200 : 404, card || { error: 'card not found' });
      }
      if (req.method === 'PUT') { const b = await readBody(req); return withLock(() => handlePutOne(res, id, b)); }
      if (req.method === 'DELETE') return withLock(() => handleDelete(res, id));
      return sendJson(res, 405, { error: 'method not allowed' });
    }

    sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    if (err instanceof SyntaxError) {
      sendJson(res, 400, { error: 'body 不是合法 JSON：' + err.message });
    } else if (err.statusCode) {
      sendJson(res, err.statusCode, { error: err.message });
    } else {
      sendJson(res, 500, { error: '寫入失敗：' + err.message });
    }
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[kanban] port ${PORT} 已被占用。請先關掉占用的程序（lsof -i :${PORT}）再重新啟動。`);
  } else {
    console.error('[kanban] server 啟動失敗：' + err.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  try {
    refreshSnapshot();
  } catch (err) {
    console.error('[kanban] 初始化 NOW.md / status.json 失敗：' + err.message);
  }
  console.log(`[kanban] 治理看板 → http://${HOST}:${PORT}`);
  console.log(`[kanban] 資料目錄：${CARDS_DIR}`);
  console.log(`[kanban] 現場狀態：${NOW_MD}`);
  console.log(`[kanban] API：GET /api/status · POST /api/cards/:id/claim|release|join-verify`);
});
