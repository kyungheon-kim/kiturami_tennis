# Kiturami Tennis — web app + camera server

Everything runs from one web address on a small free **Cloudflare Workers** server. There is no app to install and no tablet.

- **Controller:** any member's phone opens `https://<server>/?k=<CLUB_KEY>`. It runs attendance, guests, both courts (team setup, live score, save), history and settings, in Korean.
  - The club's data lives on the server, so if the phone's battery dies, anyone opens the same address (or scans the QR under 설정 → 다른 폰으로 넘기기) and carries on.
  - Several phones can have it open; they all stay in sync.
- **Club site:** the server reads players and ELO from snt.o-r.kr and posts each saved result there.
  - Sending starts **off**; switch it on in 설정 when playing for real.
  - Failed sends are retried every minute, same day only, because the site dates results when they arrive.
- **Cameras:** one member's phone per court opens the camera page from that court's QR code (tap the court's camera badge).
  - **경기 시작** starts recording, **경기 저장** stops it, and **취소** throws the recording away.
  - The phone uploads to the club YouTube channel **while recording**, in 8 MB pieces, as one video per match titled `YYMMDD NAME1 NAME2 VS NAME3 NAME4`.
  - The YouTube link appears on the match in 기록.
  - If a phone's browser blocks the direct upload, pieces go through the server automatically.
- **Data:** every phone uses its own data, so no hotspot is needed. The filming phone sends about 15 MB per minute (≈300 MB per 20-minute match); the controller uses very little.

## ⚠️ Read first: YouTube locks uploads to private until an audit passes

YouTube **locks videos uploaded by an unapproved Google project as private**, and that lock **cannot be undone later**, not even after approval. To get public or unlisted videos, the project must pass YouTube's free **API compliance audit** (step D). Until it passes:

- Test with junk clips only, or accept that the videos stay private.
- Private videos can still be watched by the channel owner in YouTube Studio.

Each project can upload 100 videos a day, which is plenty for a Saturday session.

---

## What you need

- A PC with **Node.js LTS** (nodejs.org).
- A free **Cloudflare** account (dash.cloudflare.com).
- The Google account that **owns the club YouTube channel** (or a manager of it), for step C.

## A. Put the server online (about 10 minutes)

In this folder, open a terminal and run:

```
npm install
npx wrangler login              # opens a browser: allow access to your Cloudflare account
npx wrangler deploy             # first time: choose a workers.dev subdomain when asked
```

The deploy prints the server address, e.g. `https://kiturami.<your-name>.workers.dev`. Write it down.

Then set two passwords. Make each one a random string of 16+ letters and numbers, and keep them somewhere safe:

```
npx wrangler secret put CLUB_KEY      # part of the club address and the QR codes
npx wrangler secret put ADMIN_KEY     # only for the admin page; never put it in the app
```

Check (after setting CLUB_KEY): opening `https://kiturami.<your-name>.workers.dev/?k=<CLUB_KEY>` shows the 귀뚜라미 테니스 page. Without the key it shows a "클럽 주소가 올바르지 않습니다" page.

## B. Google Cloud: allow uploads to YouTube (about 15 minutes)

1. Go to **console.cloud.google.com**, create a project named **Kiturami Tennis**, and select it.
2. **APIs & Services → Library** → search **YouTube Data API v3** → **Enable**.
3. **Google Auth Platform** (or "OAuth consent screen") → **Get started**:
   - App name **Kiturami Tennis**, your email as support and contact email.
   - Audience: **External**.
4. **Audience → Publish app** (set it to **In production**).
   - **Do not leave it in "Testing".** In testing mode Google cancels the permission after 7 days and uploads stop.
   - "Unverified" is fine for a club: you will just see a warning screen once in step C.
5. **Data access → Add or remove scopes**: add `https://www.googleapis.com/auth/youtube.upload` → Save.
6. **Clients → Create client**:
   - Type **Web application**.
   - Under **Authorized redirect URIs** add `https://kiturami.<your-name>.workers.dev/admin/callback` (your address from A, plus `/admin/callback`).
   - Create, and copy the **Client ID** and **Client secret**.
7. Back in the terminal:

```
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

## C. Connect the club channel (once)

1. Open `https://kiturami.<your-name>.workers.dev/admin/status?k=<ADMIN_KEY>` and tap **유튜브 채널 (다시) 연결하기**.
2. Sign in with the account that owns the club channel. If it has several channels, pick the club channel.
3. At "Google hasn't verified this app", choose **Advanced → Go to Kiturami Tennis (unsafe)** → **Continue**. It is your own project.
4. You should see **유튜브 채널 연결 완료**. The status page now shows **유튜브 연결: 연결됨**.

To disconnect: `/admin/disconnect?k=<ADMIN_KEY>`. Removing access in the Google account's security settings also works.

## D. Apply for the YouTube audit (so videos can be unlisted or public)

1. Open the YouTube API Services form: **support.google.com/youtube/contact/yt_api_form**.
2. Choose the audit / quota extension request. Describe the app honestly: "Our tennis club's own app. Members' phones record our weekly doubles matches, and the videos are uploaded to the club's own channel. Single channel, about 12 uploads per week, no other users."
3. Google may ask for screenshots: the controller page and the camera page.

New uploads follow `DEFAULT_PRIVACY` in `wrangler.toml`: currently `public`; `unlisted` or `private` also work. Run `npx wrangler deploy` after changing it.

## E. Share the address with the club

The club address is `https://kiturami.<your-name>.workers.dev/?k=<CLUB_KEY>`. Post it in the club chat (members can add it to their home screen). Anyone with it can run the courts and save results, so share it only with members.

On the day:

1. **출석:** whoever runs the courts opens the address. At the top are the 보라 and 파랑 camera QR codes; a member scans each with their phone camera, taps **카메라 켜기**, allows camera and microphone, and mounts the phone sideways (ideally on a charger). Below is every member as "+ 이름" buttons (4 per row): tap who came. **+ 게스트** is the last button (up to 3).
2. **배치:** the higher-ELO half is put on **파랑**, the lower half on **보라** (odd number: 파랑 gets the extra). Tap a name to move that player to the other court; **자동 배치로 되돌리기** undoes manual moves.
3. **경기:** each court lists its own resting players as big buttons (이름 · ELO · n경기); the other court's players are below in small grey buttons for mixing. Fill a court with **추천** (from that court's group first) or by tapping a slot, then a player, and tap **경기 시작**.
   - Scores start at 2:2. Use **+ 게임** / **−** freely (0–6 each; one team reaching 6 doesn't lock the other).
   - **경기 종료** works at any score. If no team has exactly 6, the confirmation warns that the club site may reject it.
4. When playing for real, turn on site sending first: tap the ⚙ next to the date → **클럽 사이트 전송**.

## Phone tips

- **Browsers:** Android: Chrome or Samsung Internet. iPhone: Safari on iOS 16.4 or newer.
- **Landscape, always.** Every video is saved as 1280×720 landscape.
  - On Android, 카메라 켜기 switches to full screen and locks landscape.
  - On iPhone, turn off the rotation lock and hold the phone sideways.
  - If the phone is upright, the camera page shows "폰을 가로로 돌려 주세요", and the controller's camera badge turns orange.
- **Wide angle (0.5x):**
  - The camera page picks the ultra-wide lens by itself when the browser names it.
  - Otherwise, tap **렌즈 바꾸기** until the whole court fits.
  - When the lens supports zoom, a **0.5x 넓게 / 1x** button also appears.
  - The phone remembers the choice for next time.
- **Becoming a camera:** on 출석, tap a court's square on the phone that will film. It asks "이 폰을 보라 코트 카메라로 쓸까요?" and turns that phone into the camera. Other phones can scan the QR instead.
- **Preview:** on 경기, tap 보라 코트 or 파랑 코트 at the top. If that court's camera is connected, a snapshot of what it sees appears at the top of the court card, refreshed every 2 seconds (미리보기 닫기 hides it). Snapshots are sent only while it is shown, about 5 MB per hour.
- **Robustness:**
  - **Camera freezes, goes black or drops:** it is reopened automatically and the recording continues in the same video.
  - **QR opened again on the same phone, or a new tab:** the old tab releases the camera at once. The part it filmed is still uploaded as its own video, and the new tab continues the match as a new video.
  - **Another phone opens the same court's QR:** it takes over the court.
- Keep the screen on and the browser in front, ideally on a charger. If the screen turns off, recording pauses until the page is visible again.
- **Internet drops:** the phone keeps recording and holds the unsent part in memory. It catches up when the connection returns, or stops after 400 MB unsent.

## Local test (no YouTube, no Cloudflare account)

```
printf 'CLUB_KEY=testclubkey123\nADMIN_KEY=testadminkey123\n' > .dev.vars
npx wrangler dev --var FAKE_YOUTUBE:1 --var SITE_URL:http://127.0.0.1:8787/fake-site
```

Open `http://localhost:8787/?k=testclubkey123` (controller) and `http://localhost:8787/cam?court=purple&k=testclubkey123` (camera) in Chrome on the PC. Uploads go to a fake YouTube and results to a fake club site, both inside the server. Rule tests: `npm test`.

## Files

- `src/index.js`: the server (club data, club-site sending, camera control, YouTube permission, uploads, admin pages).
- `src/club.js`: the club rules (scoring, courts, guests, suggestions, site form), tested by `test/club.test.mjs`.
- `src/app.html`: the controller page.
- `src/camera.html`: the camera page.
- `wrangler.toml`: Cloudflare settings. The passwords are **not** in it; they are set as secrets.
