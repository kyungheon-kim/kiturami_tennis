import assert from "node:assert/strict";
import * as C from "../src/club.js";

const html = `<select id="homeFirstPlayerId" class="form-select" required name="homeFirstPlayerId">
  <option value="0" selected="selected">선수 선택</option>
  <option value="18">가나다 (1144)</option><option value="21">김철수 (909)</option>
  <option value="1">이상훈 (1550)</option><option value="2">박&amp;최 (1088)</option>
  <option value="3">C (1100)</option><option value="4">D (1000)</option>
  <option value="15">*게스트1 (1000)</option><option value="16">*게스트2 (1000)</option><option value="17">*게스트3 (1000)</option>
</select>`;
const players = C.parsePlayers(html);
assert.equal(players.length, 9);
assert.deepEqual(players[1], { id: 21, name: "김철수", elo: 909, guest: 0 });
assert.equal(players[3].name, "박&최");
assert.equal(players[6].guest, 1);

const ctx = { date: "2026-12-19", now: 1000 };
let st = C.initialState(); st.players = players;
const ok = (r) => { assert.equal(r.error, undefined, r.error); return r; };
st = ok(C.apply(st, { type: "addGuest", name: "홍길동" }, ctx)).state;
assert.equal(C.displayName(st, 15, ctx.date), "게스트1 (홍길동)");
st = ok(C.apply(st, { type: "addGuest", name: "둘" }, ctx)).state;
st = ok(C.apply(st, { type: "addGuest", name: "셋" }, ctx)).state;
assert.ok(C.apply(st, { type: "addGuest", name: "넷" }, ctx).error);

st = ok(C.apply(st, { type: "fill", court: "purple", a: [21, 1], b: [18, 15] }, ctx)).state;
assert.ok(C.apply(st, { type: "slot", court: "blue", index: 0, id: 21 }, ctx).error, "player on two courts");
assert.ok(C.apply(st, { type: "attend", id: 21 }, ctx).error, "busy player can't leave");
assert.equal(C.videoTitle(st, "purple", ctx.date), "261219 김철수 이상훈 VS 가나다 홍길동");

let r = ok(C.apply(st, { type: "start", court: "purple" }, { ...ctx, now: 5000 }));
assert.deepEqual(r.effect.camera, "start"); assert.equal(r.effect.key, "purple-5000");
st = r.state;
assert.equal(st.courts.purple.a, 2);
assert.ok(C.apply(st, { type: "score", court: "purple", a: 7, b: 2 }, ctx).error, "max 6");
assert.ok(C.apply(st, { type: "score", court: "purple", a: 2, b: -1 }, ctx).error, "min 0");
// 6 on one side doesn't block the other side; 0 is allowed
assert.equal(C.apply(st, { type: "score", court: "purple", a: 6, b: 0 }, ctx).error, undefined);
assert.ok(C.apply(st, { type: "score", court: "purple", a: 6, b: 6 }, ctx).error, "6:6 impossible");
assert.ok(C.isTiebreak(6, 5) && C.isTiebreak(5, 6) && !C.isTiebreak(6, 4) && !C.isTiebreak(5, 5));
assert.ok(C.isNormalFinish(6, 0) && !C.isNormalFinish(6, 6) && !C.isNormalFinish(4, 3));
st = ok(C.apply(st, { type: "score", court: "purple", a: 6, b: 5 }, ctx)).state;
assert.equal(C.scoreLabel(6, 5), "6-5 (TB)");
r = ok(C.apply(st, { type: "finish", court: "purple" }, { ...ctx, now: 9000 }));
assert.equal(r.match.videoKey, "purple-5000"); assert.equal(r.match.sync, "OFF");
assert.deepEqual(r.match.guestNames, { 1: "홍길동" });
assert.equal(r.effect.camera, "stop");
assert.equal(r.state.courts.purple.started, false);
assert.equal(r.state.nextId, 2);
assert.equal(C.finalTitle(r.state, r.match), "261219 김철수 이상훈 6 vs 5 가나다 홍길동");
assert.equal(C.resultForm(r.match), "sntMode=false&homeFirstPlayerId=21&homeSecondPlayerId=1&homeTeamScore=6&awayFirstPlayerId=18&awaySecondPlayerId=15&awayTeamScore=5");

// full set mode, record off, cancel
st = r.state;
st = ok(C.apply(st, { type: "mode", court: "blue", mode: "FULL" }, ctx)).state;
st = ok(C.apply(st, { type: "record", court: "blue", on: false }, ctx)).state;
st = ok(C.apply(st, { type: "fill", court: "blue", a: [2, 3], b: [4, 16] }, ctx)).state;
r = ok(C.apply(st, { type: "start", court: "blue" }, ctx)); assert.equal(r.effect, null); st = r.state;
assert.equal(st.courts.blue.a, 2);  // always starts 2:2
r = ok(C.apply(st, { type: "cancel", court: "blue" }, ctx)); st = r.state;
assert.deepEqual(st.courts.blue.slots, [2, 3, 4, 16]);  // players kept
assert.ok(C.isFinished(6, 1, "FULL") && !C.isFinished(6, 1, "FOUR"));

// suggestion prefers rested players and balances ELO
const matches = [{ date: ctx.date, teamA: [21, 1], teamB: [18, 2], a: 6, b: 3 }];
for (let seed = 0; seed < 20; seed++) {
  let x = seed + 1; const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647);
  const s = C.suggest(st, matches, ctx.date, [21, 1, 18, 2, 3, 4], rnd);
  const all = [...s.a, ...s.b];
  assert.ok(all.includes(3) && all.includes(4));
}
assert.equal(C.today(Date.UTC(2026, 11, 18, 16, 0)), "2026-12-19"); // 01:00 KST
// ELO split: higher half on blue, odd extra to blue
{
  let g = C.initialState(); g.players = players;
  for (const id of [21, 1, 18, 2, 3]) g = C.apply(g, { type: "attend", id }, ctx).state;
  const grp = C.courtGroups(g, ctx.date);   // ELO: 1:1550, 18:1144, 3:1100, 2:1088, 21:909
  assert.deepEqual(grp.blue, [1, 18, 3]);
  assert.deepEqual(grp.purple, [2, 21]);
  // manual move on the 배치 page, then back to automatic
  g = C.apply(g, { type: "assign", id: 1, court: "purple" }, ctx).state;
  assert.deepEqual(C.courtGroups(g, ctx.date).purple, [1, 2, 21]);
  g = C.apply(g, { type: "assignReset" }, ctx).state;
  assert.deepEqual(C.courtGroups(g, ctx.date).blue, [1, 18, 3]);
}
// a stopped match with any score can be saved
{
  let g = C.initialState(); g.players = players;
  g = C.apply(g, { type: "fill", court: "blue", a: [21, 1], b: [18, 2] }, ctx).state;
  g = C.apply(g, { type: "start", court: "blue" }, ctx).state;
  g = C.apply(g, { type: "score", court: "blue", a: 4, b: 3 }, ctx).state;
  const fin = C.apply(g, { type: "finish", court: "blue" }, ctx);
  assert.equal(fin.error, undefined); assert.equal(fin.match.a, 4);
}
console.log("club.js: all tests passed");

// ---- intro groups (season points, ties broken by games played)
{
  const page = `<select><option>2026년 09~10월</option><option value="x" selected>2026년 11~12월</option></select>
  <table><thead><tr><th>순위</th><th>이름</th><th>ELO</th><th>증감</th><th>승점</th><th>승</th><th>패</th><th>승률</th></tr></thead>
  <tbody><tr><td>1</td><td>김철수 *</td><td>1500</td><td>▲7</td><td>12</td><td>6</td><td>3</td><td>80%</td></tr>
  <tr><td>2</td><td>이상훈</td><td>1400</td><td>▼1</td><td>12</td><td>5</td><td>5</td><td>62%</td></tr>
  <tr><td>3</td><td>가나다</td><td>1300</td><td>▲1</td><td>7</td><td>4</td><td>4</td><td>40%</td></tr>
  <tr><td>4</td><td>박민수</td><td>1300</td><td>▲1</td><td>20</td><td>5</td><td>2</td><td>70%</td></tr></tbody></table>`;
  const season = C.parseSeason(page);
  assert.equal(C.introGroups([], season).label, C.seasonLabel());
  assert.deepEqual(season.rows[0], { name: "김철수", pts: 12, games: 9 });
  const ps = [["김철수"], ["이상훈"], ["가나다"], ["박민수"], ["최민수"], ["D"], ["E"], ["F"], ["G"], ["H"], ["*게스트1", 1]]
    .map(([name, g], i) => ({ id: i + 1, name, elo: 1000, guest: g || 0 }));
  const g = C.introGroups(ps, season);
  assert.equal(g.A.length, 3);                       // 30 % of 10 members, guest left out
  assert.deepEqual(g.A, ["상훈", "철수", "나다"]);     // 12 pts each: more games first; 박민수 has the most points but only 7 games
  assert.ok(g.B.includes("박민수") && g.B.includes("최민수"));   // same given name -> full names
  assert.ok(g.B.includes("D"));                       // members with no games are still listed
  assert.equal(g.B.length, 7);
  const none = C.introGroups(ps, null);
  assert.equal(none.hasSeason, false);
  assert.equal(none.A.length + none.B.length, 10);
}
console.log("intro groups ok");

// ---- lateness (Saturday 20:00, 5 min grace, from 20:05, seconds dropped, 500 won/min, members only)
{
  const sat = "2026-12-19", fri = "2026-12-18";
  const at = (d, hms) => Date.parse(`${d}T${hms}+09:00`);
  let s = C.initialState();
  s.players = [{ id: 1, name: "김철수", elo: 1000, guest: 0 }, { id: 2, name: "이상훈", elo: 1000, guest: 0 },
    { id: 3, name: "가나다", elo: 1000, guest: 0 }, { id: 15, name: "*게스트1", elo: 1000, guest: 1 }];
  const go = (act, d, hms) => { const r = C.apply(s, act, { date: d, now: at(d, hms) }); assert.equal(r.error, undefined, r.error); s = r.state; };
  go({ type: "attend", id: 1 }, sat, "20:05:59");     // within grace
  go({ type: "attend", id: 2 }, sat, "20:07:40");     // 2 minutes
  go({ type: "attend", id: 3 }, sat, "21:10:00");     // 65 minutes
  assert.deepEqual([C.lateInfo(s, sat, 1).min, C.lateInfo(s, sat, 2).min, C.lateInfo(s, sat, 3).min], [0, 2, 65]);
  assert.equal(C.lateInfo(s, sat, 2).fine, 1000);
  assert.equal(C.lateInfo(s, sat, 3).fine, 32500);
  // leaving and coming back keeps the first time
  go({ type: "attend", id: 2 }, sat, "20:30:00"); go({ type: "attend", id: 2 }, sat, "20:40:00");
  assert.equal(C.lateInfo(s, sat, 2).min, 2);
  // edits are logged
  go({ type: "arrival", id: 3, time: "20:12" }, sat, "21:20:00");
  assert.equal(C.lateInfo(s, sat, 3).min, 7);
  go({ type: "arrival", id: 2, excused: true }, sat, "21:21:00");
  assert.equal(C.lateInfo(s, sat, 2).fine, 0);
  assert.equal(s.arrivals[sat][3].log.length, 1);
  assert.match(s.arrivals[sat][3].log[0].text, /21:10 → 20:12/);
  assert.deepEqual(C.lateList(s, sat).map((r) => [r.name, r.min, r.fine]), [["가나다", 7, 3500], ["이상훈", 2, 0]]);
  // guests and other days are never late
  go({ type: "attend", id: 15 }, sat, "21:00:00");
  assert.equal(C.lateInfo(s, sat, 15).min, 0);
  go({ type: "attend", id: 1 }, fri, "21:30:00");
  assert.equal(C.lateInfo(s, fri, 1).min, 0);
  assert.equal(C.apply(s, { type: "arrival", id: 1, time: "8:5" }, { date: fri, now: at(fri, "22:00:00") }).error, "시각을 HH:MM으로 입력하세요");
}
console.log("lateness ok");

// ---- the real site's season page (text table, markers after names, empty change column)
{
  const page = `<p>* 2026년 11~12월</p>\n| 순위 | 이름    | ELO  | 증감   | 승점 | 승 | 패 | 승률    |\n|---|---|---|---|---|---|---|---|\n` +
    `| 1  | 박영호 * | 1550 | ▲7   | 12 | 4 | 1 | 80.0% |\n| 2  | 최준기   | 1514 | ▼14  | 16 | 6 | 6 | 50.0% |\n| 16 | 한도윤 🏆 | 1100 |    | 3 | 1 | 2 | 33.3% |\n<p>12경기 미달 — 상승왕 후보 제외</p>`;
  const r = C.parseSeason(page).rows;
  assert.deepEqual(r.map((x) => [x.name, x.pts, x.games]), [["박영호", 12, 5], ["최준기", 16, 12], ["한도윤", 3, 3]]);
  assert.equal(C.seasonLabel(Date.parse("2026-12-20T12:00:00+09:00")), "2026년 11~12월");
  assert.equal(C.seasonLabel(Date.parse("2027-01-03T12:00:00+09:00")), "2027년 01~02월");
}
console.log("season page ok");

// ---- previous season (the round table honours last season)
{
  const page = `<form method="get" action="/elo/season"><select name="seasonId" class="form-select">
    <option value="6">2025 11월~12월</option><option value="7">2026 1월~3월</option>
    <option value="10">2026년 09~10월</option><option value="11" selected="selected">2026년 11~12월</option>
    <option value="12">2027년 01~02월</option></select></form>`;
  const list = C.parseSeasonList(page);
  assert.equal(list.length, 5);
  assert.deepEqual(C.previousSeason(list), { id: "10", label: "2026년 09~10월", selected: false });
  // in January the site selects 01~02 -> last season is 11~12
  const jan = page.replace(' selected="selected"', "").replace('value="12"', 'value="12" selected');
  assert.equal(C.previousSeason(C.parseSeasonList(jan)).label, "2026년 11~12월");
  const feb26 = page.replace(' selected="selected"', "").replace('value="7"', 'value="7" selected');
  assert.equal(C.prettySeason(C.previousSeason(C.parseSeasonList(feb26)).label), "2025년 11월~12월");
  // the real table, including "0" in the change column for people with no games
  const t = C.parseSeason(`<table><thead><tr><th>순위</th><th>이름</th><th>ELO</th><th>증감</th><th>승점</th><th>승</th><th>패</th><th>승률</th></tr></thead><tbody>
    <tr><td>1</td><td><span>박영호</span></td><td>1543</td><td>0</td><td>0</td><td>0</td><td>0</td><td>.0%</td></tr>
    <tr><td>2</td><td><span>최준기</span> <span class="text-muted fw-bold">*</span></td><td>1528</td><td><span class="text-success">▲12</span></td><td>15</td><td>5</td><td>1</td><td>83.3%</td></tr>
    <tr><td>3</td><td><span>정우진</span></td><td>1287</td><td><span>▲21</span></td><td>24</td><td>9</td><td>5</td><td>64.3%</td></tr></tbody></table>`).rows;
  assert.deepEqual(t.map((x) => [x.name, x.pts, x.games]), [["박영호", 0, 0], ["최준기", 15, 6], ["정우진", 24, 14]]);
}
console.log("previous season ok");
