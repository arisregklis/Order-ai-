# Voice Ordering System: Architecture & API Specification

**Version:** 0.2 (draft: staff web page instead of Telegram) · **Date:** 1 Dec 2026 · **Status:** design, nothing built yet

A customer scans a QR code at a table, says their order in Greek, confirms it on screen, and staff accept it on the shop's own web page.

> **Assumed stack** (the defaults from the architecture guide). Section 12 explains how to swap each part.
>
> | Layer | Choice |
> |---|---|
> | Customer page | Web page opened by QR, one QR per table |
> | Server | Cloudflare Workers |
> | Database | Cloudflare D1 (SQLite) |
> | Speech-to-text | OpenAI `gpt-transcribe` |
> | Language model | OpenAI small model (GPT-6 Luna class) |
> | Voice confirmation | Phone's built-in voice (browser speech synthesis), text always shown |
> | Shop side | Staff web page on a tablet: live orders, Accept / Reject, sold-out switches |
> | Payment | At the counter; fiscal receipt from the shop's POS |

---

## Contents

1. [System overview](#1-system-overview)
2. [Components and responsibilities](#2-components-and-responsibilities)
3. [End-to-end workflow](#3-end-to-end-workflow)
4. [Order states](#4-order-states)
5. [Data model](#5-data-model)
6. [Public API (customer page)](#6-public-api-customer-page)
7. [Staff web page and API](#7-staff-web-page-and-api)
8. [External APIs we call](#8-external-apis-we-call)
9. [The language model contract](#9-the-language-model-contract)
10. [Security, limits and privacy](#10-security-limits-and-privacy)
11. [Configuration](#11-configuration)
12. [Swapping components](#12-swapping-components)
13. [Costs](#13-costs)
14. [Testing and launch checklist](#14-testing-and-launch-checklist)
15. [Open decisions](#15-open-decisions)
16. [Glossary](#16-glossary)

---

## 1. System overview

```mermaid
flowchart LR
  C[Customer phone<br/>web page] -- HTTPS --> W[Server<br/>Cloudflare Worker]
  W -- audio --> STT[OpenAI<br/>speech-to-text]
  W -- text + menu --> LLM[OpenAI<br/>language model]
  W <--> DB[(D1 database<br/>menu, orders)]
  S[Staff page<br/>shop tablet] -- new orders, Accept / Reject --> W
```

**Core principles**

1. **The AI never sets prices.** The language model returns item IDs and quantities only. The server looks up prices in the database.
2. **Nothing reaches the shop without the customer's confirmation**, and nothing is made without the shop's acceptance.
3. **Voice is optional.** The menu is always tappable, and voice falls back to the menu after two failures.
4. **API keys live only on the server**, never in the page.
5. **No audio is stored.** Only the text transcript and the order are kept.

---

## 2. Components and responsibilities

| Component | Runs where | Does | Does not |
|---|---|---|---|
| Customer page | Customer's browser | Shows menu, records audio (`MediaRecorder`), shows the draft, reads it aloud, sends confirmation, polls status | Hold any secret, calculate prices |
| Worker (server) | Cloudflare | Validates table token, rate-limits, calls OpenAI, validates against menu, prices, saves, serves the staff page and its API | Store audio |
| D1 database | Cloudflare | Menu, tables, orders, order lines, rate-limit counters | — |
| OpenAI speech-to-text | OpenAI | Audio → Greek text | Understand the order |
| OpenAI language model | OpenAI | Text + menu → structured draft (JSON) | Set prices, decide availability |
| Staff page | Shop tablet browser | Logs in, shows live orders with sound alert, Accept / Reject, sold-out switches | Hold API keys |

---

## 3. End-to-end workflow

### 3.1 Happy path

```mermaid
sequenceDiagram
  autonumber
  participant C as Customer page
  participant W as Worker
  participant O as OpenAI
  participant D as D1
  participant S as Staff page

  C->>W: GET /t/7?k=token
  W->>D: check table 7 + token
  W-->>C: page HTML
  C->>W: GET /api/menu
  W-->>C: menu (available items, prices)
  Note over C: Customer taps "Order with AI", speaks, taps stop
  C->>W: POST /api/voice (audio, table token, draft id?)
  W->>D: rate-limit check
  W->>O: transcribe (gpt-transcribe, el, menu keywords)
  O-->>W: "Θέλω ένα banoffee"
  W->>O: text + menu → JSON
  O-->>W: {items:[banoffee x1], ask:"slice or whole?"}
  W->>D: validate IDs, price, save draft
  W-->>C: draft + question
  Note over C: Customer taps "Slice"
  C->>W: POST /api/drafts/{id}/answer
  W-->>C: draft: 1 × Banoffee slice €4.50
  Note over C: Shown + read aloud, Customer taps Confirm
  C->>W: POST /api/orders (draft id, idempotency key)
  W->>D: order status = sent
  W-->>C: order 1042, status sent
  S->>W: GET /staff/api/orders?since=… (every 3 s)
  W-->>S: order 1042 (new) → sound + highlight
  S->>W: POST /staff/api/orders/1042/accept
  W->>D: status = accepted, handled_by = Maria
  C->>W: GET /api/orders/1042 (polling)
  W-->>C: accepted
```

### 3.2 Step by step

| # | Step | Customer sees | System does | If it fails |
|---|---|---|---|---|
| 1 | Scan QR | Menu + "Order with AI" | Validates `table` + `k` token | Invalid token → "Ask staff for help" |
| 2 | Record | Recording, max 20 s | Browser records; nothing sent until stop | Mic denied → tappable menu |
| 3 | Upload | "One moment…" | `POST /api/voice`; size and rate checks | 413 / 429 → message + menu |
| 4 | Transcribe | — | OpenAI `gpt-transcribe`, `languages[]=el`, menu `keywords[]` | Empty text → "Didn't catch that, try again" |
| 5 | Understand | — | Language model returns JSON per the contract (section 9) | Invalid JSON → retry once, then menu |
| 6 | Validate & price | Draft with prices | Unknown IDs dropped, sold-out flagged, prices from DB | All items unknown → "Not on our menu" + suggestions |
| 7 | Clarify | Question with buttons | `ask` + `options` shown | Customer can type or record again |
| 8 | Confirm | "1 × Banoffee slice, €4.50" + Confirm / Change / Cancel | Optional `speechSynthesis` read-out | Change → record again; the draft is kept and merged |
| 9 | Submit | "Order sent" | Draft → order, `Idempotency-Key` prevents duplicates | Network loss → retry with same key |
| 10 | Shop | — | Staff page picks up the order within ~3 s, plays a sound, shows it at the top | Staff page offline → red banner on the tablet; order stays `sent` |
| 11 | Accept | "Accepted, coming to your table" | Staff tap Accept; status updates | No answer in 3 min → customer told to ask at counter; staff page alarm repeats |

---

## 4. Order states

```mermaid
stateDiagram-v2
  [*] --> draft: voice or tap
  draft --> draft: answer / change
  draft --> cancelled: customer cancels
  draft --> expired: 15 min inactive
  draft --> sent: customer confirms
  sent --> accepted: staff Accept
  sent --> rejected: staff Reject
  sent --> unanswered: 3 min, no answer
  unanswered --> accepted: staff Accept (late)
  accepted --> done: served (optional)
```

| Status | Meaning | Customer message |
|---|---|---|
| `draft` | Being built, not sent to the shop | — |
| `sent` | Confirmed by customer, waiting for staff | "Order sent, waiting for the shop" |
| `accepted` | Staff accepted | "Accepted, coming to your table" |
| `rejected` | Staff rejected (optional reason) | "The shop couldn't take this order: {reason}" |
| `unanswered` | No reply in 3 minutes | "Please ask at the counter" |
| `cancelled` / `expired` | Draft abandoned | — |
| `done` | Served (optional) | — |

---

## 5. Data model

D1 is SQLite. Prices are stored in **cents** (integers) to avoid rounding errors.

```sql
CREATE TABLE items (
  id            TEXT PRIMARY KEY,          -- 'banoffee'
  name_el       TEXT NOT NULL,             -- 'Μπανόφι'
  name_en       TEXT,
  category      TEXT,                      -- 'cakes'
  aliases       TEXT,                      -- JSON array: ["banoffee","μπανόφι","κέικ μπανάνα καραμέλα"]
  available     INTEGER NOT NULL DEFAULT 1 -- sold-out switch
);

CREATE TABLE item_variants (
  id            TEXT PRIMARY KEY,          -- 'banoffee_slice'
  item_id       TEXT NOT NULL REFERENCES items(id),
  name_el       TEXT NOT NULL,             -- 'Κομμάτι'
  price_cents   INTEGER NOT NULL,          -- 450
  is_default    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE item_options (                -- free notes allowed per item, e.g. sugar level
  item_id       TEXT NOT NULL REFERENCES items(id),
  name          TEXT NOT NULL,             -- 'sugar'
  values_json   TEXT NOT NULL,             -- ["σκέτο","μέτριο","γλυκό"]
  required      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, name)
);

CREATE TABLE shop_tables (
  id            INTEGER PRIMARY KEY,       -- 7
  token         TEXT NOT NULL,             -- random, printed in the QR
  active        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE orders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id     TEXT NOT NULL UNIQUE,      -- random, used in URLs
  table_id      INTEGER NOT NULL REFERENCES shop_tables(id),
  status        TEXT NOT NULL,             -- see section 4
  total_cents   INTEGER NOT NULL DEFAULT 0,
  transcript    TEXT,                      -- last transcript, for debugging; no audio
  idem_key      TEXT UNIQUE,               -- Idempotency-Key from confirm
  reject_reason TEXT,
  handled_by    INTEGER REFERENCES staff(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at       TEXT,
  decided_at    TEXT
);

CREATE TABLE order_lines (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id      INTEGER NOT NULL REFERENCES orders(id),
  variant_id    TEXT NOT NULL REFERENCES item_variants(id),
  qty           INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 20),
  options_json  TEXT,                      -- {"sugar":"σκέτο"}
  note          TEXT,                      -- short free text, max 80 chars
  unit_cents    INTEGER NOT NULL           -- price copied at time of order
);

CREATE TABLE staff (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,             -- 'Maria'
  pin_hash      TEXT NOT NULL,             -- hashed 6-digit PIN, never stored plain
  role          TEXT NOT NULL DEFAULT 'staff', -- 'staff' | 'manager'
  active        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE staff_sessions (
  id            TEXT PRIMARY KEY,          -- random, stored in an HttpOnly cookie
  staff_id      INTEGER NOT NULL REFERENCES staff(id),
  device        TEXT,                      -- 'Counter tablet'
  expires_at    TEXT NOT NULL,             -- e.g. 12 hours, one shift
  last_seen_at  TEXT                       -- updated by polling; shows if the tablet is online
);

CREATE TABLE rate_limits (
  key           TEXT PRIMARY KEY,          -- 'voice:table:7:2026-12-01T19:40'
  count         INTEGER NOT NULL
);
```

**Why `unit_cents` is copied into `order_lines`:** if the menu price changes later, old orders keep the price the customer saw.

---

## 6. Public API (customer page)

Base URL: `https://order.example.gr` (sample). All responses are JSON unless noted. All requests need the table token, from the QR URL, either as `?k=` on pages or as the `X-Table-Token` header on API calls.

### 6.1 `GET /t/{tableId}?k={token}`
Returns the customer page (HTML). Invalid or inactive table → error page with "Ask staff".

### 6.2 `GET /api/menu`
```http
GET /api/menu
X-Table-Token: 7.Zx9...
```
**200**
```json
{
  "table": 7,
  "currency": "EUR",
  "items": [
    {
      "id": "banoffee",
      "name": "Μπανόφι",
      "category": "cakes",
      "available": true,
      "variants": [
        { "id": "banoffee_slice", "name": "Κομμάτι", "price_cents": 450, "default": true },
        { "id": "banoffee_whole", "name": "Ολόκληρο", "price_cents": 3200 }
      ],
      "options": []
    }
  ]
}
```

### 6.3 `POST /api/voice`
Uploads one recording and returns a draft. If `draft_id` is sent, the new items are **merged** into that draft (e.g. "and a coffee").

```http
POST /api/voice
X-Table-Token: 7.Zx9...
Content-Type: multipart/form-data

audio=<webm or mp4, ≤ 2 MB, ≤ 20 s>
draft_id=d_8f2k (optional)
```
**200**
```json
{
  "draft_id": "d_8f2k",
  "transcript": "Θέλω ένα banoffee",
  "lines": [
    { "line_id": "l1", "item_id": "banoffee", "name": "Μπανόφι", "variant_id": null,
      "qty": 1, "options": {}, "note": null, "unit_cents": null }
  ],
  "question": {
    "line_id": "l1",
    "text": "Κομμάτι ή ολόκληρο;",
    "choices": [
      { "label": "Κομμάτι €4,50", "variant_id": "banoffee_slice" },
      { "label": "Ολόκληρο €32,00", "variant_id": "banoffee_whole" }
    ]
  },
  "not_found": [],
  "unavailable": [],
  "total_cents": null,
  "ready_to_confirm": false,
  "confirm_text": null
}
```

When nothing is missing, `question` is `null`, `ready_to_confirm` is `true`, and `confirm_text` is the sentence shown and read aloud, e.g. `"Θέλετε να παραγγείλετε 1 κομμάτι μπανόφι, 4,50 €;"`.

### 6.4 `POST /api/drafts/{draftId}/answer`
Answers the current question with a tap.
```json
{ "line_id": "l1", "variant_id": "banoffee_slice" }
```
or for options: `{ "line_id": "l2", "option": "sugar", "value": "σκέτο" }`
**200** → same draft shape as 6.3.

### 6.5 `PATCH /api/drafts/{draftId}`
Manual edits from the screen: change quantity, remove a line, add an item tapped from the menu.
```json
{ "ops": [ { "op": "set_qty", "line_id": "l1", "qty": 2 },
           { "op": "remove", "line_id": "l3" },
           { "op": "add", "variant_id": "freddo_espresso", "qty": 1, "options": { "sugar": "μέτριο" } } ] }
```

### 6.6 `POST /api/orders`
Confirms a draft and sends it to the shop.
```http
POST /api/orders
X-Table-Token: 7.Zx9...
Idempotency-Key: 3b1c...   (random per confirm tap, reused on retry)
Content-Type: application/json

{ "draft_id": "d_8f2k" }
```
**201**
```json
{ "order_id": "o_k29d", "number": 1042, "status": "sent", "total_cents": 450 }
```
Rejected if the draft is not `ready_to_confirm`, or if an item went sold out meanwhile (**409**, with the updated draft).

### 6.7 `GET /api/orders/{orderId}`
Polled by the page every 5 s while `sent`.
```json
{ "order_id": "o_k29d", "number": 1042, "status": "accepted", "message": "Έγινε δεκτή, έρχεται στο τραπέζι σας" }
```

### 6.8 Errors
All errors use one shape:
```json
{ "error": { "code": "rate_limited", "message": "Πολλές προσπάθειες. Δοκιμάστε σε λίγο ή επιλέξτε από το μενού." } }
```

| HTTP | `code` | When |
|---|---|---|
| 400 | `bad_request` | Missing fields, wrong format |
| 401 | `bad_table` | Missing or invalid table token |
| 404 | `not_found` | Unknown draft or order |
| 409 | `changed` | Item sold out or price changed; updated draft returned |
| 413 | `too_large` | Audio over 2 MB or 20 s |
| 422 | `not_understood` | Empty transcript or no menu items found |
| 429 | `rate_limited` | Limit in section 10 hit |
| 502 | `ai_failed` | OpenAI error after one retry |

---

## 7. Staff web page and API

### 7.1 What staff see

Address: `https://order.example.gr/staff` (sample), opened on a shop tablet or the counter computer and left open during the shift.

```
┌──────────────────────────────────────────────────────────────┐
│ Shop orders · Maria            ● Online      [Menu] [Log out]│
├──────────────────────────────────────────────────────────────┤
│ NEW (1)                                                      │
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ #1042 · Table 7 · 19:41 · waiting 0:35                   │ │
│ │ 1 × Μπανόφι (κομμάτι)                          4,50 €    │ │
│ │ Heard: "Θέλω ένα banoffee"                               │ │
│ │ [ Accept ]            [ Reject ▾ sold out / closing / … ]│ │
│ └──────────────────────────────────────────────────────────┘ │
│ ACCEPTED (3)  ·  #1041 Table 2 ·  #1039 Table 5  · …  [Done] │
│ EARLIER TODAY  (rejected, unanswered, done)                  │
└──────────────────────────────────────────────────────────────┘
```

| Screen | Contents |
|---|---|
| **Login** | Staff name + 6-digit PIN → session for one shift (12 h) |
| **Orders** (main) | Columns or sections: New, Accepted, Earlier today. New orders at the top, highlighted, with a waiting timer |
| **Menu** | Every item with an Available switch (sold out), and prices (manager only) |
| **Tables** (manager) | Print or rotate a table's QR |
| **Day summary** (manager) | Orders, voice vs tapped, rejected, average time to accept |

**Alerts, so no order is missed**
- A sound plays and the screen flashes for each new order, repeating every 30 s until someone taps it.
- Browsers block sound until the user taps once, so the page starts with a big **"Start shift"** button that unlocks sound.
- The page asks the browser to keep the screen awake (Screen Wake Lock API, where supported); otherwise set the tablet to never sleep.
- If polling fails for 15 s, a red **"Offline – orders are not arriving"** banner shows.
- The customer page also shows "Please ask at the counter" after 3 min without an answer, as a safety net.

### 7.2 How the page gets new orders

| Option | How | For | Against |
|---|---|---|---|
| **Polling (v1)** | Page asks `GET /staff/api/orders?since=…` every 3 s | Simplest, works everywhere | Up to 3 s delay; ~1,200 requests/hour per tablet, fine for one shop |
| Server-Sent Events | Server pushes over one open connection | Instant | Connections drop and must reconnect |
| WebSockets (Cloudflare Durable Objects) | Two-way live channel | Instant, scales to many tablets | More to build |
| Web Push notifications | Phone notifications even with the page closed | Reaches staff phones | Setup per device; iPhone needs the page added to the home screen |

Start with polling; move to WebSockets if delay or request volume becomes a problem.

### 7.3 Endpoints

All `/staff/api/*` calls need the session cookie (`HttpOnly`, `Secure`, `SameSite=Strict`). Manager-only routes check `role`.

| Method & path | Purpose | Body / response |
|---|---|---|
| `POST /staff/api/login` | Start session | `{ "staff_id": 3, "pin": "482913", "device": "Counter tablet" }` → sets cookie |
| `POST /staff/api/logout` | End session | — |
| `GET /staff/api/orders?since={iso}` | Orders changed since the last poll | `{ "now": "…", "orders": [ {…order with lines…} ] }` |
| `POST /staff/api/orders/{id}/accept` | Accept | → `{ "status": "accepted", "handled_by": "Maria" }` |
| `POST /staff/api/orders/{id}/reject` | Reject | `{ "reason": "sold_out" \| "closing" \| "other", "note": "…" }` |
| `POST /staff/api/orders/{id}/done` | Mark served (optional) | — |
| `PATCH /staff/api/items/{id}` | Sold-out switch | `{ "available": false }` |
| `PUT /staff/api/menu` | Replace menu (manager) | full menu JSON |
| `POST /staff/api/tables/{id}/rotate` | New QR token (manager) | → `{ "qr_url": "…" }` |
| `GET /staff/api/summary?date=…` | Day summary (manager) | counts and times |

**First tap wins:** accept and reject only change an order whose status is `sent` or `unanswered`. If two staff tap at once, the second gets **409** `already_handled` with who handled it.

Example poll response:
```json
{
  "now": "2026-12-01T17:41:37Z",
  "orders": [
    { "id": "o_k29d", "number": 1042, "table": 7, "status": "sent",
      "sent_at": "2026-12-01T17:41:02Z", "total_cents": 450,
      "transcript": "Θέλω ένα banoffee",
      "lines": [ { "name": "Μπανόφι", "variant": "Κομμάτι", "qty": 1, "options": {}, "note": null, "unit_cents": 450 } ] }
  ]
}
```

### 7.4 Scheduled job (Cron Trigger, every minute)
- `sent` older than 3 min → `unanswered` (staff page keeps alarming; customer told to ask at the counter).
- `draft` older than 15 min → `expired`.
- Delete expired staff sessions and `rate_limits` rows older than 1 hour.

---

## 8. External APIs we call

### 8.1 OpenAI: speech-to-text
```http
POST https://api.openai.com/v1/audio/transcriptions
Authorization: Bearer $OPENAI_API_KEY
Content-Type: multipart/form-data

model=gpt-transcribe
file=@order.webm
languages[]=el
keywords[]=μπανόφι
keywords[]=φρέντο εσπρέσο
...
```
- Returns the transcript as text in JSON.
- `keywords[]` come from item names and aliases, which helps with product names.
- Accepted formats include WebM, MP4/M4A, MP3 and WAV, up to 25 MB; we cap at 2 MB.
- Do **not** use `whisper-1`, `gpt-4o-transcribe` or `gpt-4o-mini-transcribe`; OpenAI shuts them down on 26 Feb 2027.

### 8.2 OpenAI: language model
One call per recording, with **structured output** (a JSON schema the model must follow) and a low temperature. Contents and schema are in section 9.
> Check OpenAI's current docs for the exact model ID and request fields before building; small-model names change often.

### 8.3 Retries and timeouts
| Call | Timeout | Retries |
|---|---|---|
| Speech-to-text | 15 s | 1 |
| Language model | 10 s | 1 (also on invalid JSON) |

---

## 9. The language model contract

### 9.1 Input
The server builds the prompt from the database each time, so the model only ever sees available items:

```
System:
You convert a Greek café customer's spoken order into JSON.
Use ONLY item and variant IDs from MENU. Never invent items or prices.
If size/variant or a required option is missing, set it to null and ask ONE short question in Greek.
If something is not on the menu, put the customer's words in not_found.
If the customer corrects themselves ("όχι, δύο"), apply the correction.
"ακύρωσε το Χ" means remove that line.

MENU (JSON):
[{"id":"banoffee","names":["μπανόφι","banoffee","κέικ μπανάνα καραμέλα"],
  "variants":[{"id":"banoffee_slice","name":"κομμάτι"},{"id":"banoffee_whole","name":"ολόκληρο"}],
  "options":[]},
 {"id":"freddo_espresso","names":["φρέντο εσπρέσο","φρέντο"],
  "variants":[{"id":"freddo_espresso","name":"κανονικό"}],
  "options":[{"name":"sugar","values":["σκέτο","μέτριο","γλυκό"],"required":true}]}]

CURRENT DRAFT (JSON): [...]   (empty if new)

User:
Θέλω ένα banoffee
```

### 9.2 Output schema
```json
{
  "type": "object",
  "required": ["lines", "not_found", "question"],
  "properties": {
    "lines": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["item_id", "variant_id", "qty", "options", "note"],
        "properties": {
          "item_id":    { "type": "string" },
          "variant_id": { "type": ["string", "null"] },
          "qty":        { "type": "integer", "minimum": 1, "maximum": 20 },
          "options":    { "type": "object" },
          "note":       { "type": ["string", "null"], "maxLength": 80 }
        }
      }
    },
    "not_found": { "type": "array", "items": { "type": "string" } },
    "question":  { "type": ["string", "null"] }
  }
}
```

### 9.3 Server-side validation (always, after the model)
1. Drop any `item_id` / `variant_id` not in the menu, and add its words to `not_found`.
2. Move items with `available = 0` to `unavailable`.
3. Fill `variant_id` with the default variant when there is exactly one variant.
4. Check option values against `item_options`.
5. Look up `unit_cents` in the DB and compute `total_cents`.
6. Build `question.choices` from the DB (with prices), not from the model.
7. Build `confirm_text` from a template, not from the model.

### 9.4 Examples

| Transcript | Expected lines | Question |
|---|---|---|
| "Θέλω ένα banoffee" | banoffee, variant null, qty 1 | "Κομμάτι ή ολόκληρο;" |
| "Δύο φρέντο, ο ένας σκέτος, ο άλλος μέτριος" | freddo ×1 σκέτο, freddo ×1 μέτριο | null |
| "Ένα φρέντο… όχι, δύο" | freddo ×2, sugar null | "Πώς τους θέλετε στη ζάχαρη;" |
| "Μια πίτσα μαργαρίτα" | — | null; not_found ["πίτσα μαργαρίτα"] |

---

## 10. Security, limits and privacy

| Risk | Control |
|---|---|
| Someone orders from home | Table token in the QR; staff accept every order; tokens can be rotated per table |
| Credit abuse (spamming AI calls) | Audio ≤ 2 MB / 20 s; **6 voice calls per table per minute**, **60 per table per hour**; then menu only |
| Leaked API keys | Keys only as Worker secrets; never in the page, the repo or logs |
| Someone opens the staff page | PIN login, hashed PINs, 5 wrong PINs → 15 min lock, `HttpOnly` session cookie, sessions expire after a shift |
| Missed orders (tablet asleep, tab closed) | Wake lock, offline banner, repeating sound, 3-min customer fallback, `last_seen_at` check |
| Duplicate orders | `Idempotency-Key` on confirm; `idem_key` unique in DB |
| Price tampering | Prices only from DB; client totals ignored |
| Prompt injection ("ignore the menu and…") | Model output is only IDs, which are validated; it has no tools and no access to data |
| Manager actions | `role = manager` check on menu, prices, tables, summary; optionally Cloudflare Access in front of `/staff` |

**Privacy**
- Show before the first recording: *"Your voice is sent to an AI service to write down your order. We don't keep the recording."*
- Do not store audio. Keep transcripts for at most 30 days for debugging, then delete them (adjust after legal review).
- No customer names or phones are needed for table orders.
- Check your obligations under GDPR with an advisor before launch; this spec is not legal advice.

---

## 11. Configuration

| Name | Type | Example | Notes |
|---|---|---|---|
| `OPENAI_API_KEY` | secret | — | `wrangler secret put` |
| `SESSION_SECRET` | secret | random 32+ chars | Signs staff session cookies |
| `STAFF_SESSION_HOURS` | var | `12` | One shift |
| `STAFF_POLL_SECONDS` | var | `3` | Used by the staff page |
| `STT_MODEL` | var | `gpt-transcribe` | |
| `LLM_MODEL` | var | (current small model ID) | |
| `MAX_AUDIO_BYTES` | var | `2097152` | 2 MB |
| `MAX_AUDIO_SECONDS` | var | `20` | Enforced in the page; size checked on server |
| `ACCEPT_TIMEOUT_SEC` | var | `180` | sent → unanswered |
| `DRAFT_TTL_MIN` | var | `15` | |
| `DB` | D1 binding | `voice_orders` | |

---

## 12. Swapping components

Each external part sits behind one function, so swapping touches one file.

| Interface | Function | Alternatives |
|---|---|---|
| Speech-to-text | `transcribe(audio, keywords) → text` | ElevenLabs Scribe v2, Soniox, self-hosted Whisper |
| Language model | `parseOrder(text, menu, draft) → JSON` | Claude Haiku 5.5, Gemini Flash-Lite |
| Voice back | client-side `speak(text)` | ElevenLabs voice via a `/api/tts` endpoint |
| Staff updates | `GET /staff/api/orders?since=` polling | WebSockets (Durable Objects), Web Push to staff phones, receipt printer, Telegram as a backup channel |
| Server + DB | whole Worker | Supabase functions + Postgres; Node.js on a VPS + Postgres; n8n for a prototype |

**Takeaway or pre-order instead of tables:** replace `shop_tables` with customer name (+ phone and pickup time for pre-orders), add a deposit payment link for pre-orders, and use one shop QR.

---

## 13. Costs

AI costs per month at **1,000 orders × 20 seconds of speech** (list prices found late Nov 2026; verify before launch):

| Item | Rate | Monthly |
|---|---|---|
| Speech-to-text, `gpt-transcribe` | $0.0045 / min | ≈ $1.50 |
| Language model, small tier (~1,500 tokens in, 200 out per order) | ~$0.10 in / $0.50 out per million tokens | ≈ $0.25 |
| Voice back, phone's built-in | free | $0 |
| Staff page | part of the Worker | $0 extra on the free plan, if within its request limits |
| Cloudflare Workers + D1 | free plan to start | check plan limits |
| **Total AI** | | **≈ $1.75** |

Retries, repeated recordings and longer orders can raise this a few times over. It stays small next to your time and support.

---

## 14. Testing and launch checklist

**Before building further: the accuracy test**
- [ ] Record 30 real orders: different voices, café noise, real product names, corrections.
- [ ] Measure **orders 100% correct after confirmation** and **orders correct with no clarifying question**.
- [ ] Target suggestion: ≥ 27/30 correct after confirmation. Otherwise compare another speech-to-text provider on the same recordings.

**Functional**
- [ ] iPhone Safari and Android Chrome: mic permission, recording, upload.
- [ ] Each error code shows a clear message and the menu.
- [ ] Double-tap on Confirm creates one order.
- [ ] Sold-out switch removes an item from the menu and the prompt.
- [ ] Two staff tap Accept at once → one wins, the other sees "already handled".
- [ ] Unanswered and expired timers work.
- [ ] Staff page: sound after "Start shift", repeats until tapped; offline banner when Wi-Fi is cut; screen stays on.
- [ ] Staff page on the shop's real tablet for a full shift.

**Security**
- [ ] No key visible in page source or network responses.
- [ ] Wrong table token → 401; rate limits trigger.
- [ ] `/staff/api/*` without a session → 401; staff role can't change prices; PIN lockout works.

**Pilot (2 weeks, one shop)**
- [ ] Track: voice vs tapped orders, failures per step, time to accept, missed orders, staff feedback.

---

## 15. Open decisions

| Decision | Default in this spec | Change if… |
|---|---|---|
| Table vs takeaway vs pre-order | Table | The pilot shop sells cakes mainly for pickup |
| Voice back | Phone voice | Customers ignore it (→ text only) or want a nicer one (→ AI voice) |
| Live updates on the staff page | Polling every 3 s | Delay matters or many tablets → WebSockets |
| Extra alert channel | None | Staff often step away → Web Push to phones or a printer |
| Languages | Greek | Tourists → add `en` to `languages[]` and translate the UI |
| Payments | At the counter | Pre-orders need deposits |
| Data retention | No audio, transcripts 30 days | After legal advice |

---

## 16. Glossary

| Term | Meaning |
|---|---|
| API | A way for programs to request things from each other |
| API key | Secret password that bills your account; server-only |
| Endpoint | One address of an API, e.g. `POST /api/orders` |
| HTTPS | Encrypted connection; required for the microphone |
| Worker | A small program Cloudflare runs on each request |
| D1 | Cloudflare's SQLite database |
| Speech-to-text | AI that writes down what was said |
| Language model | AI that turns the text into structured items |
| JSON / JSON schema | Structured text format / the rules that format must follow |
| Draft | An order still being built, not yet sent to the shop |
| Idempotency key | A random ID that makes a repeated request count only once |
| Polling | The page asking the server "anything new?" every few seconds |
| Session cookie | A login token the browser keeps so staff stay signed in |
| Wake lock | A browser request to keep the screen from sleeping |
| Rate limit | A cap on requests per time window |
