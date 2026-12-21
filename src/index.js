// Kiturami Tennis server (Cloudflare Worker + one Durable Object)
//
//  GET  /?k=CLUB_KEY                       controller page: attendance, courts, scores, history (any member's phone)
//  GET  /cam?court=purple&k=CLUB_KEY       camera page for the phone filming a court
//  GET  /qr.svg?court=purple&k=CLUB_KEY    QR code of a court's camera page (court=app: the controller page)
//  WS   /ws?role=control&k=..              controller connection
//  WS   /ws?role=camera&court=..&k=..      camera phone connection
//  POST /api/upload-session?k=CLUB_KEY     creates a YouTube resumable upload; the phone then uploads directly
//  PUT  /api/put?k=..&u=..                 fallback: upload a piece through this server
//  GET  /admin/connect?k=ADMIN_KEY         one-time: connect the club YouTube channel (Google sign-in)
//  GET  /admin/status?k=ADMIN_KEY          YouTube connection and phones
//
// The club's state (players, attendance, courts, matches) lives in the Durable Object. Results are sent to the
// club website (snt.o-r.kr) by this server.

import APP_HTML from "./app.html";
import CAMERA_HTML from "./camera.html";
import qrcode from "qrcode-generator";
import * as C from "./club.js";

const COURTS = C.COURTS;
const YT_INIT = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
// youtube.upload: upload videos. youtube: rename a video with the final score after the match.
const SCOPE = "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube";
const YT_VIDEOS = "https://www.googleapis.com/youtube/v3/videos?part=snippet";
const HISTORY_DAYS = 120;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;

    if (p === "/privacy") return html(PRIVACY + FOOTER);
    if (p === "/terms") return html(TERMS + FOOTER);

    if (p === "/" && !url.searchParams.get("k")) return html(HOME + FOOTER);

    if (p === "/" || p === "/cam") {
      if (!keyOk(url, env.CLUB_KEY)) {
        return html("<h2>Kiturami Tennis</h2><p>클럽 주소가 올바르지 않습니다. 단톡방에 공유된 주소(또는 QR)로 다시 들어와 주세요.</p>" + FOOTER, 403);
      }
      return new Response(p === "/" ? APP_HTML : CAMERA_HTML, {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
    }

    if (p === "/qr.svg") {
      if (!keyOk(url, env.CLUB_KEY)) return text("forbidden", 403);
      const court = url.searchParams.get("court");
      const k = encodeURIComponent(url.searchParams.get("k"));
      const target = court === "app" ? `${url.origin}/?k=${k}` : COURTS.includes(court) ? `${url.origin}/cam?court=${court}&k=${k}` : null;
      if (!target) return text("court?", 400);
      const q = qrcode(0, "M");
      q.addData(target);
      q.make();
      return new Response(q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }), {
        headers: { "content-type": "image/svg+xml", "cache-control": "no-store" },
      });
    }

    if (p === "/ws") {
      if (!keyOk(url, env.CLUB_KEY)) return text("forbidden", 403);
      if (request.headers.get("Upgrade") !== "websocket") return text("expected websocket", 426);
      return club(env).fetch(request);
    }

    if (p === "/api/upload-session" && request.method === "POST") {
      if (!keyOk(url, env.CLUB_KEY)) return json({ error: "forbidden" }, 403);
      return club(env).fetch(request);
    }

    if (p === "/api/put" && (request.method === "PUT" || request.method === "DELETE")) {
      if (!keyOk(url, env.CLUB_KEY)) return json({ error: "forbidden" }, 403);
      return relayPut(request, url, env);
    }

    if (p.startsWith("/admin/")) return club(env).fetch(request);

    if (env.FAKE_YOUTUBE === "1" && (p.startsWith("/fake-upload/") || p.startsWith("/fake-site/"))) return club(env).fetch(request);

    return text("not found", 404);
  },
};

const CONTACT = "kituramitennis@gmail.com";

const FOOTER = `<hr style="margin-top:32px;border:0;border-top:1px solid #ddd">
<p style="font-size:14px;color:#555">
<a href="/privacy">개인정보 처리방침 / Privacy Policy</a> · <a href="/terms">이용 약관 / Terms of Service</a> ·
<a href="https://www.youtube.com/t/terms">YouTube 서비스 약관 / YouTube Terms of Service</a> ·
<a href="https://policies.google.com/privacy">Google 개인정보처리방침 / Google Privacy Policy</a></p>`;

const HOME = `<h1 style="margin-bottom:4px">Kiturami Tennis</h1>
<p style="margin-top:0;color:#555">귀뚜라미 테니스 클럽 경기 기록 도구 / Match records for the Kiturami Tennis club</p>
<p>회원 전용 비공개 도구입니다. 클럽 단톡방에 공유된 주소(또는 QR)로 들어와 주세요.<br>
This is a private, members-only tool. Please use the address (or QR code) shared in the club group chat.</p>
<h3>기능 / What it does</h3>
<ul>
<li>출석 체크와 ELO 기반 코트 배치 / Attendance and ELO-based court assignment</li>
<li>두 코트의 경기 점수 기록, 클럽 기록 사이트로 결과 전송 / Scores for two courts, sent to the club's results site</li>
<li>회원 폰으로 경기 촬영 후 <b>YouTube</b>의 클럽 채널에 자동 업로드 / Match videos filmed on members' phones and uploaded to the club's <b>YouTube</b> channel</li>
</ul>
<div style="display:flex;align-items:center;gap:10px;border:1px solid #ddd;border-radius:10px;padding:12px 14px;max-width:640px">
<svg width="40" height="28" viewBox="0 0 40 28" aria-hidden="true"><rect width="40" height="28" rx="7" fill="#FF0000"/><path d="M16 8 L27 14 L16 20 Z" fill="#fff"/></svg>
<span>경기 영상은 <b>YouTube API 서비스</b>를 통해 업로드됩니다. 이 도구를 사용하면 <a href="https://www.youtube.com/t/terms">YouTube 서비스 약관</a>에 동의하게 됩니다.<br>
Match videos are uploaded using the <b>YouTube API Services</b>. By using this tool you agree to the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>.</span></div>
<p>연락처 / Contact: ${"kituramitennis@gmail.com"}</p>`;

const PRIVACY = `<h2>Kiturami Tennis — 개인정보 처리방침 / Privacy Policy</h2>
<p>최종 수정 / Last updated: 2026-12-18</p>
<p>Kiturami Tennis(귀뚜라미 테니스)는 테니스 클럽 회원들이 함께 쓰는 비공개 웹 도구입니다. 클럽 주소를 받은 회원만 사용할 수 있습니다.<br>
Kiturami Tennis is a private web tool used by members of one tennis club. Only members who were given the club address can use it.</p>
<h3>수집하는 정보 / What we handle</h3>
<ul>
<li>회원 이름과 ELO 점수: 클럽 기록 사이트(snt.o-r.kr)에서 불러옵니다. / Member names and ELO ratings, read from the club's own results site (snt.o-r.kr).</li>
<li>출석, 코트 배치, 경기 점수, 게스트 이름(선택 입력). / Attendance, court assignments, match scores and optional guest names.</li>
<li>경기 영상: 회원이 자신의 폰으로 촬영을 시작한 경우에만 녹화되며, 클럽의 YouTube 채널에 업로드됩니다. / Match videos, recorded only when a member chooses to film with their own phone, and uploaded to the club's YouTube channel.</li>
</ul>
<h3>YouTube API 서비스 / YouTube API Services</h3>
<p>이 도구는 YouTube API 서비스를 사용해 경기 영상을 클럽의 YouTube 채널 한 곳에만 업로드합니다. 권한은 동영상 업로드(youtube.upload)와, 업로드한 경기 영상의 제목에 점수를 넣기 위한 YouTube 관리(youtube) 두 가지를 쓰며, 이 도구가 올린 영상의 제목을 바꾸는 것 외에 다른 YouTube 데이터는 읽거나 저장하지 않습니다.<br>
This tool uses the YouTube API Services to upload match videos to the club's own YouTube channel only. It uses two permissions: youtube.upload to upload, and youtube to add the final score to the title of the videos it uploaded. It does not read or store any other YouTube data.</p>
<p>YouTube를 사용하는 것은 <a href="https://www.youtube.com/t/terms">YouTube 서비스 약관</a>에 동의하는 것이며, Google의 개인정보 처리는 <a href="https://policies.google.com/privacy">Google 개인정보처리방침</a>을 따릅니다.<br>
By using this tool you agree to the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>; Google's handling of data is described in the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>.</p>
<p>클럽 채널 소유자는 언제든 <a href="https://security.google.com/settings/security/permissions">Google 계정 보안 설정</a>에서 이 도구의 접근 권한을 취소할 수 있습니다.<br>
The channel owner can revoke this tool's access at any time from the <a href="https://security.google.com/settings/security/permissions">Google security settings page</a>.</p>
<h3>저장과 공유 / Storage and sharing</h3>
<p>데이터는 Cloudflare에서 운영되는 클럽 서버에 저장되며, 경기 결과는 클럽 기록 사이트로 전송됩니다. 영상은 서버에 저장하지 않고 YouTube로 바로 업로드됩니다. 정보를 판매하거나 광고에 사용하지 않으며, 클럽 밖으로 공유하지 않습니다. YouTube 접근 권한(토큰)은 서버에만 보관되며 회원 폰에는 저장되지 않습니다.<br>
Data is kept on the club's server (hosted on Cloudflare), and match results are sent to the club's results site. Videos are not stored on the server; they go directly to YouTube. Nothing is sold, used for advertising, or shared outside the club. The YouTube access token is kept only on the server, never on members' phones.</p>
<h3>삭제 요청 / Deletion</h3>
<p>기록이나 영상 삭제를 원하면 아래로 연락해 주세요. / To have records or videos removed, contact us below.</p>
<h3>연락처 / Contact</h3>
<p>${CONTACT}</p>`;

const TERMS = `<h2>Kiturami Tennis — 이용 약관 / Terms of Service</h2>
<p>최종 수정 / Last updated: 2026-12-18</p>
<p>이 도구는 귀뚜라미 테니스 클럽 회원의 출석, 경기 기록, 경기 영상 촬영을 위한 비공개 도구이며, 클럽 회원만 사용할 수 있습니다. 경기 영상은 YouTube API 서비스를 통해 클럽 YouTube 채널에 업로드되며, 사용자는 <a href="https://www.youtube.com/t/terms">YouTube 서비스 약관</a>을 따릅니다. 도구는 있는 그대로 제공되며 클럽 운영진이 언제든 변경하거나 중단할 수 있습니다.<br>
This is a private tool for members of the Kiturami Tennis club to record attendance, match results and match videos. Videos are uploaded to the club's YouTube channel through the YouTube API Services, and users are bound by the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>. The tool is provided as is and may be changed or stopped by the club at any time.</p>
<p>연락처 / Contact: ${CONTACT}</p>
<p><a href="/privacy">개인정보 처리방침 / Privacy Policy</a></p>`;

// Fallback when a phone browser can't upload to YouTube directly: the same piece goes through this server.
async function relayPut(request, url, env) {
  const target = url.searchParams.get("u") || "";
  const allowed =
    target.startsWith("https://www.googleapis.com/upload/youtube/") ||
    (env.FAKE_YOUTUBE === "1" && target.startsWith(url.origin + "/fake-upload/"));
  if (!allowed) return json({ error: "bad upload address" }, 400);
  const headers = {};
  const range = request.headers.get("Content-Range");
  if (range) headers["Content-Range"] = range;
  const init = { method: request.method, headers, redirect: "manual" };
  if (request.method === "PUT") init.body = await request.arrayBuffer();
  const r = await fetch(target, init);
  const out = { "content-type": r.headers.get("content-type") || "application/json" };
  const got = r.headers.get("Range");
  if (got) out["Range"] = got;
  return new Response(r.status === 204 ? null : await r.arrayBuffer(), { status: r.status, headers: out });
}

function club(env) {
  return env.CLUB.get(env.CLUB.idFromName("club"));
}

function keyOk(url, expected) {
  const k = url.searchParams.get("k") || "";
  return typeof expected === "string" && expected.length >= 8 && k === expected;
}

function text(body, status = 200) {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
}

function html(body, status = 200) {
  return new Response(
    `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<body style="font-family:sans-serif;padding:24px;line-height:1.6">${body}</body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

export function cleanTitle(t) {
  // YouTube: max 100 characters, no < or >
  return String(t || "Kiturami Tennis").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 100) || "Kiturami Tennis";
}

export class Club {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.st = null;        // club state (see club.js)
    this.matches = null;   // Map id -> match
    this.sending = new Set();
    this.fetchingPlayers = null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (p === "/ws") return this.openSocket(url);
    if (p === "/api/upload-session") return this.uploadSession(request, url);
    if (p === "/admin/connect") return this.adminConnect(url);
    if (p === "/admin/callback") return this.adminCallback(url);
    if (p === "/admin/status") return this.adminStatus(url);
    if (p === "/admin/disconnect") return this.adminDisconnect(url);
    if (p.startsWith("/fake-upload/")) return this.fakeUpload(request, url);
    if (p.startsWith("/fake-site/")) return this.fakeSite(request, url);
    return text("not found", 404);
  }

  // ---------------------------------------------------------------- stored club state

  async load() {
    if (this.st) return;
    const st = await this.ctx.storage.get("state");
    this.st = st || C.initialState(this.env.SITE_URL || "https://snt.o-r.kr");
    const all = await this.ctx.storage.list({ prefix: "m:" });
    this.matches = new Map();
    for (const m of all.values()) this.matches.set(m.id, m);
  }

  async saveState() {
    await this.ctx.storage.put("state", this.st);
  }

  async saveMatch(m) {
    this.matches.set(m.id, m);
    await this.ctx.storage.put("m:" + String(m.id).padStart(8, "0"), m);
    this.toControls({ type: "match", match: m });
  }

  recentMatches() {
    const cutoff = C.today(Date.now() - HISTORY_DAYS * 86400_000);
    return [...this.matches.values()].filter((m) => m.date >= cutoff);
  }

  // ---------------------------------------------------------------- connections

  cameras(court) {
    return this.ctx.getWebSockets("camera:" + court);
  }

  controls() {
    return this.ctx.getWebSockets("control");
  }

  send(sockets, obj) {
    const s = JSON.stringify(obj);
    let n = 0;
    for (const ws of sockets) {
      try {
        ws.send(s);
        n++;
      } catch (e) {}
    }
    return n;
  }

  toControls(obj) {
    return this.send(this.controls(), obj);
  }

  // `gone`: a socket that is closing and must not count as connected.
  async phones(gone = null) {
    const out = {};
    for (const c of COURTS) {
      const st = (await this.ctx.storage.get("status:" + c)) || {};
      out[c] = { ...st, connected: this.cameras(c).some((ws) => ws !== gone && ws.readyState !== 2 && ws.readyState !== 3) };
    }
    return out;
  }

  async snapshot() {
    await this.load();
    return {
      type: "snapshot",
      today: C.today(),
      state: this.st,
      matches: this.recentMatches(),
      phones: await this.phones(),
      youtube: !!(await this.ctx.storage.get("refresh_token")),
      fake: this.env.FAKE_YOUTUBE === "1",
      intro: await this.introData(),
      season: await this.seasonStatus(),
    };
  }

  async openSocket(url) {
    const role = url.searchParams.get("role") === "camera" ? "camera" : "control";
    const court = url.searchParams.get("court");
    if (role === "camera" && !COURTS.includes(court)) return text("court required", 400);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    if (role === "camera") {
      // One phone per court: the newest one takes over.
      for (const old of this.cameras(court)) {
        try {
          old.send(JSON.stringify({ type: "replaced" }));
          old.close(4000, "replaced");
        } catch (e) {}
      }
    }

    const tags = role === "control" ? ["control"] : ["camera", "camera:" + court];
    this.ctx.acceptWebSocket(server, tags);
    server.serializeAttachment({ role, court, device: (url.searchParams.get("device") || "").slice(0, 40) });

    if (role === "control") {
      server.send(JSON.stringify(await this.snapshot()));
      // Keep the player list fresh (once a day or when empty).
      if (!this.st.players.length || Date.now() - this.st.playersAt > 12 * 3600_000) this.refreshPlayers();
      // Season points for the intro screen (the site settles points on Saturday night).
      const season = await this.ctx.storage.get("season");
      // Refetch when stale, or when it was saved by an older version (before it read last season).
      if (!season || !season.seasonId || Date.now() - season.at > 3 * 3600_000) this.refreshSeason();
    } else {
      const current = (await this.ctx.storage.get("court:" + court)) || null;
      server.send(JSON.stringify({ type: "hello", court, current }));
      this.toControls({ type: "phones", phones: await this.phones() });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    let msg;
    try {
      msg = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
    } catch (e) {
      return;
    }
    const att = ws.deserializeAttachment() || {};

    if (msg.type === "ping") {
      ws.send('{"type":"pong"}');
      return;
    }

    if (att.role === "control") {
      await this.load();
      let error = null;
      try {
        error = await this.onControl(msg);
      } catch (e) {
        error = "서버 오류: " + (e && e.message);
      }
      if (msg.rid) ws.send(JSON.stringify({ type: "result", rid: msg.rid, error }));
      return;
    }

    // Preview snapshot from a camera phone: passed straight to the controller pages, never stored.
    if (att.role === "camera" && msg.type === "frame") {
      const data = String(msg.data || "");
      if (data.startsWith("data:image/jpeg;base64,") && data.length < 120000) this.toControls({ type: "frame", court: att.court, data });
      return;
    }

    if (att.role === "camera" && msg.type === "status") {
      const st = {
        court: att.court,
        state: String(msg.state || ""),
        key: String(msg.key || ""),
        bytes: Number(msg.bytes) || 0,
        seconds: Number(msg.seconds) || 0,
        videoId: msg.videoId ? String(msg.videoId) : null,
        error: msg.error ? String(msg.error).slice(0, 200) : null,
        portrait: !!msg.portrait,
        device: att.device || "",
        at: Date.now(),
      };
      await this.ctx.storage.put("status:" + att.court, st);
      this.toControls({ type: "phones", phones: await this.phones() });
      await this.load();
      await this.applyVideoStatus(st);
    }
  }

  async webSocketClose(ws, code, reason) {
    await this.onGone(ws);
    try {
      ws.close(code, reason);
    } catch (e) {}
  }

  async webSocketError(ws) {
    await this.onGone(ws);
  }

  async onGone(ws) {
    const att = ws.deserializeAttachment() || {};
    if (att.role === "camera") this.toControls({ type: "phones", phones: await this.phones(ws) });
  }

  // ---------------------------------------------------------------- controller actions

  async onControl(msg) {
    const date = C.today();
    switch (msg.type) {
      case "act":
        return this.act(msg.act, date);
      case "suggest": {
        const court = msg.court;
        if (!COURTS.includes(court)) return "코트를 선택하세요";
        const g = this.st.courts[court];
        if (g.started) return "경기 중입니다";
        // Prefer this court's ELO half; fall back to everyone waiting if it has fewer than 4 free players.
        const free = [...new Set([...C.waiting(this.st, date), ...g.slots.filter((x) => x != null)])];
        const own = new Set(C.courtGroups(this.st, date)[court]);
        const mine = free.filter((id) => own.has(id));
        const pool = mine.length >= 4 ? mine : free;
        const pick = C.suggest(this.st, [...this.matches.values()], date, pool);
        if (!pick) return "대기 중인 선수가 4명 이상 필요합니다";
        return this.act({ type: "fill", court, a: pick.a, b: pick.b }, date);
      }
      case "release": {
        // The controller disconnects a court's camera phone; the phone stops filming and lets go of the court.
        if (!COURTS.includes(msg.court)) return "코트를 선택하세요";
        const socks = this.cameras(msg.court);
        const n = this.send(socks, { type: "release" });
        if (!n) return "연결된 카메라가 없습니다";
        for (const ws of socks) { try { ws.close(4001, "released"); } catch (e) {} }
        const ph = await this.phones();
        for (const c of [msg.court]) ph[c].connected = false;
        this.toControls({ type: "phones", phones: ph });
        return null;
      }
      case "preview": {
        // A controller is looking at this court's camera: ask the phone for snapshots for the next 30 s.
        const courts = msg.court === "all" ? COURTS : COURTS.includes(msg.court) ? [msg.court] : [];
        for (const c of courts) this.send(this.cameras(c), { type: "preview" });
        return null;
      }
      case "refreshPlayers": {
        const err = await this.refreshPlayers();
        return err;
      }
      case "refreshSeason": {
        return await this.refreshSeason();
      }
      case "send": {
        const m = this.matches.get(msg.id);
        if (!m) return "없는 경기입니다";
        if (m.sync === "SENT") return "이미 보낸 경기입니다";
        return this.sendToSite(m.id);
      }
      case "delete": {
        const m = this.matches.get(msg.id);
        if (!m) return "없는 경기입니다";
        this.matches.delete(m.id);
        await this.ctx.storage.delete("m:" + String(m.id).padStart(8, "0"));
        this.toControls({ type: "matchDeleted", id: m.id });
        return null;
      }
      case "siteUrl": {
        const u = String(msg.url || "").trim().replace(/\/+$/, "");
        if (!/^https?:\/\/[^\s]+$/.test(u)) return "주소가 올바르지 않습니다";
        this.st.settings.siteUrl = u;
        await this.saveState();
        this.toControls({ type: "state", state: this.st });
        this.toControls({ type: "intro", intro: await this.introData() });
        return null;
      }
      default:
        return "알 수 없는 요청";
    }
  }

  async act(action, date) {
    const r = C.apply(this.st, action || {}, { date, now: Date.now() });
    if (r.error) return r.error;
    this.st = r.state;
    await this.saveState();
    this.toControls({ type: "state", state: this.st, today: date });
    if (r.effect) await this.cameraCommand(r.effect);
    if (r.match) {
      await this.saveMatch(r.match);
      // A camera report may have arrived before the match was saved.
      const status = await this.ctx.storage.get("status:" + r.match.court);
      if (status && status.key === r.match.videoKey) await this.applyVideoStatus(status);
      if (r.match.sync === "PENDING") this.ctx.waitUntil(this.sendToSite(r.match.id));
    }
    return null;
  }

  async cameraCommand(e) {
    const cmd = {
      type: e.camera,
      court: e.court,
      key: e.key,
      title: cleanTitle(e.title),
      description: String(e.description || "").slice(0, 4000),
      at: Date.now(),
    };
    await this.ctx.storage.put("court:" + e.court, cmd);
    this.send(this.cameras(e.court), cmd);
  }

  async applyVideoStatus(st) {
    if (!st.key) return;
    const m = [...this.matches.values()].find((x) => x.videoKey === st.key);
    if (!m) return;
    let state;
    if (st.videoId) state = "done";
    else if (st.state === "recording" || st.state === "uploading") state = st.state;
    else if (st.error) state = "error";
    else return;
    if (m.videoState === "done") return; // finished uploads never go back
    const next = { ...m, videoState: state, youtubeId: st.videoId || m.youtubeId, videoError: state === "done" ? null : st.error };
    if (JSON.stringify(next) !== JSON.stringify(m)) await this.saveMatch(next);
    if (state === "done" && next.youtubeId) this.ctx.waitUntil(this.renameVideo(next.id));
  }

  // After the upload, put the score in the title: "261219 김철수 이상훈 6 vs 4 가나다 박민수".
  async renameVideo(id) {
    let m = this.matches.get(id);
    if (!m || !m.youtubeId || m.titleDone) return;
    const title = cleanTitle(C.finalTitle(this.st, m));
    let error = null;
    if (this.env.FAKE_YOUTUBE === "1" || String(m.youtubeId).startsWith("FAKE")) {
      // test mode: nothing to call
    } else {
      for (let attempt = 0; attempt < 3; attempt++) {
        error = null;
        try {
          const token = await this.accessToken();
          if (!token) { error = "유튜브 연결 없음"; break; }
          const r = await fetch(YT_VIDEOS, {
            method: "PUT",
            headers: { Authorization: "Bearer " + token, "Content-Type": "application/json; charset=UTF-8" },
            body: JSON.stringify({
              id: m.youtubeId,
              // the whole snippet is replaced, so the description and category are sent again
              snippet: { title, categoryId: "17", description: `Kiturami Tennis · ${C.COURT_LABEL[m.court]} 코트 · ${m.date}` },
            }),
          });
          if (r.ok) break;
          const t = (await r.text()).slice(0, 300);
          error = r.status === 403 ? "제목 수정 권한 없음 (관리자 페이지에서 채널 다시 연결)" : "제목 수정 실패 " + r.status;
          await this.ctx.storage.put("last_error", "rename " + r.status + ": " + t);
          if (r.status === 403 || r.status === 404) break;
        } catch (e) {
          error = "제목 수정 실패: " + (e && e.message);
        }
        await new Promise((res) => setTimeout(res, 3000 * (attempt + 1)));
      }
    }
    m = this.matches.get(id);
    if (!m) return;
    await this.saveMatch({ ...m, titleDone: !error, title: error ? m.title : title, titleError: error });
  }

  // ---------------------------------------------------------------- club website

  refreshPlayers() {
    if (this.fetchingPlayers) return this.fetchingPlayers;
    this.fetchingPlayers = (async () => {
      try {
        const r = await fetch(this.st.settings.siteUrl + "/input", {
          headers: { "User-Agent": "KituramiTennis/3.0" },
          signal: AbortSignal.timeout(15000),
        });
        if (r.status !== 200) throw new Error("사이트 응답 오류 (" + r.status + ")");
        const players = C.parsePlayers(await r.text());
        await this.load();
        this.st.players = players;
        this.st.playersAt = Date.now();
        await this.saveState();
        this.toControls({ type: "state", state: this.st });
        return null;
      } catch (e) {
        const msg = "선수 목록을 불러오지 못했습니다: " + (e && e.message);
        this.toControls({ type: "notice", text: msg });
        return msg;
      } finally {
        this.fetchingPlayers = null;
      }
    })();
    return this.fetchingPlayers;
  }

  // Season points saved by an older version (current season, no seasonId) are not used.
  async introData() {
    const season = await this.ctx.storage.get("season");
    return C.introGroups(this.st.players, season && season.seasonId ? season : null);
  }

  async seasonStatus() {
    const season = await this.ctx.storage.get("season");
    const error = await this.ctx.storage.get("seasonError");
    return { at: season ? season.at : 0, count: season ? season.rows.length : 0, label: season ? season.label || "" : "", error: error ? error.message : "", errorAt: error ? error.at : 0 };
  }

  refreshSeason() {
    if (this.fetchingSeason) return this.fetchingSeason;
    this.fetchingSeason = (async () => {
      try {
        // The round table honours the PREVIOUS season: open the current season page to find
        // the season list (select name="seasonId"), then open the season just before it.
        const get = async (q) => {
          const r = await fetch(this.st.settings.siteUrl + "/elo/season" + q, {
            headers: { "User-Agent": "KituramiTennis/3.0" },
            signal: AbortSignal.timeout(15000),
          });
          if (r.status !== 200) throw new Error("HTTP " + r.status);
          return r.text();
        };
        const list = C.parseSeasonList(await get(""));
        const prev = C.previousSeason(list);
        if (!prev) throw new Error("지난 시즌을 찾을 수 없습니다");
        const season = { ...C.parseSeason(await get("?seasonId=" + encodeURIComponent(prev.id))), label: C.prettySeason(prev.label), seasonId: prev.id, at: Date.now() };
        await this.ctx.storage.put("season", season);
        await this.ctx.storage.delete("seasonError");
        await this.load();
        this.toControls({ type: "intro", intro: C.introGroups(this.st.players, season) });
      } catch (e) {
        // The intro still works without points; try again on the next connection.
        await this.ctx.storage.put("seasonError", { at: Date.now(), message: String(e.message || e) });
      } finally {
        this.fetchingSeason = null;
        this.toControls({ type: "season", season: await this.seasonStatus() });
      }
      const err = await this.ctx.storage.get("seasonError");
      return err ? "시즌 승점을 못 불러왔습니다: " + err.message : null;
    })();
    return this.fetchingSeason;
  }

  async sendToSite(id) {
    if (this.sending.has(id)) return null;
    this.sending.add(id);
    try {
      let m = this.matches.get(id);
      if (!m || m.sync === "SENT") return null;
      let error = null;
      try {
        const r = await fetch(this.st.settings.siteUrl + "/game/results", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "User-Agent": "KituramiTennis/3.0" },
          body: C.resultForm(m),
          redirect: "manual",
          signal: AbortSignal.timeout(15000),
        });
        // The site's own form is answered with the results page (200) or a redirect to it (3xx).
        if (r.status < 200 || r.status > 399) error = "전송 실패 (HTTP " + r.status + ")";
      } catch (e) {
        error = "전송 실패: " + (e && e.message);
      }
      m = this.matches.get(id);
      if (!m) return null;
      await this.saveMatch({ ...m, sync: error ? "FAILED" : "SENT", syncError: error });
      if (error) await this.scheduleRetry();
      return error;
    } finally {
      this.sending.delete(id);
    }
  }

  async scheduleRetry() {
    const cur = await this.ctx.storage.getAlarm();
    if (!cur) await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }

  // Retries today's unsent results every minute (the site dates results when they arrive).
  async alarm() {
    await this.load();
    if (!this.st.settings.siteSync) return;
    const date = C.today();
    const todo = [...this.matches.values()].filter((m) => m.date === date && (m.sync === "PENDING" || m.sync === "FAILED"));
    for (const m of todo) await this.sendToSite(m.id);
    const left = [...this.matches.values()].some((m) => m.date === date && (m.sync === "PENDING" || m.sync === "FAILED"));
    if (left) await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }

  // Imitates the club website for local testing (FAKE_YOUTUBE=1).
  async fakeSite(request, url) {
    if (url.pathname === "/fake-site/input") {
      const opts = [
        [21, "김철수 (909)"],
        [1, "이상훈 (1550)"],
        [18, "가나다 (1144)"],
        [2, "박민수 (1088)"],
        [3, "최지훈 (1210)"],
        [4, "정다은 (980)"],
        [5, "한서준 (1302)"],
        [6, "오세영 (1015)"],
        [7, "윤도현 (1123)"],
        [8, "장미란 (1437)"],
        [9, "임채원 (1013)"],
        [10, "강민호 (1258)"],
        [11, "조수빈 (1365)"],
        [12, "신유진 (947)"],
        [13, "배재훈 (893)"],
        [14, "홍지아 (1360)"],
        [19, "문태양 (1145)"],
        [20, "서하늘 (1444)"],
        [22, "권보라 (1119)"],
        [23, "황준영 (1076)"],
        [24, "송지우 (1361)"],
        [25, "유다인 (1433)"],
        [15, "*게스트1 (1000)"], [16, "*게스트2 (1000)"], [17, "*게스트3 (1000)"],
      ].map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
      return html(`<form method="post" action="/game/results"><select id="homeFirstPlayerId" class="form-select" required name="homeFirstPlayerId"><option value="0">선수 선택</option>${opts}</select></form>`);
    }
    if (url.pathname === "/fake-site/game/results" && request.method === "POST") {
      const body = await request.text();
      const log = (await this.ctx.storage.get("fakesite")) || [];
      log.push(body);
      await this.ctx.storage.put("fakesite", log);
      return new Response(null, { status: 302, headers: { Location: "/game/results" } });
    }
    if (url.pathname === "/fake-site/elo/season") {
      const rows = [["김철수", 31, 9, 3], ["이상훈 *", 29, 8, 4], ["가나다", 27, 8, 5], ["박민수", 25, 7, 5], ["최지훈", 24, 7, 6], ["정다은", 24, 8, 6],
        ["한서준", 21, 6, 6], ["오세영", 19, 5, 6], ["윤도현", 18, 5, 7], ["장미란", 16, 4, 6], ["임채원", 15, 4, 7], ["강민호", 14, 4, 8],
        ["조수빈", 12, 3, 7], ["신유진", 11, 3, 8], ["배재훈", 9, 2, 7], ["홍지아", 8, 2, 8], ["문태양", 7, 2, 9], ["서하늘", 6, 1, 8], ["권보라", 4, 1, 9]];
      const tr = rows.map(([n, p, w, l], i) => `<tr><td>${i + 1}</td><td>${n}</td><td>1200</td><td>▲3</td><td>${p}</td><td>${w}</td><td>${l}</td><td>50%</td></tr>`).join("");
      const sid = url.searchParams.get("seasonId") || "11";
      return html(`<form method="get" action="/elo/season"><select name="seasonId" class="form-select"><option value="9">2026 7월~8월</option><option value="10"${sid === "10" ? ' selected="selected"' : ""}>2026년 09~10월</option><option value="11"${sid === "11" ? ' selected="selected"' : ""}>2026년 11~12월</option><option value="12">2027년 01~02월</option></select><button>조회</button></form><table><thead><tr><th>순위</th><th>이름</th><th>ELO</th><th>증감</th><th>승점</th><th>승</th><th>패</th><th>승률</th></tr></thead><tbody>${tr}</tbody></table>`);
    }
    if (url.pathname === "/fake-site/log") return json((await this.ctx.storage.get("fakesite")) || []);
    return text("not found", 404);
  }

  // ---------------------------------------------------------------- YouTube

  async accessToken() {
    const cached = await this.ctx.storage.get("access");
    if (cached && cached.exp > Date.now() + 60_000) return cached.token;
    const rt = await this.ctx.storage.get("refresh_token");
    if (!rt) return null;
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.env.GOOGLE_CLIENT_ID,
        client_secret: this.env.GOOGLE_CLIENT_SECRET,
        refresh_token: rt,
        grant_type: "refresh_token",
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.access_token) {
      await this.ctx.storage.put("last_error", "token refresh failed: " + JSON.stringify(j).slice(0, 200));
      return null;
    }
    await this.ctx.storage.put("access", { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 });
    return j.access_token;
  }

  async uploadSession(request, url) {
    let body;
    try {
      body = await request.json();
    } catch (e) {
      return json({ error: "bad request" }, 400);
    }
    const title = cleanTitle(body.title);
    const mime = /^video\/[a-z0-9.+-]+$/i.test(body.mime || "") ? body.mime : "video/*";
    const origin = request.headers.get("Origin") || url.origin;

    if (this.env.FAKE_YOUTUBE === "1") {
      const id = crypto.randomUUID();
      await this.ctx.storage.put("fake:" + id, { received: 0, title, done: false });
      return json({ uploadUrl: url.origin + "/fake-upload/" + id, fake: true });
    }

    const token = await this.accessToken();
    if (!token) return json({ error: "유튜브 채널이 연결되지 않았습니다 (관리자 연결 필요)" }, 503);

    const privacy = ["public", "unlisted", "private"].includes(this.env.DEFAULT_PRIVACY) ? this.env.DEFAULT_PRIVACY : "unlisted";
    const meta = {
      snippet: { title, description: String(body.description || "").slice(0, 4000), categoryId: "17" },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: false },
    };
    const r = await fetch(YT_INIT, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": mime,
        // Lets the phone's browser upload straight to this session URL.
        Origin: origin,
      },
      body: JSON.stringify(meta),
    });
    if (!r.ok) {
      const t = (await r.text()).slice(0, 300);
      await this.ctx.storage.put("last_error", "upload init " + r.status + ": " + t);
      return json({ error: "YouTube " + r.status + ": " + t }, 502);
    }
    const loc = r.headers.get("Location");
    if (!loc) return json({ error: "YouTube가 업로드 주소를 주지 않았습니다" }, 502);
    return json({ uploadUrl: loc });
  }

  // Imitates YouTube's resumable upload for local testing (FAKE_YOUTUBE=1).
  async fakeUpload(request, url) {
    const id = url.pathname.split("/").pop();
    const st = await this.ctx.storage.get("fake:" + id);
    if (!st) return new Response("no session", { status: 404 });
    if (request.method === "DELETE") {
      await this.ctx.storage.delete("fake:" + id);
      return new Response(null, { status: 499 });
    }
    const range = request.headers.get("Content-Range") || "";
    const body = new Uint8Array(await request.arrayBuffer());
    let m = range.match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/);
    let total = null;
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (b - a + 1 !== body.length) return new Response("length mismatch", { status: 400 });
      if (a > st.received) return new Response("gap", { status: 400 });
      st.received = Math.max(st.received, b + 1);
      if (m[3] !== "*") total = Number(m[3]);
      st.chunks = (st.chunks || 0) + 1;
    } else if ((m = range.match(/^bytes \*\/(\d+|\*)$/))) {
      if (m[1] !== "*") total = Number(m[1]);
    } else {
      return new Response("bad range", { status: 400 });
    }
    if (total !== null && st.received === total) {
      st.done = true;
      await this.ctx.storage.put("fake:" + id, st);
      return json({ id: "FAKE" + id.slice(0, 8), bytes: st.received, chunks: st.chunks });
    }
    await this.ctx.storage.put("fake:" + id, st);
    const headers = st.received > 0 ? { Range: "bytes=0-" + (st.received - 1) } : {};
    return new Response(null, { status: 308, headers });
  }

  // ---------------------------------------------------------------- admin (one-time YouTube connection)

  redirectUri(url) {
    return url.origin + "/admin/callback";
  }

  async adminConnect(url) {
    if (!keyOk(url, this.env.ADMIN_KEY)) return text("forbidden", 403);
    if (!this.env.GOOGLE_CLIENT_ID || !this.env.GOOGLE_CLIENT_SECRET) {
      return html("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET 비밀값이 아직 설정되지 않았습니다.");
    }
    const state = crypto.randomUUID();
    await this.ctx.storage.put("oauth_state", state);
    const q = new URLSearchParams({
      client_id: this.env.GOOGLE_CLIENT_ID,
      redirect_uri: this.redirectUri(url),
      response_type: "code",
      scope: SCOPE,
      access_type: "offline",
      prompt: "consent",
      state,
    });
    return Response.redirect("https://accounts.google.com/o/oauth2/v2/auth?" + q, 302);
  }

  async adminCallback(url) {
    const state = await this.ctx.storage.get("oauth_state");
    if (!state || url.searchParams.get("state") !== state) return html("요청이 만료되었습니다. 연결을 처음부터 다시 해 주세요.", 400);
    await this.ctx.storage.delete("oauth_state");
    const code = url.searchParams.get("code");
    if (!code) return html("연결이 취소되었습니다: " + esc(url.searchParams.get("error") || ""), 400);
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: this.env.GOOGLE_CLIENT_ID,
        client_secret: this.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: this.redirectUri(url),
        grant_type: "authorization_code",
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.refresh_token) {
      return html("연결 실패: 오래 쓸 수 있는 권한을 받지 못했습니다. " + esc(JSON.stringify(j).slice(0, 300)), 400);
    }
    await this.ctx.storage.put("refresh_token", j.refresh_token);
    await this.ctx.storage.put("access", { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 });
    await this.ctx.storage.delete("last_error");
    return html("<h2>유튜브 채널 연결 완료</h2><p>이제 코트 폰이 경기 영상을 이 채널로 자동 업로드합니다. 이 창은 닫아도 됩니다.</p>");
  }

  async adminStatus(url) {
    if (!keyOk(url, this.env.ADMIN_KEY)) return text("forbidden", 403);
    const phones = await this.phones();
    const yt = !!(await this.ctx.storage.get("refresh_token"));
    const err = await this.ctx.storage.get("last_error");
    const rows = COURTS.map((c) => {
      const s = phones[c];
      return `<li>${C.COURT_LABEL[c]} 코트: 폰 ${s.connected ? "연결됨" : "없음"}, 최근 상태 ${esc((s.state || "-") + " " + (s.videoId || ""))}</li>`;
    }).join("");
    return html(
      `<h2>Kiturami 서버</h2><p>유튜브 연결: <b>${yt ? "연결됨" : "연결 안 됨"}</b></p>` +
        `<ul>${rows}</ul>` +
        (err ? `<p style="color:#b00">최근 오류: ${esc(err)}</p>` : "") +
        `<p><a href="/admin/connect?k=${encodeURIComponent(url.searchParams.get("k"))}">유튜브 채널 (다시) 연결하기</a></p>`,
    );
  }

  async adminDisconnect(url) {
    if (!keyOk(url, this.env.ADMIN_KEY)) return text("forbidden", 403);
    await this.ctx.storage.delete("refresh_token");
    await this.ctx.storage.delete("access");
    return html("유튜브 연결을 해제했습니다.");
  }
}
