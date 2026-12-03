# Order-ai

Voice ordering for cafés. A customer scans a QR code at a table, says their order in Greek or taps it on the menu, confirms it on screen, and staff accept it on the shop's own web page.

> **Status:** working prototype for local testing (not deployed, staff login not built yet). Specification v0.4 draft, 1 Dec 2026.

**Full specification:** [Architecture & API specification](voice-ordering-api.md)

## How it works

```mermaid
flowchart LR
  C[Customer phone<br/>web page] -- HTTPS --> W[Server<br/>Cloudflare Worker]
  W -- audio --> STT[OpenAI<br/>speech-to-text]
  W -- text + menu --> LLM[OpenAI<br/>language model]
  W <--> DB[(D1 database<br/>menu, orders)]
  S[Staff page<br/>shop tablet] -- new orders, Accept / Reject --> W
```

1. The customer scans the table's QR code, which opens the menu.
2. They tap **Order with AI** and speak (up to 20 seconds), or tap items on the menu.
3. For speech, the server transcribes the audio and turns the text into menu items. A second recording can add, correct or remove items in the same order. Prices always come from the database.
4. If something is missing, such as size or sugar, the server asks about one detail at a time.
5. The customer checks the order and confirms it. They can cancel until staff accept.
6. Staff see it on their tablet and tap **Accept** or **Reject**. After 3 minutes without an answer, the customer is asked to go to the counter; after 15 minutes the order is closed. The customer's screen keeps updating until the order is finished, so a late answer from staff still reaches them.

Orders are taken only while the staff "Taking orders" switch is on and the staff page is online with sound unlocked ("Start shift" tapped).

Payment happens at the counter, and the shop's POS issues the fiscal receipt.

## Design principles

- **The AI never sets prices.** The model returns item IDs, quantities, option values and short notes; the server validates them and looks up prices.
- **Two human checks.** Nothing reaches the shop without the customer's confirmation, and nothing is made without staff acceptance.
- **Voice is optional.** The menu is always tappable, and voice falls back to it after two failures.
- **API keys stay on the server.**
- **No audio is stored.** Only the text transcript and the order are kept.

## Planned stack

| Layer | Choice |
|---|---|
| Customer page | Web page opened by QR, one code per table |
| Server | Cloudflare Workers |
| Database | Cloudflare D1 (SQLite) |
| Speech-to-text | OpenAI `gpt-transcribe` |
| Language model | OpenAI small model |
| Voice confirmation | Browser speech synthesis, with text always shown |
| Shop side | Staff web page on a tablet, polling every 3 seconds |

Each external part sits behind a single function so it can be replaced. See [Swapping components](voice-ordering-api.md#12-swapping-components).

## API overview

### Customer

| Method & path | Purpose |
|---|---|
| `GET /t/{tableId}?k={token}` | Customer page |
| `GET /api/menu` | Menu with availability and prices |
| `POST /api/voice` | Upload a recording, get a draft order |
| `POST /api/drafts` | Start a draft by tapping |
| `POST /api/drafts/{draftId}/answer` | Answer a clarifying question |
| `PATCH /api/drafts/{draftId}` | Edit the draft by tapping |
| `DELETE /api/drafts/{draftId}` | Cancel the draft |
| `POST /api/orders` | Confirm and send the order |
| `GET /api/orders/{orderId}` | Check order status |
| `POST /api/orders/{orderId}/cancel` | Cancel before staff accept |

API calls carry the table token in the `X-Table-Token` header.

### Staff

| Method & path | Purpose |
|---|---|
| `GET /staff/api/orders?since={iso}&heartbeat=1` | Orders changed since the last poll; also the heartbeat after "Start shift" |
| `PUT /staff/api/shop` | Turn order taking on or off |
| `POST /staff/api/orders/{id}/accept`, `/reject`, `/cancel`, `/done` | Handle an order |
| `PATCH /staff/api/items/{id}` | Mark an item sold out or available |
| `PUT /staff/api/menu` | Replace the menu |
| `POST /staff/api/tables/{id}/rotate` | Issue a new table QR token |
| `GET /staff/api/summary?date=…` | Day summary, including voice vs tapped |

Access control for the staff routes is **not decided yet** and is required before launch.

Request and response formats are in the [public API](voice-ordering-api.md#6-public-api-customer-page) and [staff API](voice-ordering-api.md#7-staff-web-page-and-api) sections.

## Configuration

For local development, copy `.env.example` to `.env` (git-ignored). In production, secrets are set with `wrangler secret put` and must never be committed.

| Name | Type | Value |
|---|---|---|
| `AI_PROVIDER` | setting | `fake` (offline, free, default), `openai` or `gemini` |
| `FAKE_TRANSCRIPT` | setting | Text every recording returns when `AI_PROVIDER=fake` |
| `STAFF_ACCESS_MODE` | setting | `dev-open` for local testing only |
| `OPENAI_API_KEY` | secret | Needed only with `AI_PROVIDER=openai` |
| `GEMINI_API_KEY` | secret | Needed only with `AI_PROVIDER=gemini` |
| `DB` | D1 binding | `voice_orders` (set in `wrangler.jsonc`) |

Timeouts, limits and model names are listed under [Configuration](voice-ordering-api.md#11-configuration).

## Security and privacy

- **Launch blocker:** access control for the staff page and its API is undecided.
- A per-table token in each QR code, which can be rotated. A photo of the code can still be used to order from elsewhere while the shop is open.
- Each table can only reach its own drafts and orders.
- Recordings made at 32 kbps mono, capped at 512 KB and 20 seconds, checked by the server; 6 voice calls per table per minute, 60 per hour, and 300 per day for the shop. Rejected uploads don't count toward the daily cap.
- At most 3 orders per table can wait for staff at once, enforced even when several are confirmed at the same moment.
- Customers are told before recording that their voice is sent to an AI service.
- Order transcripts are deleted after 30 days, subject to legal review.

Details are in [Security, limits and privacy](voice-ordering-api.md#10-security-limits-and-privacy).

## Estimated cost

About **$1.75 per month** in AI usage for 1,000 orders with 20 seconds of speech each, based on list prices found in late November 2026. Retries and longer orders can raise this a few times over. Cloudflare's free plan is the planned starting point. Verify current prices and limits before launch.

## Next steps

1. **Test accuracy first:** record 30 real orders with different voices, café noise and corrections. The suggested target is at least 27 of 30 correct after confirmation.
2. Decide how staff access is restricted.
3. Build and run the [functional and security checks](voice-ordering-api.md#14-testing-and-launch-checklist).
4. Pilot in one shop for two weeks.

Choices still to be made are listed under [Open decisions](voice-ordering-api.md#15-open-decisions).

## How to run it

You need [Node.js](https://nodejs.org) 22 or newer.

**First time only**, in the project folder:

```bash
npm install
npm run db:migrate:local   # creates the local database
npm run db:seed:local      # adds tables 1, 2 and 7 and the café menu
cp .env.example .env       # settings; AI_PROVIDER=fake works without any key
```

**Every time:**

```bash
npm run dev
```

Then open:

- Staff page: http://localhost:8787/staff. Tap **Έναρξη βάρδιας** first, because customers can't order until a shift is started.
- Customer page (table 7): http://localhost:8787/t/7?k=dev-token-7

Stop it with **Ctrl+C**.

**Voice:** set `AI_PROVIDER=gemini` or `openai` in `.env` and add the matching key there (never in code or chat). Restart `npm run dev` after changing `.env`. With `fake`, every recording returns the fixed text in `FAKE_TRANSCRIPT`.

**On a phone:** the microphone needs an HTTPS link. Install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) and use two Terminal windows:

```bash
npm run dev -- --ip 0.0.0.0                       # window 1
cloudflared tunnel --url http://127.0.0.1:8787    # window 2: prints https://….trycloudflare.com
```

Open the printed link on the phone with `/t/7?k=dev-token-7` added to the end. The link changes every time and works only while both windows run; don't share it. Without voice, the phone can also use `http://<your Mac's Wi-Fi address>:8787/t/7?k=dev-token-7` on the same Wi-Fi. The staff page opens only on the computer itself (localhost) for now.

**Checks:** `npm test` runs the tests and `npm run typecheck` checks the code. More detail is in [DEVELOPMENT.md](DEVELOPMENT.md).

## Look and feel

The customer and staff pages follow the visual style of [soltee.gr](https://soltee.gr): warm cream backgrounds (`#FFFCF2`, `#FAF6E9`), black text and buttons, one orange accent (`#FF6B30`), square corners, thin `#E8E5DB` lines instead of shadows, uppercase headings and roomy 20/30/50 px spacing. Fonts are Inter for headings and Nunito Sans for body text when the device has them, otherwise the system font. They are not loaded from Google, which keeps guests' IP addresses away from Google and fits the page's security policy. Orange is used only as a background behind black text, because orange text on cream is too hard to read. Dark mode uses black with cream text. All styles are in `STYLE` at the top of `src/pages.ts`.

## Project files

Everything needed to run the app is in the repository, except `.env` (copy it from `.env.example`) and `node_modules` (created by `npm install`).

**Setup and settings**

| File | Purpose |
|---|---|
| `package.json`, `package-lock.json` | Dependencies and the `npm run` commands |
| `wrangler.jsonc` | Cloudflare Worker settings: entry point, D1 database, every-minute scheduled job. The `database_id` is a placeholder until it is deployed |
| `tsconfig.json` | TypeScript settings |
| `vitest.config.ts` | Test settings |
| `.env.example` | Template for `.env` (local settings and API keys) |
| `.gitignore` | Keeps `.env`, `node_modules` and local data out of git |

**Database**

| File | Purpose |
|---|---|
| `migrations/0001_init.sql` | Tables for the menu (items, sizes, options), shop tables, drafts, orders, shop state and rate limits |
| `migrations/0002_menu_options.sql` | Real-menu support: descriptions, option labels, multi-choice options, option prices, retired items |
| `seed/seed.sql` | Test tables 1, 2 and 7 with tokens `dev-token-N` |
| `seed/menu-source.json` | The café's menu as exported from its POS |
| `seed/menu.sql` | Menu ready to load, generated by `npm run menu:import` |
| `seed/menu-import-report.md` | What the menu import changed or skipped |
| `scripts/import-menu.ts` | Turns `menu-source.json` into `menu.sql` and the report |

**Server code (`src/`)**

| File | Purpose |
|---|---|
| `index.ts` | Worker entry point: requests and the scheduled job |
| `app.ts` | Routes every URL to its handler |
| `http.ts` | Responses, errors and security headers |
| `env.ts` | Settings and bindings the Worker reads |
| `context.ts` | Checks the table token; decides whether the shop is open |
| `pages.ts` | Customer and staff web pages, their styles and scripts |
| `menu.ts` | Reads the menu, sizes, options and prices |
| `menu-import.ts` | Converts the POS menu export (used by the import script) |
| `voice.ts` | `POST /api/voice`: checks, limits and the AI call |
| `audio.ts` | Measures recording length from the audio itself |
| `vad.ts` | Detects when the customer has stopped speaking |
| `draft.ts` | Draft orders: add, change, remove, questions, prices |
| `orders.ts` | Confirming, cancelling and checking orders |
| `notify.ts` | Status updates shown to the customer |
| `staff.ts` | Staff API: orders, accept/reject, shop switch, menu, tables |
| `staff-notify.ts` | Staff alerts for new orders |
| `cron.ts` | Every-minute job: unanswered and missed orders, old transcripts |
| `ratelimit.ts` | Per-table and daily limits on voice calls |
| `util.ts` | Times, random IDs, safe string comparison |
| `ai/types.ts` | The two AI steps every provider must implement |
| `ai/fake.ts` | Offline provider for development and tests |
| `ai/gemini.ts` | Google Gemini provider |
| `ai/openai.ts` | OpenAI provider (not yet tested) |

**Tests (`test/`)**: one `*.test.ts` file per area (customer flow, voice, audio, end-of-speech detection, orders, staff, notifications, scheduled job, menu import, AI providers), plus `helpers.ts`, `apply-migrations.ts` and `env.d.ts` to set up a fresh test database.

**Documents**

| File | Purpose |
|---|---|
| `README.md` | This overview |
| `voice-ordering-api.md` | Full architecture and API specification |
| `DEVELOPMENT.md` | Developer notes: running, menu import, testing |
