/* 2026 교보문고 출판콘텐츠사업단 럭키드로우 · 공통 스크립트 */
const LD_CFG = {
  url: 'https://icpntahtvtcupejdmqux.supabase.co',
  key: 'sb_publishable_1O9c8O1iDUfkTQNSZB8LDA_C-lU4LjH',
  battlePrize: '스페셜 트렌드데이 - 2시간',
  poll: window.LD_POLL || 6000
};
const RM = matchMedia('(prefers-reduced-motion:reduce)').matches;
const TEAM_COLORS = ['#ff5964','#3ddc97','#f3d98b','#ff9f5a','#7cc6fe','#c9a7ff','#ff8fc7','#b7e36a','#5ee7df','#ffd166','#e4a0ff','#9fe0b8'];
const TEAM_NAMES = ['북스', '비욘드', '발견', '영감', '연결', '경험', '원팀'];  /* 팀 이름: ‘북스’팀, ‘비욘드’팀 … */
const teamLabel = k => k < TEAM_NAMES.length ? `‘${TEAM_NAMES[k]}’팀` : `${k + 1}팀`;
const ERR = {BAD_PW:'비밀번호가 맞지 않습니다.',CLOSED:'입장이 마감되었습니다.',EMPTY:'성함을 입력해 주세요.',SPINNING:'추첨이 끝난 뒤에 눌러 주세요.',FULL:'이 상품은 추첨이 끝났습니다.',NO_POOL:'추첨할 수 있는 번호가 없습니다.',NO_TEAM:'먼저 팀을 짜 주세요.',LIVE:'연타전이 진행 중입니다.',NOT_READY:'먼저 ‘대항전 화면’을 눌러 주세요.',NO_PRIZE:'상품을 찾을 수 없습니다.',NO_TIE:'동점인 팀이 없습니다.',TAKEN:'이미 다른 분이 고른 번호입니다.',NOT_WINNER:'이 상품의 당첨자가 아닙니다.',NOT_FOUND:'성함과 번호가 맞는 참가 기록이 없습니다. 다시 확인해 주세요.',DUP_NAME:'같은 이름으로 이미 참여하신 기록이 있습니다.',BAD_NUM:'번호를 골라 주세요.'};
const errMsg = e => { const m = (e && (e.message || e)) + ''; for (const k in ERR) if (m.includes(k)) return ERR[k]; return '연결이 원활하지 않습니다. 잠시 후 다시 시도해 주세요.'; };

const sb = window.supabase.createClient(LD_CFG.url, LD_CFG.key, { realtime: { params: { eventsPerSecond: 60 } } });
const LD = { state: null, players: new Map(), prizes: [], winners: [], off: 0, ready: false, loadedAt: 0 };
function normState(s) { if (!s) return s; for (const k of ['cur', 'battle']) if (typeof s[k] === 'string') { try { s[k] = JSON.parse(s[k]); } catch (e) {} } return s; }
const subs = [];
const onLD = f => subs.push(f);
let emitQ = false;
const emit = () => { if (emitQ) return; emitQ = true; requestAnimationFrame(() => { emitQ = false; subs.forEach(f => f()); }); };

async function ldLoad() {
  try {
    const t0 = Date.now();
    const [s, p, z, w, tn] = await Promise.all([
      sb.from('ld_state').select('*').eq('id', 1).single(),
      sb.from('ld_players').select('*'),
      sb.from('ld_prizes').select('*').order('sort'),
      sb.from('ld_winners').select('*').order('id'),
      sb.rpc('ld_now')
    ]);
    const t1 = Date.now();
    if (s.error || p.error || z.error || w.error) throw (s.error || p.error || z.error || w.error);
    if (typeof tn.data === 'number' && t1 - t0 < 3000) LD.off = tn.data - (t0 + t1) / 2;
    LD.state = normState(s.data); LD.players = new Map(p.data.map(r => [r.id, r])); LD.prizes = z.data; LD.winners = w.data;
    LD.ready = true; LD.loadedAt = Date.now(); emit();
    return true;
  } catch (e) { console.warn('load', e); return false; }
}
/* 참가자 목록은 실시간 방송 대신 짧은 주기로 읽어 옴 (무료 요금제 초당 메시지 한도 보호) */
async function ldLoadPlayers() {
  try { const p = await sb.from('ld_players').select('*'); if (p.error) throw p.error; LD.players = new Map(p.data.map(r => [r.id, r])); emit(); }
  catch (e) { console.warn('players', e); }
}
/* 실시간 연결이 잠깐 끊겨도 진행 상태를 놓치지 않도록 상태 한 줄은 따로 자주 확인 */
async function ldLoadState() {
  try { const s = await sb.from('ld_state').select('*').eq('id', 1).single(); if (s.error) throw s.error;
    const n = normState(s.data); const changed = !LD.state || JSON.stringify(LD.state.cur) !== JSON.stringify(n.cur) || LD.state.phase !== n.phase || JSON.stringify(LD.state.battle) !== JSON.stringify(n.battle) || LD.state.open !== n.open || LD.state.total !== n.total;
    LD.state = n; if (changed) { emit(); ldLoad(); } }
  catch (e) { console.warn('state', e); }
}
/* 상품 사진 미리 받아두기 (당첨 순간에 바로 뜨도록) */
const preloaded = new Set();
function preloadPics() { for (const p of LD.prizes) if (p.img && !preloaded.has(p.img)) { preloaded.add(p.img); const im = new Image(); im.src = p.img; } }
onLD(preloadPics);
function ldLive(playersMs, stateMs) {
  /* 진행 상태 한 줄만 실시간으로 받고, 바뀔 때마다 나머지를 다시 읽음 (접속자가 몰리지 않게 조금씩 시차) */
  let reloadT = null;
  sb.channel('ld-state')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'ld_state' }, e => {
      if (e.new && e.new.id) { LD.state = normState(e.new); emit(); }
      clearTimeout(reloadT); reloadT = setTimeout(ldLoad, 150 + Math.random() * 600); })
    .subscribe(st => { if (st === 'SUBSCRIBED') ldLoad(); });
  ldLoad();
  setInterval(ldLoad, LD_CFG.poll);
  if (stateMs) setInterval(() => { if (!document.hidden && LD.ready) ldLoadState(); }, stateMs);
  (function tick() {
    const ms = typeof playersMs === 'function' ? playersMs() : (playersMs || 2000);
    setTimeout(async () => { if (!document.hidden && LD.ready) await ldLoadPlayers(); tick(); }, ms);
  })();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ldLoad(); });
}
async function rpc(name, args) { const r = await sb.rpc(name, args || {}); if (r.error) throw r.error; return r.data; }

/* ---------- 계산 도우미 ---------- */
const tnow = () => Date.now() + LD.off;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const plist = () => [...LD.players.values()].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
const pname = id => { const p = LD.players.get(id); return p ? p.name : '(삭제됨)'; };
const prizeById = id => LD.prizes.find(p => p.id === id);
function numMap() { const m = new Map(); for (const p of LD.players.values()) if (p.num) m.set(p.num, p); return m; }
function curInfo() {
  const c = LD.state && LD.state.cur; if (!c) return null;
  const raw = c.picks || (c.player_id ? [{ player_id: c.player_id, num: c.num }] : []);
  const gap = c.gap || 900, end = c.start + c.dur, t = tnow();
  const picks = raw.map((p, i) => Object.assign({}, p, { i, at: end + i * gap, shown: t >= end + i * gap }));
  const endAll = end + Math.max(0, picks.length - 1) * gap;
  return Object.assign({}, c, { picks, end, endAll, shownCount: picks.filter(p => p.shown).length,
    status: t < end ? 'spin' : t < endAll ? 'reveal' : 'done' });
}
/* 추첨 연출 중에는 아직 공개 안 된 당첨자를 숨김 */
function shownWinners() {
  const c = curInfo();
  if (!c) return LD.winners;
  /* 번호가 전부 공개되기 전까지는 이번 당첨자와 상품을 숨김 */
  const hidden = c.status === 'done' ? new Set() : new Set(c.picks.map(p => p.player_id));
  return LD.winners.filter(w => !(w.prize_id === c.prize_id && hidden.has(w.player_id)));
}
const winnersOf = pid => shownWinners().filter(w => w.prize_id === pid);
const myWins = id => shownWinners().filter(w => w.player_id === id).map(w => prizeById(w.prize_id)).filter(Boolean);
function battleInfo() {
  const b = (LD.state && LD.state.battle) || { status: 'idle' };
  if (b.status !== 'live') return Object.assign({}, b);
  const t = tnow();
  return Object.assign({}, b, { status: t < b.go_at ? 'count' : t < b.end_at ? 'go' : 'tally' });
}
function teams() {
  const m = new Map();
  for (const p of plist()) if (p.team !== null && p.team !== undefined) { if (!m.has(p.team)) m.set(p.team, []); m.get(p.team).push(p); }
  return [...m.keys()].sort((a, b) => a - b).map(k => ({ id: k, name: teamLabel(k), color: TEAM_COLORS[k % TEAM_COLORS.length], members: m.get(k) }));
}
/* 결승전이면 해당 팀만 참여 */
function inBattle(teamId) { const b = (LD.state && LD.state.battle) || {}; return !Array.isArray(b.teams) || b.teams.includes(teamId); }
const tieOf = b => Array.isArray(b && b.tie) && b.tie.length > 1 ? b.tie : null;
const tieNames = ids => ids.map(teamLabel).join(' · ');
function teamScores() {
  return teams().filter(t => inBattle(t.id)).map(t => { const live = t.members.filter(p => !p.absent && !p.proxy); const sum = live.reduce((a, p) => a + p.taps, 0); return { t, sum, avg: live.length ? sum / live.length : 0 }; })
    .sort((a, b) => b.avg - a.avg || b.sum - a.sum || a.t.id - b.t.id);
}
const teamNames = t => t.members.map(p => esc(p.name)).join(' · ');

/* ---------- 화면 갱신 도우미 ---------- */
function setH(el, h) { if (el && el._h !== h) { el.innerHTML = h; el._h = h; } }
function setT(root, sel, v) { const el = root.querySelector(sel); v = String(v); if (el && el.textContent !== v) el.textContent = v; }
function scene(el, key, build, patch) { if (el._k !== key) { el._k = key; el.innerHTML = build(); } if (patch) patch(el); }
function zoom(el) { if (!RM && el.animate) el.animate([{ transform: 'scale(2.4)', opacity: 0, filter: 'blur(12px)' }, { transform: 'scale(1)', opacity: 1, filter: 'blur(0)' }], { duration: 650, easing: 'cubic-bezier(.2,.9,.3,1.15)' }); }
function photo(el) { /* 사진이 실제로 있을 때만 액자를 보여줌 */
  el.querySelectorAll('[data-pic] img').forEach(im => {
    const ok = () => im.parentElement.classList.add('has');
    if (im.complete && im.naturalWidth) ok(); else im.addEventListener('load', ok, { once: true });
  });
}
const picHTML = (pr, cls) => pr && pr.img ? `<div class="${cls}" data-pic><img src="${esc(pr.img)}" alt="${esc(pr.name)}"></div>` : '';

/* ---------- 불꽃놀이 ---------- */
class FX {
  constructor(c) { this.c = c; this.x = c.getContext('2d'); this.ps = []; this.rk = []; this.on = false; }
  fit() { const r = this.c.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1); const w = Math.round(r.width * d), h = Math.round(r.height * d); if (this.c.width !== w || this.c.height !== h) { this.c.width = w; this.c.height = h; } this.d = d; this.w = r.width; this.h = r.height; }
  launch(delay, fx, fy) { setTimeout(() => { this.fit(); if (!this.w) return; const ty = fy * this.h; this.rk.push({ x: fx * this.w, y: this.h, vx: (Math.random() - .5) * 1.4, vy: -Math.sqrt(2 * .16 * (this.h - ty)) }); this.go(); }, delay); }
  boom(x, y) {
    const pals = [['#ff4d5a', '#ffd0d4'], ['#3fd68f', '#d6ffe9'], ['#f3d98b', '#fff6d8'], ['#ffffff', '#f3d98b']];
    const pal = pals[Math.floor(Math.random() * pals.length)], n = 90 + Math.floor(Math.random() * 40), sp = (3 + Math.random() * 2.6) * Math.max(1, this.h / 700);
    for (let i = 0; i < n; i++) { const a = Math.PI * 2 * i / n + Math.random() * .08, s = sp * (.5 + Math.random() * .55);
      this.ps.push({ k: 'f', x, y, px: x, py: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, l: 1, dc: .009 + Math.random() * .011, c: Math.random() < .25 ? pal[1] : pal[0], r: 1.4 + Math.random() * 1.3, tw: Math.random() < .35 }); }
    for (let i = 0; i < 18; i++) this.ps.push({ k: 'f', x, y, px: x, py: y, vx: (Math.random() - .5) * 1.5, vy: (Math.random() - .5) * 1.5, l: 1, dc: .03, c: '#fffbe8', r: 3, tw: false });
  }
  confetti(n) { this.fit(); const cols = ['#d9b25f', '#f3d98b', '#c1272d', '#1f8a5b', '#fbf6ec'];
    for (let i = 0; i < n; i++) this.ps.push({ k: 'c', x: Math.random() * this.w, y: -20 - Math.random() * this.h * .6, vx: (Math.random() - .5) * 1.4, vy: 1.4 + Math.random() * 2.4, l: 1, dc: .0025 + Math.random() * .003, c: cols[i % cols.length], r: 6 + Math.random() * 6, a: Math.random() * 6, va: (Math.random() - .5) * .25 });
    this.go(); }
  show(level) { if (RM) return; const big = level === 'big', n = big ? 8 : level === 'small' ? 2 : 4;
    for (let i = 0; i < n; i++) this.launch(i * (big ? 340 : 420) + Math.random() * 160, .12 + Math.random() * .76, .12 + Math.random() * .3);
    this.confetti(big ? 160 : level === 'small' ? 40 : 90); }
  go() { if (this.on) return; this.on = true; const step = () => { this.frame(); if (this.ps.length || this.rk.length) requestAnimationFrame(step); else { this.on = false; this.x.setTransform(1, 0, 0, 1, 0, 0); this.x.clearRect(0, 0, this.c.width, this.c.height); } }; requestAnimationFrame(step); }
  frame() {
    this.fit(); const x = this.x; x.setTransform(this.d, 0, 0, this.d, 0, 0); x.clearRect(0, 0, this.w, this.h);
    x.globalCompositeOperation = 'lighter'; x.lineCap = 'round';
    this.rk = this.rk.filter(r => { r.x += r.vx; r.y += r.vy; r.vy += .16;
      x.globalAlpha = 1; x.fillStyle = '#fff3c4'; x.beginPath(); x.arc(r.x, r.y, 2.4, 0, 7); x.fill();
      this.ps.push({ k: 'f', x: r.x, y: r.y, px: r.x, py: r.y, vx: (Math.random() - .5) * .7, vy: Math.random() * .8, l: .8, dc: .035, c: '#f3d98b', r: 1.3, tw: false });
      if (r.vy >= -.5) { this.boom(r.x, r.y); return false; } return true; });
    for (const p of this.ps) { if (p.k !== 'f') continue; p.px = p.x; p.py = p.y; p.x += p.vx; p.y += p.vy; p.vx *= .982; p.vy = p.vy * .982 + .045; p.l -= p.dc;
      x.globalAlpha = Math.max(0, p.l) * (p.tw ? .45 + .55 * Math.abs(Math.sin(p.l * 40)) : 1); x.strokeStyle = p.c; x.lineWidth = p.r;
      x.beginPath(); x.moveTo(p.px - (p.x - p.px) * 2, p.py - (p.y - p.py) * 2); x.lineTo(p.x, p.y); x.stroke(); }
    x.globalCompositeOperation = 'source-over';
    for (const p of this.ps) { if (p.k !== 'c') continue; p.x += p.vx + Math.sin(p.a) * .7; p.y += p.vy; p.a += p.va; p.l -= p.dc;
      x.globalAlpha = Math.min(1, Math.max(0, p.l) * 3); x.save(); x.translate(p.x, p.y); x.rotate(p.a); x.scale(1, Math.cos(p.a * 1.7)); x.fillStyle = p.c; x.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2); x.restore(); }
    x.globalAlpha = 1; this.ps = this.ps.filter(p => p.l > 0 && p.y < this.h + 40);
  }
}

/* ---------- 전구 줄과 눈 ---------- */
function xmasDecor(lightsEl, snowCanvas) {
  if (lightsEl) {
    const y = x => 6 + 30 * Math.abs(Math.sin(Math.PI * x / 250));
    let pts = ''; for (let x = 0; x <= 1000; x += 10) pts += `${x},${y(x).toFixed(1)} `;
    const cols = ['#ff4d5a', '#3ddc97', '#f3d98b', '#fff6d8']; let bulbs = '';
    for (let i = 0; i < 32; i++) { const x = 15 + i * 970 / 31; bulbs += `<span class="bulb" style="left:${x / 10}%;top:${(y(x) * 58 / 60).toFixed(1)}px;--c:${cols[i % 4]};--d:${(-Math.random() * 2.4).toFixed(2)}s"></span>`; }
    lightsEl.innerHTML = `<svg viewBox="0 0 1000 60" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="#2c1e0e" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>` + bulbs;
  }
  if (snowCanvas) {
    const c = snowCanvas, x = c.getContext('2d'); let fl = [];
    const fit = () => { const r = c.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1); if (c.width !== Math.round(r.width * d) || c.height !== Math.round(r.height * d)) { c.width = Math.round(r.width * d); c.height = Math.round(r.height * d); } x.setTransform(d, 0, 0, d, 0, 0); return r; };
    const draw = move => { const r = fit(); if (!fl.length) fl = Array.from({ length: 110 }, () => ({ x: Math.random() * r.width, y: Math.random() * r.height, s: .6 + Math.random() * 2.4, v: .25 + Math.random() * .7, p: Math.random() * 6 }));
      x.clearRect(0, 0, r.width, r.height);
      for (const f of fl) { if (move) { f.y += f.v; f.p += .01; f.x += Math.sin(f.p) * .35; if (f.y > r.height + 5) { f.y = -5; f.x = Math.random() * r.width; } }
        x.globalAlpha = .25 + f.s / 4; x.fillStyle = '#fff'; x.beginPath(); x.arc(f.x, f.y, f.s, 0, 7); x.fill(); } };
    if (RM) draw(false); else (function s() { draw(true); requestAnimationFrame(s); })();
  }
}
