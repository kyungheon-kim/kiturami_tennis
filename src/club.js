// Club rules and state changes (pure functions, no I/O). Used by the server; tested with Node.
//
// State (kept by the server, sent to every controller page):
//   players:    [{id, name, elo, guest}]  from the club site (guest = 1..3 for *게스트1..3, else 0)
//   playersAt:  ms
//   attendance: {date: [id]}
//   guests:     {date: {slot: name}}
//   assign:     {date: {id: "purple"|"blue"}}   manual court moves on the 배치 page (otherwise by ELO)
//   arrivals:   {date: {id: {t: ms, excused: bool, log: [{at, text}]}}}   when each person was checked in
//   courts:     {purple|blue: {slots:[id|null x4], mode, record, started, a, b, startedAt}}
//   settings:   {siteUrl, siteSync}
//   nextId
// Matches are stored one per key by the server: {id, date, court, createdAt, teamA, teamB, a, b, mode,
//   guestNames, sync, syncError, videoKey, videoState, youtubeId, videoError}

export const COURTS = ["purple", "blue"];
export const COURT_LABEL = { purple: "보라", blue: "파랑" };
export const MODES = { FOUR: { label: "4게임 (2:2 시작)", start: 2 }, FULL: { label: "6게임 (0:0 시작)", start: 0 } };
const TARGET = 6;

export function today(now = Date.now()) {
  // Club dates are Korean dates.
  return new Date(now + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

export function emptyCourt(mode = "FOUR", record = true) {
  const s = MODES[mode].start;
  return { slots: [null, null, null, null], mode, record, started: false, a: s, b: s, startedAt: 0 };
}

export function initialState(siteUrl = "https://snt.o-r.kr") {
  return {
    players: [],
    playersAt: 0,
    attendance: {},
    guests: {},
    assign: {},
    arrivals: {},
    courts: { purple: emptyCourt(), blue: emptyCourt() },
    settings: { siteUrl, siteSync: false },
    nextId: 1,
  };
}

// ---------------------------------------------------------------- lateness
// Saturdays only. Play starts at 20:00 with 5 minutes' grace: minutes are counted from 20:05,
// seconds are dropped (20:07:40 = 2 minutes). 500 won a minute, members only.
export const LATE = { day: 6, start: "20:00", graceMin: 5, wonPerMin: 500 };
const KST = 9 * 3600_000;

export function kstMs(date, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return Date.parse(date + "T00:00:00Z") - KST + (h * 60 + m) * 60_000;
}
export function kstClock(ms) {
  return new Date(ms + KST).toISOString().slice(11, 16);
}
export function isLateDay(date) {
  return new Date(date + "T00:00:00Z").getUTCDay() === LATE.day;
}
export function lateInfo(st, date, id) {
  const p = player(st, id);
  const a = ((st.arrivals || {})[date] || {})[id];
  if (!p || p.guest || !a || !isLateDay(date)) return { min: 0, fine: 0, excused: false, t: a ? a.t : 0 };
  const from = kstMs(date, LATE.start) + LATE.graceMin * 60_000;
  const min = Math.max(0, Math.floor((a.t - from) / 60_000));
  return { min, fine: a.excused ? 0 : min * LATE.wonPerMin, excused: !!a.excused, t: a.t, edited: (a.log || []).length > 0 };
}
export function lateList(st, date) {
  return Object.keys((st.arrivals || {})[date] || {}).map(Number)
    .map((id) => ({ id, name: (player(st, id) || {}).name, ...lateInfo(st, date, id) }))
    .filter((r) => r.name && r.min > 0)
    .sort((a, b) => b.min - a.min);
}

// ---------------------------------------------------------------- scoring rules

export function isFinished(a, b, mode) {
  const s = MODES[mode].start;
  return (a === TARGET && b >= s && b < TARGET) || (b === TARGET && a >= s && a < TARGET);
}

/** Scores are entered freely (0..6 each, starting at 2:2); the site expects one team on 6. */
export function isValidScore(a, b) {
  return Number.isInteger(a) && Number.isInteger(b) && a >= 0 && a <= TARGET && b >= 0 && b <= TARGET && !(a === TARGET && b === TARGET);
}

/** 5:5 → a 5-point tiebreak decides it; the winner is recorded 6:5. */
export function isTiebreak(a, b) {
  return Math.max(a, b) === TARGET && Math.min(a, b) === TARGET - 1;
}

/** True for a normal finished set: one team on 6, the other below. */
export function isNormalFinish(a, b) {
  return (a === TARGET && b < TARGET) || (b === TARGET && a < TARGET);
}

export function scoreLabel(a, b) {
  return Math.max(a, b) === TARGET && Math.min(a, b) === TARGET - 1 ? `${a}-${b} (TB)` : `${a}-${b}`;
}

// ---------------------------------------------------------------- names

export function player(st, id) {
  return st.players.find((p) => p.id === id) || null;
}

/** "김철수" for members, "게스트1 (홍길동)" for named guests. */
export function displayName(st, id, date) {
  const p = player(st, id);
  if (!p) return "#" + id;
  if (!p.guest) return p.name;
  const g = (st.guests[date] || {})[p.guest];
  return g ? `게스트${p.guest} (${g})` : `게스트${p.guest}`;
}

/** YouTube title: "YYMMDD NAME1 NAME2 VS NAME3 NAME4"; guests by their real name when entered. */
export function videoTitle(st, court, date) {
  const s = st.courts[court].slots;
  const name = (id) => {
    if (id == null) return "?";
    const p = player(st, id);
    if (!p) return "#" + id;
    if (!p.guest) return p.name;
    const g = (st.guests[date] || {})[p.guest];
    return g ? g.trim() : `게스트${p.guest}`;
  };
  return `${date.replace(/-/g, "").slice(2)} ${name(s[0])} ${name(s[1])} VS ${name(s[2])} ${name(s[3])}`;
}

/** Final title once the score is known: "YYMMDD NAME1 NAME2 6 vs 4 NAME3 NAME4" (team A score first). */
export function finalTitle(st, m) {
  const name = (id) => {
    const p = player(st, id);
    if (!p) return "#" + id;
    if (!p.guest) return p.name;
    const g = (m.guestNames || {})[p.guest];
    return g ? g.trim() : `게스트${p.guest}`;
  };
  return `${m.date.replace(/-/g, "").slice(2)} ${name(m.teamA[0])} ${name(m.teamA[1])} ${m.a} vs ${m.b} ${name(m.teamB[0])} ${name(m.teamB[1])}`;
}

export function videoKey(court, startedAt) {
  return `${court}-${startedAt}`;
}

export function busyIds(st) {
  const out = new Set();
  for (const c of COURTS) for (const id of st.courts[c].slots) if (id != null) out.add(id);
  return out;
}

// ---------------------------------------------------------------- club site

export function parsePlayers(html) {
  const sel = html.match(/<select[^>]*name\s*=\s*["']homeFirstPlayerId["'][^>]*>([\s\S]*?)<\/select>/i);
  if (!sel) throw new Error("선수 목록을 찾을 수 없습니다 (사이트 구조가 바뀌었을 수 있음)");
  const unescape = (s) =>
    s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ");
  const players = [];
  for (const m of sel[1].matchAll(/<option[^>]*value\s*=\s*["']?(\d+)["']?[^>]*>([\s\S]*?)<\/option>/gi)) {
    const id = Number(m[1]);
    if (id <= 0) continue;
    const text = unescape(m[2].replace(/<[^>]+>/g, "")).trim();
    const ne = text.match(/^(.*?)\s*\((\d+)\)\s*$/);
    const name = (ne ? ne[1] : text).trim();
    const elo = ne ? Number(ne[2]) : 1000;
    const g = name.match(/^\*?\s*게스트\s*(\d+)$/);
    players.push({ id, name, elo, guest: g ? Number(g[1]) : 0 });
  }
  if (!players.length) throw new Error("선수 목록이 비어 있습니다");
  return players;
}

// Season ranking page (/elo/season): columns 순위 이름 ELO 증감 승점 승 패 승률.
// Read as a stream of cell texts, so it works whether the page uses <table>, <div>s or plain text.
// Names may carry markers ("*" = fewer than 12 games, 🏆 …), which are dropped.
export function cleanName(n) {
  return String(n).replace(/[*\u2600-\u27BF\uFE0F\u200D]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|\uD83E[\uDC00-\uDFFF]/g, "").replace(/\s+/g, " ").trim();
}
export function parseSeason(html) {
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, "\n").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\|/g, "\n");
  const tokens = text.split("\n").map((t) => t.trim()).filter((t) => (t && cleanName(t) !== "" || /^[▲▼-]?\s*\d/.test(t)) && !/^:?-{2,}:?$/.test(t));
  const HEAD = ["순위", "이름", "ELO", "증감", "승점", "승", "패", "승률"];
  let i = tokens.findIndex((t, k) => HEAD.every((h, j) => tokens[k + j] === h));
  if (i < 0) throw new Error("시즌 순위표 머리글을 찾을 수 없습니다");
  i += HEAD.length;
  const rows = [];
  while (i + 5 < tokens.length && /^\d+$/.test(tokens[i])) {
    // 순위 이름 ELO 증감 승점 승 패 승률 — 증감 may be empty, so find ELO (number) after the name
    const name = cleanName(tokens[i + 1]);
    let k = i + 2;
    const elo = tokens[k++];
    if (!/^\d+$/.test(elo)) break;
    if (/^[▲▼+\-–]|^0$/.test(tokens[k]) && /^\d+$/.test(tokens[k + 1]) && /^\d+$/.test(tokens[k + 2]) && /^\d+$/.test(tokens[k + 3])) k++;
    const pts = parseInt(tokens[k], 10), w = parseInt(tokens[k + 1], 10), l = parseInt(tokens[k + 2], 10);
    if ([pts, w, l].some(Number.isNaN)) break;
    k += 3;
    if (/%$/.test(tokens[k] || "")) k++;
    if (name) rows.push({ name, pts, games: w + l });
    i = k;
  }
  if (!rows.length) throw new Error("시즌 순위표가 비어 있습니다");
  return { label: "", rows };
}

// Season list on /elo/season: <select name="seasonId"> with the current season selected.
export function parseSeasonList(html) {
  const sel = html.match(/<select[^>]*name=["']?seasonId["']?[^>]*>([\s\S]*?)<\/select>/i);
  if (!sel) throw new Error("시즌 목록을 찾을 수 없습니다");
  return [...sel[1].matchAll(/<option([^>]*)>([^<]*)<\/option>/gi)].map((m) => ({
    id: (m[1].match(/value=["']?([^"'\s>]+)/i) || [])[1] || "",
    label: m[2].trim(),
    selected: /\bselected\b/i.test(m[1]),
  })).filter((o) => o.id);
}
// The season just before the selected (current) one, in the site's own order.
export function previousSeason(list) {
  const i = list.findIndex((o) => o.selected);
  return i > 0 ? list[i - 1] : null;
}
// "2026년 09~10월" / "2025 11월~12월" -> "2026년 09~10월" / "2025년 11월~12월"
export function prettySeason(label) {
  const m = String(label).match(/^(\d{4})\s*년?\s*(.+)$/);
  return m ? `${m[1]}년 ${m[2]}` : String(label);
}

// Club seasons are two months long: 1~2월, 3~4월, … 11~12월.
export function seasonLabel(now = Date.now()) {
  const d = new Date(now + 9 * 3600_000), y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, a = m % 2 ? m : m - 1;
  const two = (x) => String(x).padStart(2, "0");
  return `${y}년 ${two(a)}~${two(a + 1)}월`;
}

export const MIN_GAMES_A = 8;

// Intro groups: every member (guests excluded), ranked by season points, then games played.
// The top 30 % are group A. Names are shown without the family name unless that makes two people look alike.
export function introGroups(players, season) {
  const by = new Map(((season && season.rows) || []).map((r) => [cleanName(r.name), r]));
  const list = players.filter((p) => !p.guest).map((p) => {
    const r = by.get(cleanName(p.name));
    return { name: p.name, pts: r ? r.pts : 0, games: r ? r.games : 0 };
  });
  list.sort((a, b) => b.pts - a.pts || b.games - a.games || a.name.localeCompare(b.name, "ko"));
  const short = (n) => (n.length >= 3 ? n.slice(1) : n);
  const count = {};
  for (const m of list) count[short(m.name)] = (count[short(m.name)] || 0) + 1;
  const show = (m) => (count[short(m.name)] > 1 ? m.name : short(m.name));
  // Group A: the top 30 % of all members, but only people with at least 8 games this season.
  const nA = list.length ? Math.max(1, Math.round(list.length * 0.3)) : 0;
  const A = list.filter((m) => m.games >= MIN_GAMES_A).slice(0, nA);
  const inA = new Set(A);
  return {
    label: (season && season.label) || seasonLabel(),
    hasSeason: !!(season && season.rows && season.rows.length),
    A: A.map(show),
    B: list.filter((m) => !inA.has(m)).map(show),
  };
}

export function resultForm(m) {
  return new URLSearchParams({
    sntMode: "false",
    homeFirstPlayerId: String(m.teamA[0]),
    homeSecondPlayerId: String(m.teamA[1]),
    homeTeamScore: String(m.a),
    awayFirstPlayerId: String(m.teamB[0]),
    awaySecondPlayerId: String(m.teamB[1]),
    awayTeamScore: String(m.b),
  }).toString();
}

// ---------------------------------------------------------------- actions
//
// apply(state, action, ctx) -> {state, error?, match?, effect?}
//   ctx = {date, now}
//   match:  a newly saved match (the server stores it and sends it to the site)
//   effect: {camera: "start"|"stop"|"cancel", court, key, title}

const fail = (state, error) => ({ state, error });

export function apply(st0, act, ctx) {
  const st = structuredClone(st0);
  if (!st.assign) st.assign = {};
  const date = ctx.date;
  const c = act.court;
  const court = COURTS.includes(c) ? st.courts[c] : null;
  const att = () => new Set(st.attendance[date] || []);
  const setAtt = (s) => (st.attendance[date] = [...s]);
  if (!st.arrivals) st.arrivals = {};
  // First check-in of the day counts; leaving and coming back keeps the first time.
  const arrive = (id) => {
    if (!st.arrivals[date]) {               // keep about four months of check-in times
      for (const d of Object.keys(st.arrivals)) if (d < today((ctx.now || Date.now()) - 120 * 86400_000)) delete st.arrivals[d];
    }
    const day = (st.arrivals[date] = st.arrivals[date] || {});
    if (!day[id]) day[id] = { t: ctx.now || Date.now(), excused: false, log: [] };
  };

  switch (act.type) {
    case "attend": {
      const id = act.id;
      if (!player(st, id)) return fail(st0, "없는 선수입니다");
      const s = att();
      if (s.has(id)) {
        if (busyIds(st).has(id)) return fail(st0, "코트에 배치된 선수는 결석 처리할 수 없습니다");
        s.delete(id);
      } else { s.add(id); arrive(id); }
      setAtt(s);
      return { state: st };
    }
    case "arrival": {
      const id = act.id;
      const p = player(st, id);
      if (!p) return fail(st0, "없는 선수입니다");
      if (!att().has(id)) return fail(st0, "출석하지 않은 선수입니다");
      arrive(id);
      const a = st.arrivals[date][id];
      const when = kstClock(ctx.now || Date.now());
      if (act.time != null) {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(act.time)) return fail(st0, "시각을 HH:MM으로 입력하세요");
        const before = kstClock(a.t);
        if (before === act.time) return { state: st };
        a.t = kstMs(date, act.time);
        a.log.push({ at: ctx.now || Date.now(), kind: "time", from: before, to: act.time, text: `${when}에 고침: 도착 ${before} → ${act.time}` });
      }
      if (act.excused != null && !!act.excused !== a.excused) {
        a.excused = !!act.excused;
        a.log.push({ at: ctx.now || Date.now(), kind: "excuse", on: a.excused, text: `${when}에 ${a.excused ? "지각 아님으로 처리" : "지각 다시 적용"}` });
      }
      return { state: st };
    }
    case "addGuest": {
      const name = String(act.name || "").trim().slice(0, 20);
      if (!name) return fail(st0, "게스트 이름을 입력하세요");
      const g = st.guests[date] || {};
      const slots = st.players.filter((p) => p.guest).sort((x, y) => x.guest - y.guest);
      const free = slots.find((p) => !g[p.guest]);
      if (!free) return fail(st0, "게스트는 최대 3명입니다 (사이트 게스트 자리 3개)");
      g[free.guest] = name;
      st.guests[date] = g;
      const s = att();
      s.add(free.id);
      setAtt(s);
      return { state: st };
    }
    case "removeGuest": {
      const p = st.players.find((x) => x.guest === act.slot);
      if (!p) return fail(st0, "없는 게스트입니다");
      if (busyIds(st).has(p.id)) return fail(st0, "코트에 배치된 게스트는 뺄 수 없습니다");
      const g = { ...(st.guests[date] || {}) };
      delete g[act.slot];
      st.guests[date] = g;
      const s = att();
      s.delete(p.id);
      setAtt(s);
      return { state: st };
    }
    case "slot": {
      if (!court) return fail(st0, "코트를 선택하세요");
      if (court.started) return fail(st0, "경기 중에는 선수를 바꿀 수 없습니다");
      const i = act.index;
      if (!(i >= 0 && i < 4)) return fail(st0, "잘못된 자리");
      const id = act.id == null ? null : act.id;
      if (id != null) {
        if (!player(st, id)) return fail(st0, "없는 선수입니다");
        for (const other of COURTS) {
          if (other !== c && st.courts[other].slots.includes(id)) return fail(st0, `${COURT_LABEL[other]} 코트에 이미 있는 선수입니다`);
        }
        const prev = court.slots.indexOf(id);
        if (prev >= 0) court.slots[prev] = null;     // moving within the court
        const s = att();
        s.add(id);
        setAtt(s);
      }
      court.slots[i] = id;
      return { state: st };
    }
    case "fill": {
      if (!court) return fail(st0, "코트를 선택하세요");
      if (court.started) return fail(st0, "경기 중입니다");
      const ids = [...(act.a || []), ...(act.b || [])];
      if (ids.length !== 4 || new Set(ids).size !== 4 || ids.some((id) => !player(st, id))) return fail(st0, "선수 4명이 필요합니다");
      for (const other of COURTS) {
        if (other !== c && ids.some((id) => st.courts[other].slots.includes(id))) return fail(st0, "다른 코트에 있는 선수가 포함되어 있습니다");
      }
      court.slots = ids;
      const s = att();
      for (const id of ids) { if (!s.has(id)) arrive(id); s.add(id); }
      setAtt(s);
      return { state: st };
    }
    case "clear": {
      if (!court) return fail(st0, "코트를 선택하세요");
      if (court.started) return fail(st0, "경기 중입니다");
      court.slots = [null, null, null, null];
      return { state: st };
    }
    case "mode": {
      if (!court || !MODES[act.mode]) return fail(st0, "잘못된 방식");
      if (court.started) return fail(st0, "경기 중에는 방식을 바꿀 수 없습니다");
      court.mode = act.mode;
      court.a = court.b = MODES[act.mode].start;
      return { state: st };
    }
    case "record": {
      if (!court) return fail(st0, "코트를 선택하세요");
      if (court.started) return fail(st0, "경기 중에는 녹화 설정을 바꿀 수 없습니다");
      court.record = !!act.on;
      return { state: st };
    }
    case "start": {
      if (!court) return fail(st0, "코트를 선택하세요");
      if (court.started) return fail(st0, "이미 경기 중입니다");
      if (court.slots.some((x) => x == null) || new Set(court.slots).size !== 4) return fail(st0, "선수 4명을 모두 넣어 주세요");
      court.started = true;
      court.mode = "FOUR";
      court.a = court.b = 2;
      court.startedAt = ctx.now;
      const effect = court.record
        ? { camera: "start", court: c, key: videoKey(c, ctx.now), title: videoTitle(st, c, date), description: `Kiturami Tennis · ${COURT_LABEL[c]} 코트 · ${date}` }
        : null;
      return { state: st, effect };
    }
    case "score": {
      if (!court || !court.started) return fail(st0, "경기 중이 아닙니다");
      if (!isValidScore(act.a, act.b)) return fail(st0, "점수는 0~6 사이입니다");
      court.a = act.a;
      court.b = act.b;
      return { state: st };
    }
    case "cancel": {
      if (!court || !court.started) return fail(st0, "경기 중이 아닙니다");
      const key = videoKey(c, court.startedAt);
      const rec = court.record;
      court.started = false;
      court.a = court.b = MODES[court.mode].start;
      court.startedAt = 0;
      return { state: st, effect: rec ? { camera: "cancel", court: c, key } : null };
    }
    case "finish": {
      if (!court || !court.started) return fail(st0, "경기 중이 아닙니다");
      const g = st.guests[date] || {};
      const guestNames = {};
      for (const id of court.slots) {
        const p = player(st, id);
        if (p && p.guest && g[p.guest]) guestNames[p.guest] = g[p.guest];
      }
      const key = videoKey(c, court.startedAt);
      const match = {
        id: st.nextId,
        date,
        court: c,
        createdAt: ctx.now,
        teamA: court.slots.slice(0, 2),
        teamB: court.slots.slice(2),
        a: court.a,
        b: court.b,
        mode: court.mode,
        guestNames,
        sync: st.settings.siteSync ? "PENDING" : "OFF",
        syncError: null,
        videoKey: court.record ? key : null,
        videoState: court.record ? "recording" : null,
        youtubeId: null,
        videoError: null,
      };
      st.nextId += 1;
      const s = att();
      for (const id of court.slots) s.add(id);
      setAtt(s);
      st.courts[c] = emptyCourt(court.mode, court.record);
      return { state: st, match, effect: court.record ? { camera: "stop", court: c, key } : null };
    }
    case "assign": {
      // Move a present player to the other court's group (court = null: back to the ELO split).
      if (!player(st, act.id)) return fail(st0, "없는 선수입니다");
      const a = { ...(st.assign[date] || {}) };
      if (act.court == null) delete a[act.id];
      else if (COURTS.includes(act.court)) a[act.id] = act.court;
      else return fail(st0, "잘못된 코트");
      st.assign[date] = a;
      return { state: st };
    }
    case "assignReset": {
      st.assign[date] = {};
      return { state: st };
    }
    case "siteSync": {
      st.settings.siteSync = !!act.on;
      return { state: st };
    }
    default:
      return fail(st0, "알 수 없는 동작: " + act.type);
  }
}

// ---------------------------------------------------------------- next-match suggestion

/** Present players not on any court. */
export function waiting(st, date) {
  const busy = busyIds(st);
  return (st.attendance[date] || []).filter((id) => !busy.has(id) && player(st, id));
}

/**
 * Today's players split by ELO: the higher half plays on blue, the lower half on purple.
 * With an odd number, blue gets the extra player. Ties are broken by site id so every phone agrees.
 */
export function courtGroups(st, date) {
  const present = (st.attendance[date] || []).filter((id) => player(st, id));
  const sorted = present.sort((x, y) => (player(st, y).elo - player(st, x).elo) || x - y);
  const nBlue = Math.ceil(sorted.length / 2);
  const manual = (st.assign && st.assign[date]) || {};
  const out = { blue: [], purple: [] };
  sorted.forEach((id, i) => out[manual[id] || (i < nBlue ? "blue" : "purple")].push(id));
  return out;
}

/**
 * Next doubles match from `candidates`: the 4 with the fewest matches today (random among ties),
 * split into the two teams with the closest ELO, avoiding partners who already played together today.
 */
export function suggest(st, matches, date, candidates, rnd = Math.random) {
  if (candidates.length < 4) return null;
  const todays = matches.filter((m) => m.date === date);
  const played = (id) => todays.filter((m) => m.teamA.includes(id) || m.teamB.includes(id)).length;
  const shuffled = shuffle([...candidates], rnd);
  const chosen = shuffled.sort((x, y) => played(x) - played(y)).slice(0, 4);
  const elo = (id) => (player(st, id) || {}).elo || 1000;
  const partnered = (x, y) =>
    todays.filter((m) => (m.teamA.includes(x) && m.teamA.includes(y)) || (m.teamB.includes(x) && m.teamB.includes(y))).length;
  const [p0, p1, p2, p3] = chosen;
  const options = shuffle(
    [
      [[p0, p1], [p2, p3]],
      [[p0, p2], [p1, p3]],
      [[p0, p3], [p1, p2]],
    ],
    rnd,
  );
  let best = null;
  let bestCost = Infinity;
  for (const [a, b] of options) {
    const cost = Math.abs(elo(a[0]) + elo(a[1]) - elo(b[0]) - elo(b[1])) + 40 * (partnered(a[0], a[1]) + partnered(b[0], b[1]));
    if (cost < bestCost) {
      bestCost = cost;
      best = { a, b };
    }
  }
  return best;
}

function shuffle(arr, rnd) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
