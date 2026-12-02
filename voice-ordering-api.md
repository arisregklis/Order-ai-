# Voice Ordering System: Architecture & API Specification

**Version:** 0.4 (draft) · **Date:** 1 Dec 2026 · **Status:** design, nothing built yet

A customer scans a QR code at a table, says their order in Greek or taps it on the menu, confirms it on screen, and staff accept it on the shop's own web page.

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
> | Shop side | Staff web page on a tablet: live orders, Accept / Reject, taking-orders and sold-out switches |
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

1. **The AI never sets prices.** The language model returns item IDs, quantities, option values and short notes. The server validates them and looks up prices in the database.
2. **Nothing reaches the shop without the customer's confirmation**, and nothing is made without the shop's acceptance.
3. **Voice is optional.** The menu is always tappable, and voice falls back to the menu after two failures.
4. **API keys live only on the server**, never in the page.
5. **No audio is stored.** Only the text transcript and the order are kept.

---

## 2. Components and responsibilities

| Component | Runs where | Does | Does not |
|---|---|---|---|
| Customer page | Customer's browser | Shows menu, builds the draft from taps or a recording (`MediaRecorder`), reads it aloud, sends confirmation or cancellation, polls status | Hold any API key, calculate prices |
| Worker (server) | Cloudflare | Validates table token, checks the shop is open, rate-limits, checks audio, calls OpenAI, validates against menu, writes questions, prices, saves, serves the staff page and its API | Store audio |
| D1 database | Cloudflare | Menu, tables, drafts, orders and their lines, shop state, rate-limit counters | — |
| OpenAI speech-to-text | OpenAI | Audio → Greek text | Understand the order |
| OpenAI language model | OpenAI | Text + menu → structured lines (JSON) | Set prices, decide availability, ask questions |
| Staff page | Shop tablet browser | Shows live orders with sound alert, Accept / Reject / Cancel, taking-orders and sold-out switches | Hold API keys |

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
  W-->>C: menu (items, prices, ordering_open)
  Note over C: Customer taps "Order with AI", speaks, taps stop
  C->>W: POST /api/voice (audio, table token, draft id?)
  W->>D: shop open? per-table rate limit
  W->>W: check audio size, format and length
  W->>D: shop-wide daily cap (counted only now)
  W->>O: transcribe (gpt-transcribe, el, menu keywords)
  O-->>W: "Θέλω ένα banoffee"
  W->>O: text + menu + current draft → JSON
  O-->>W: {ops:[add banoffee x1, variant null]}
  W->>D: validate IDs, price, save draft
  W-->>C: draft + question written by the server
  Note over C: Customer taps "Slice"
  C->>W: POST /api/drafts/{draftId}/answer
  W-->>C: draft: 1 × Banoffee slice €4.50
  Note over C: Shown + read aloud, Customer taps Confirm
  C->>W: POST /api/orders (draft id, idempotency key)
  W->>D: shop open? create order from draft, status = sent
  W-->>C: order o_k29d, number 1042, status sent
  S->>W: GET /staff/api/orders?since=…&heartbeat=1 (every 3 s, after "Start shift")
  W->>D: record heartbeat (at most once per 10 s)
  W-->>S: order 1042 (new) → sound + highlight
  S->>W: POST /staff/api/orders/o_k29d/accept
  W->>D: status = accepted
  C->>W: GET /api/orders/o_k29d (polling until a final status)
  W-->>C: accepted
```

### 3.2 Step by step

| # | Step | Customer sees | System does | If it fails |
|---|---|---|---|---|
| 1 | Scan QR | Menu + "Order with AI" | Validates `table` + `k` token; reports whether the shop is taking orders | Invalid token → "Ask staff for help". Shop closed or offline → menu only, ordering disabled |
| 2 | Record | Recording, max 20 s | Browser records; nothing sent until stop | Mic denied → tappable menu |
| 3 | Upload | "One moment…" | `POST /api/voice`; shop, rate, size and length checks | 413 / 429 / 503 → message + menu |
| 4 | Transcribe | — | OpenAI `gpt-transcribe`, `languages[]=el`, menu `keywords[]` | Empty text → "Didn't catch that, try again" |
| 5 | Understand | — | Language model returns JSON per the contract (section 9) | Invalid JSON → retry once, then menu |
| 6 | Validate & price | Draft with prices | Unknown IDs dropped, sold-out flagged, prices from DB | All items unknown → "Not on our menu" + suggestions |
| 7 | Clarify | One question at a time, with buttons | Server writes `question` and `choices` for the first missing detail | Customer taps a choice, records again, or removes the line |
| 8 | Confirm | "1 × Banoffee slice, €4.50", any notes + Confirm / Change / Cancel | Optional `speechSynthesis` read-out | Change → record again; the draft is kept and merged. Cancel → `DELETE` the draft |
| 9 | Submit | "Order sent" | Draft → order, `Idempotency-Key` prevents duplicates | Network loss → retry with same key. Shop closed → 503, draft kept |
| 10 | Shop | — | Staff page picks up the order within ~3 s, plays a sound, shows it at the top | Staff page offline → red banner on the tablet; after 30 s the server refuses new orders; orders already sent follow the normal timers (`unanswered` after 3 min, `missed` after 15 min) |
| 11 | Accept | "Accepted, coming to your table" | Staff tap Accept; status updates; the customer page keeps polling until a final status (6.9) | No answer in 3 min → customer told to ask at counter, alarm repeats, and the screen still updates if staff answer late; no answer in 15 min → `missed`. Customer can cancel until accepted |

**Ordering by tapping (no voice):** the first item tapped on the menu calls `POST /api/drafts`, later changes call `PATCH /api/drafts/{draftId}`, and the flow continues at step 7. This path makes no AI calls.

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
  sent --> cancelled: customer cancels
  sent --> unanswered: 3 min, no answer
  unanswered --> accepted: staff Accept (late)
  unanswered --> rejected: staff Reject
  unanswered --> cancelled: customer cancels
  unanswered --> missed: 15 min after sending
  accepted --> cancelled: staff Cancel
  accepted --> done: served (optional)
  cancelled --> [*]
  expired --> [*]
  rejected --> [*]
  missed --> [*]
  done --> [*]
```

Drafts and orders are stored separately (section 5). A draft is `open`, `confirmed`, `cancelled` or `expired`; confirming it creates an order with status `sent`.

| Status | Stored in | Meaning | Customer message |
|---|---|---|---|
| `draft` (stored as `open`) | `drafts` | Being built, not sent to the shop | — |
| `confirmed` | `drafts` | Turned into an order | (the order's message) |
| `expired` | `drafts` | Untouched for 15 minutes | "Your order timed out, please start again" |
| `cancelled` | `drafts`, `orders` | Dropped by the customer, or by staff after accepting | "Order cancelled" |
| `sent` | `orders` | Confirmed by customer, waiting for staff | "Order sent, waiting for the shop" |
| `accepted` | `orders` | Staff accepted | "Accepted, coming to your table" |
| `rejected` | `orders` | Staff rejected (with a reason) | "The shop couldn't take this order: {reason}" |
| `unanswered` | `orders` | No reply in 3 minutes; staff can still accept or reject | "Please ask at the counter. This screen will update if the shop answers" |
| `missed` | `orders` | No reply in 15 minutes; closed | "Please ask at the counter" |
| `done` | `orders` | Served (optional) | — |

Every status change is a conditional update (`UPDATE … WHERE status IN (…)`), so when two actions race, only the first one applies.

---

## 5. Data model

D1 is SQLite. Prices are stored in **cents** (integers) to avoid rounding errors. Timestamps are UTC text in the same ISO 8601 form the API uses (`2026-12-01T17:41:02Z`).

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

CREATE TABLE item_options (                -- choices per item, e.g. sugar level
  item_id       TEXT NOT NULL REFERENCES items(id),
  name          TEXT NOT NULL,             -- 'sugar'
  question_el   TEXT NOT NULL,             -- 'Πόση ζάχαρη;'
  values_json   TEXT NOT NULL,             -- ["σκέτο","μέτριο","γλυκό"]
  required      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, name)
);

CREATE TABLE shop_tables (
  id            INTEGER PRIMARY KEY,       -- 7
  token         TEXT NOT NULL,             -- random, printed in the QR
  active        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE drafts (
  id            TEXT PRIMARY KEY,          -- 'd_…', random, at least 128 bits
  table_id      INTEGER NOT NULL REFERENCES shop_tables(id),
  status        TEXT NOT NULL DEFAULT 'open', -- 'open' | 'confirmed' | 'cancelled' | 'expired'
  source        TEXT NOT NULL DEFAULT 'tap', -- 'tap' | 'voice'; set to 'voice' once any recording is merged
  transcript    TEXT,                      -- last transcript; no audio
  next_seq      INTEGER NOT NULL DEFAULT 1, -- next line position; never goes down
  version       INTEGER NOT NULL DEFAULT 0, -- raised on every change
  not_found_json TEXT,                     -- words from the last recording that matched nothing
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) -- drives expiry
);

CREATE TABLE draft_lines (
  draft_id      TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  line_id       TEXT NOT NULL,             -- 'l' || seq, e.g. 'l1'; never reused within a draft
  seq           INTEGER NOT NULL,          -- order the line was added; always sort by this, never by line_id
  item_id       TEXT NOT NULL REFERENCES items(id),
  variant_id    TEXT REFERENCES item_variants(id), -- NULL until chosen
  qty           INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 20),
  options_json  TEXT,                      -- {"sugar":"σκέτο"}; missing key = not chosen yet
  note          TEXT CHECK (length(note) <= 80), -- untrusted free text
  quoted_cents  INTEGER,                   -- unit price last shown; NULL until variant chosen
  PRIMARY KEY (draft_id, line_id),
  UNIQUE (draft_id, seq)
);

CREATE TABLE orders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT, -- order number shown to people
  public_id     TEXT NOT NULL UNIQUE,      -- 'o_…', random, at least 128 bits, used in URLs
  draft_id      TEXT NOT NULL UNIQUE,      -- one order per draft (no foreign key: drafts are deleted)
  table_id      INTEGER NOT NULL REFERENCES shop_tables(id),
  status        TEXT NOT NULL,             -- see section 4
  source        TEXT NOT NULL,             -- 'tap' | 'voice', copied from the draft; kept after transcripts are deleted
  total_cents   INTEGER NOT NULL,
  transcript    TEXT,                      -- copied from the draft; deleted after 30 days
  idem_key      TEXT NOT NULL UNIQUE,      -- Idempotency-Key from confirm
  reject_reason TEXT,
  cancelled_by  TEXT,                      -- 'customer' | 'staff'
  sent_at       TEXT NOT NULL,
  decided_at    TEXT,
  updated_at    TEXT NOT NULL              -- set on every change; used by staff polling
);

CREATE TABLE order_lines (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id      INTEGER NOT NULL REFERENCES orders(id),
  position      INTEGER NOT NULL,          -- 1, 2, 3…: the draft lines' seq order, renumbered
  variant_id    TEXT NOT NULL REFERENCES item_variants(id),
  qty           INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 20),
  options_json  TEXT,                      -- {"sugar":"σκέτο"}
  note          TEXT CHECK (length(note) <= 80), -- untrusted free text
  unit_cents    INTEGER NOT NULL           -- price copied at time of order
);

CREATE TABLE shop_state (                  -- always exactly one row
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  accepting     INTEGER NOT NULL DEFAULT 0, -- staff "Taking orders" switch
  last_seen_at  TEXT                       -- staff page heartbeat; written at most once per 10 s (7.2)
);
INSERT INTO shop_state (id) VALUES (1);

CREATE TABLE rate_limits (
  key           TEXT PRIMARY KEY,          -- 'voice:table:7:2026-12-01T17:40', 'voice:all:2026-12-01' (UTC)
  count         INTEGER NOT NULL,
  expires_at    TEXT NOT NULL              -- end of the counting window
);
```

**Drafts vs orders:** draft lines may be incomplete (`variant_id` and `quoted_cents` empty). Order lines may not. Confirming copies a complete draft into `orders` and `order_lines`, keeping the lines in `seq` order.

**Line order:** a new line takes the draft's `next_seq`, which then goes up by one in the same statement. `line_id` is `'l'` followed by that number. Lines are always listed, questioned and copied in `seq` order; sorting by the text `line_id` would put `l10` before `l2`.

**Source:** a draft starts as `tap` and becomes `voice` as soon as one recording is merged into it, even if it is later edited by tapping. The order keeps this value, so voice vs tapped figures still work after transcripts are deleted.

**Why `unit_cents` is copied into `order_lines`:** if the menu price changes later, old orders keep the price the customer saw.

---

## 6. Public API (customer page)

Base URL: `https://order.example.gr` (sample). All responses are JSON unless noted. All requests need the table token from the QR URL: as `?k={token}` on pages, or as the header `X-Table-Token: {tableId}.{token}` on API calls. The server checks it, and that the table is active, on every request.

**Ownership:** every draft and order belongs to one table. A request for a draft or order of another table gets **404** `not_found`, the same as an unknown ID. Draft and order IDs are random (at least 128 bits; the ones shown here are shortened). Rate limits are listed in section 10.

**Shop open:** the shop is open when the staff "Taking orders" switch is on **and** the staff page has polled within the last 30 s. While it is closed, `POST /api/voice`, `POST /api/drafts` and `POST /api/orders` return **503** `shop_closed`.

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
  "ordering_open": true,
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
Uploads one recording and returns a draft. If `draft_id` is sent, the recording is **merged** into that draft: new items are added, and corrections or removals ("όχι, δύο φρέντο", "ακύρωσε το μπανόφι") change the existing lines by their `line_id` (section 9). Existing lines keep their `line_id`.

**Recording format:** the page records **mono at 32 kbps** (`MediaRecorder` with `audioBitsPerSecond: 32000`), so 20 s is about 80 KB. Browsers may ignore the requested bitrate; the 512 KB cap leaves room for about 200 kbps.

```http
POST /api/voice
X-Table-Token: 7.Zx9...
Content-Type: multipart/form-data

audio=<webm (Opus) or mp4 (AAC), ≤ 512 KB, ≤ 20 s>
draft_id=d_8f2k (optional)
```

The server checks, in this order, and stops at the first failure. Nothing is sent to OpenAI unless all pass.

1. Table token, then that the shop is open. If `draft_id` is given, that the draft belongs to this table and is `open`.
2. Per-table rate limit.
3. Size ≤ 512 KB.
4. Format is WebM/Opus or MP4/AAC, and **length ≤ 20 s** (1 s tolerance), measured by the server from the audio frames. The length declared in the file header, or by the page, is not trusted. A file whose length can't be measured is refused.
5. Daily voice cap for the whole shop. The counter goes up here, just before the AI call, so uploads refused at steps 1–4 never use it up.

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
    "field": "variant",
    "text": "Μπανόφι: κομμάτι ή ολόκληρο;",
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

When a required option is missing, `question` has this shape instead:
```json
{ "line_id": "l2", "field": "option", "option": "sugar", "text": "Φρέντο εσπρέσο: πόση ζάχαρη;",
  "choices": [ { "label": "Σκέτο", "value": "σκέτο" }, { "label": "Μέτριο", "value": "μέτριο" }, { "label": "Γλυκό", "value": "γλυκό" } ] }
```

When nothing is missing, `question` is `null`, `ready_to_confirm` is `true`, and `confirm_text` is the sentence shown and read aloud, e.g. `"Θέλετε να παραγγείλετε 1 κομμάτι μπανόφι, 4,50 €;"`. It includes any notes. A draft with no lines is never ready.

### 6.4 `POST /api/drafts`
Creates a draft from menu taps, without voice.
```http
POST /api/drafts
X-Table-Token: 7.Zx9...
Content-Type: application/json

{ "ops": [ { "op": "add", "variant_id": "freddo_espresso", "qty": 1, "options": {} } ] }
```
Only `add` operations are allowed here, and at least one. **201** → same draft shape as 6.3, with `transcript` null. A missing required option produces a `question`, as with voice.

### 6.5 `POST /api/drafts/{draftId}/answer`
Answers a question with a tap.
```json
{ "line_id": "l1", "variant_id": "banoffee_slice" }
```
or for options: `{ "line_id": "l2", "option": "sugar", "value": "σκέτο" }`
**200** → same draft shape as 6.3, with the next question if anything is still missing. A value that isn't valid for that line → **400**. If the line no longer exists, for example because a recording merged meanwhile removed it → **409** `changed`, with the current draft.

### 6.6 `PATCH /api/drafts/{draftId}`
Manual edits from the screen: change quantity, remove a line or its note, add an item tapped from the menu.
```json
{ "ops": [ { "op": "set_qty", "line_id": "l1", "qty": 2 },
           { "op": "remove_note", "line_id": "l2" },
           { "op": "remove", "line_id": "l3" },
           { "op": "add", "variant_id": "freddo_espresso", "qty": 1, "options": { "sugar": "μέτριο" } } ] }
```
**200** → same draft shape as 6.3. An op naming a line that no longer exists → **409** `changed`, with the current draft, and no op is applied.

### 6.7 `DELETE /api/drafts/{draftId}`
The customer cancels the draft. **200** → `{ "draft_id": "d_8f2k", "status": "cancelled" }`

Calls 6.3 (with `draft_id`), 6.5, 6.6 and 6.7 work only on an `open` draft; otherwise **409** `draft_closed`. Each successful change updates the draft's `updated_at` and raises its `version`. A change that would take a draft past 20 lines → **400**.

### 6.8 `POST /api/orders`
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
The server works in this order:

1. If this `Idempotency-Key` already created an order for this table and draft, return that order (**200**). Any other reuse of a key → **400**.
2. Check the rate limit, then that the shop is open (**503** `shop_closed`; the draft is kept).
3. Check the draft belongs to the table (**404**), is `open` (**409** `draft_closed`) and is ready (**409** `not_ready`).
4. If an item went sold out or its price changed, **409** `changed`, with the updated draft.
5. In one transaction (a D1 batch), with both conditions checked **inside the write itself**, not read beforehand:
   - mark the draft `confirmed` only if it is still `open` with the `version` that was checked, **and** the table has fewer than 3 orders in `sent` or `unanswered`, e.g. `UPDATE drafts SET status='confirmed' WHERE id=? AND status='open' AND version=? AND (SELECT COUNT(*) FROM orders WHERE table_id=? AND status IN ('sent','unanswered')) < 3`;
   - create the order and its lines only if that update changed a row (`INSERT … SELECT … WHERE changes() = 1`, or an equivalent check in the same batch).

   If nothing was written, read again to see why: the key already created an order → return it (**200**); the table has 3 waiting orders → **429** `too_many_waiting`; the draft changed or closed → start again from step 1.

Because the count and the insert happen in one write, parallel confirms of different drafts from one table can't exceed 3 waiting orders.

### 6.9 `GET /api/orders/{orderId}`
The page keeps polling until the order reaches a final status, so a late accept, a reject or a closed order always reaches the customer:

| Status | Polling |
|---|---|
| `sent`, `unanswered` | every 5 s |
| `accepted` | every 30 s, so a staff cancel is shown |
| `rejected`, `cancelled`, `missed`, `done` | stop |

The page also stops when it is closed, and checks once when it is reopened or comes back into view.
```json
{ "order_id": "o_k29d", "number": 1042, "status": "accepted", "message": "Έγινε δεκτή, έρχεται στο τραπέζι σας" }
```

### 6.10 `POST /api/orders/{orderId}/cancel`
The customer cancels a sent order. Allowed while it is `sent` or `unanswered`. **200** → `{ "order_id": "o_k29d", "status": "cancelled" }`. Once staff have accepted, rejected or closed it → **409** `already_handled`; the page reloads the status, and the customer asks at the counter.

### 6.11 Errors
All errors use one shape:
```json
{ "error": { "code": "rate_limited", "message": "Πολλές προσπάθειες. Δοκιμάστε σε λίγο ή επιλέξτε από το μενού." } }
```

| HTTP | `code` | When |
|---|---|---|
| 400 | `bad_request` | Missing fields, wrong format, unreadable audio, invalid answer |
| 401 | `bad_table` | Missing or invalid table token |
| 404 | `not_found` | Unknown draft or order, or one belonging to another table |
| 409 | `changed` | Item sold out, price changed, or the line was changed or removed meanwhile; updated draft returned |
| 409 | `draft_closed` | Draft is confirmed, cancelled or expired |
| 409 | `not_ready` | Confirm on a draft with missing details or no lines |
| 409 | `already_handled` | The order's status no longer allows this action |
| 413 | `too_large` | Audio over 512 KB or longer than 20 s |
| 422 | `not_understood` | Empty transcript or no menu items found |
| 429 | `rate_limited` | A per-table limit in section 10 hit |
| 429 | `too_many_waiting` | The table already has 3 orders waiting for staff |
| 429 | `daily_limit` | Shop-wide daily voice cap reached; menu still works |
| 502 | `ai_failed` | OpenAI error after one retry |
| 503 | `shop_closed` | Staff switch off, or staff page offline |

---

## 7. Staff web page and API

### 7.1 What staff see

Address: `https://order.example.gr/staff` (sample), opened on a shop tablet or the counter computer and left open during the shift. **How access to this page is restricted is not decided yet** (sections 10 and 15).

```
┌──────────────────────────────────────────────────────────────┐
│ Shop orders      ● Online      [Taking orders: ON]    [Menu] │
├──────────────────────────────────────────────────────────────┤
│ NEW (1)                                                      │
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ #1042 · Table 7 · 19:41 · waiting 0:35                   │ │
│ │ 1 × Μπανόφι (κομμάτι)                          4,50 €    │ │
│ │ Heard: "Θέλω ένα banoffee"                               │ │
│ │ [ Accept ]            [ Reject ▾ sold out / closing / … ]│ │
│ └──────────────────────────────────────────────────────────┘ │
│ ACCEPTED (3)  ·  #1041 Table 2  · …        [Done] [Cancel]   │
│ EARLIER TODAY  (rejected, cancelled, missed, done)           │
└──────────────────────────────────────────────────────────────┘
```

| Screen | Contents |
|---|---|
| **Orders** (main) | Columns or sections: New, Accepted, Earlier today. New and unanswered orders at the top, highlighted, with a waiting timer. Customer notes shown on their line, marked as notes. "Taking orders" switch |
| **Menu** | Every item with an Available switch (sold out), and prices |
| **Tables** | Print or rotate a table's QR |
| **Day summary** | Orders, voice vs tapped (from `orders.source`), rejected, cancelled, missed, average time to accept |

**Alerts, so no order is missed**
- A sound plays and the screen flashes for each new order, repeating every 30 s until someone taps it, or the order is cancelled or closed.
- Browsers block sound until the user taps once, so the page starts with a big **"Start shift"** button that unlocks sound and turns "Taking orders" on.
- Staff turn "Taking orders" off to pause or at closing time.
- The page asks the browser to keep the screen awake (Screen Wake Lock API, where supported); otherwise set the tablet to never sleep.
- If polling fails for 15 s, a red **"Offline – orders are not arriving"** banner shows.
- **The heartbeat starts only after "Start shift".** Before that tap, the page may poll to show orders, but without `heartbeat=1`, so it doesn't keep the shop open. After a reload, crash or tab restore, sound is locked again, so the page shows "Start shift" and stops sending the heartbeat. Within 30 s the shop closes until someone taps it, so orders can't arrive at a muted tablet.
- If the server hears no heartbeat for 30 s, it treats the shop as closed and refuses new orders until the heartbeat resumes.
- The customer page also shows "Please ask at the counter" after 3 min without an answer, as a safety net.

### 7.2 How the page gets new orders

| Option | How | For | Against |
|---|---|---|---|
| **Polling (v1)** | Page asks `GET /staff/api/orders?since=…` every 3 s | Simplest, works everywhere | Up to 3 s delay; ~1,200 requests/hour per tablet, fine for one shop |
| Server-Sent Events | Server pushes over one open connection | Instant | Connections drop and must reconnect |
| WebSockets (Cloudflare Durable Objects) | Two-way live channel | Instant, scales to many tablets | More to build |
| Web Push notifications | Phone notifications even with the page closed | Reaches staff phones | Setup per device; iPhone needs the page added to the home screen |

Start with polling; move to WebSockets if delay or request volume becomes a problem.

**Heartbeat writes:** a poll with `heartbeat=1` writes `shop_state.last_seen_at` only when the stored value is more than 10 s old, in one conditional statement (`UPDATE shop_state SET last_seen_at=? WHERE id=1 AND (last_seen_at IS NULL OR last_seen_at < ?)`). That is at most 6 writes a minute for the whole shop, however many tablets poll, instead of a write on every poll. 10 s is accurate enough for the 30 s offline rule.

### 7.3 Endpoints

> **These routes have no access control defined yet.** It must be added before launch (section 10).

`{id}` is the order's public ID (`o_…`) for orders, the item ID for items and the table number for tables.

| Method & path | Purpose | Body / response |
|---|---|---|
| `GET /staff/api/orders?since={iso}&heartbeat=1` | Orders with `updated_at` at or after `since`, lines in `position` order. With `heartbeat=1` (sent only after "Start shift") it is also the heartbeat | `{ "now": "…", "accepting": true, "orders": [ {…order with lines…} ] }` |
| `PUT /staff/api/shop` | "Taking orders" switch | `{ "accepting": false }` |
| `POST /staff/api/orders/{id}/accept` | Accept | → `{ "status": "accepted" }` |
| `POST /staff/api/orders/{id}/reject` | Reject | `{ "reason": "sold_out" \| "closing" \| "no_customer" \| "other", "note": "…" }` |
| `POST /staff/api/orders/{id}/cancel` | Cancel an accepted order | → `{ "status": "cancelled" }` |
| `POST /staff/api/orders/{id}/done` | Mark served (optional) | — |
| `PATCH /staff/api/items/{id}` | Sold-out switch | `{ "available": false }` |
| `PUT /staff/api/menu` | Replace menu | full menu JSON |
| `POST /staff/api/tables/{id}/rotate` | New QR token | → `{ "qr_url": "…" }` |
| `GET /staff/api/summary?date=…` | Day summary | counts by status and by `source`, and times |

**First tap wins:** accept and reject only change an order whose status is `sent` or `unanswered`; cancel and done only change an `accepted` order. Otherwise the call gets **409** `already_handled`, and the next poll shows the current status. This also covers a customer cancelling just as staff tap Accept.

Example poll response:
```json
{
  "now": "2026-12-01T17:41:37Z",
  "accepting": true,
  "orders": [
    { "id": "o_k29d", "number": 1042, "table": 7, "status": "sent", "source": "voice",
      "sent_at": "2026-12-01T17:41:02Z", "total_cents": 450,
      "transcript": "Θέλω ένα banoffee",
      "lines": [ { "name": "Μπανόφι", "variant": "Κομμάτι", "qty": 1, "options": {}, "note": null, "unit_cents": 450 } ] }
  ]
}
```

### 7.4 Scheduled job (Cron Trigger, every minute)
- `sent` orders older than 3 min → `unanswered` (staff page keeps alarming; customer told to ask at the counter).
- `unanswered` orders sent more than 15 min ago → `missed`.
- `open` drafts not updated for 15 min → `expired`.
- Delete drafts that are no longer `open` and were last updated more than 24 h ago, with their lines and transcripts.
- Set `orders.transcript` to empty (`NULL`) on orders sent more than 30 days ago.
- Delete `rate_limits` rows past `expires_at`.

Order status changes made by this job also set `updated_at`.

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
- Accepted formats include WebM, MP4/M4A, MP3 and WAV, up to 25 MB; we accept only WebM and MP4, capped at 512 KB and 20 s (6.3).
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
You convert a Greek café customer's spoken order into a list of changes (ops) to CURRENT DRAFT.
Use ONLY item and variant IDs from MENU, and line_ids from CURRENT DRAFT. Never invent items, lines or prices.
- "add": a new item. line_id null.
- "update": change an existing line, named by its line_id. Fields you don't change are null.
- "remove": delete an existing line, named by its line_id ("ακύρωσε το Χ").
If the customer corrects something already in CURRENT DRAFT ("όχι, δύο"), use "update", not "add".
If size/variant is missing, set variant_id to null. If a required option is missing, leave it out.
Do not ask questions.
Use note only for a short preparation request in the customer's own words; otherwise null.
If something is not on the menu, put the customer's words in not_found.

MENU (JSON):
[{"id":"banoffee","names":["μπανόφι","banoffee","κέικ μπανάνα καραμέλα"],
  "variants":[{"id":"banoffee_slice","name":"κομμάτι"},{"id":"banoffee_whole","name":"ολόκληρο"}],
  "options":[]},
 {"id":"freddo_espresso","names":["φρέντο εσπρέσο","φρέντο"],
  "variants":[{"id":"freddo_espresso","name":"κανονικό"}],
  "options":[{"name":"sugar","values":["σκέτο","μέτριο","γλυκό"],"required":true}]}]

CURRENT DRAFT (JSON, lines in seq order; [] if new):
[{"line_id":"l1","item_id":"banoffee","variant_id":"banoffee_slice","qty":1,"options":[],"note":null}]

User:
Και ένα φρέντο σκέτο
```

The draft is sent with each line's `line_id`, so the model can refer to existing lines instead of returning the whole order again.

### 9.2 Output schema
```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["ops", "not_found"],
  "properties": {
    "ops": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["op", "line_id", "item_id", "variant_id", "qty", "options", "note"],
        "properties": {
          "op":         { "type": "string", "enum": ["add", "update", "remove"] },
          "line_id":    { "type": ["string", "null"] },
          "item_id":    { "type": ["string", "null"] },
          "variant_id": { "type": ["string", "null"] },
          "qty":        { "type": ["integer", "null"], "minimum": 1, "maximum": 20 },
          "options": {
            "type": "array",
            "items": {
              "type": "object",
              "additionalProperties": false,
              "required": ["name", "value"],
              "properties": { "name": { "type": "string" }, "value": { "type": "string" } }
            }
          },
          "note":       { "type": ["string", "null"] }
        }
      }
    },
    "not_found": { "type": "array", "items": { "type": "string" } }
  }
}
```

| `op` | Required | Meaning |
|---|---|---|
| `add` | `item_id`, `qty`; `line_id` null | New line. The server gives it the next `seq` and `line_id` |
| `update` | `line_id` | Change that line. `variant_id`, `qty`, `note` null = keep; `options` entries replace those with the same `name`. Changing the item itself is a `remove` plus an `add` |
| `remove` | `line_id` | Delete that line |

Options are a list of name/value pairs, not a free-form object, and every object sets `additionalProperties: false`, as OpenAI's strict structured outputs require. The 80-character note limit is enforced by the server (9.3), since `maxLength` may not be supported in strict mode.

### 9.3 Server-side validation (always, after the model)
0. Drop any `update` or `remove` whose `line_id` is not in the current draft, and any `add` that names a `line_id`. Ops are applied in the order given, in one transaction with the draft's `version` check; if the draft changed meanwhile, the recording's ops are re-applied to the new version once, then the call fails with **409** `changed`.
1. Drop any `item_id` / `variant_id` not in the menu, and add its words to `not_found`. A `variant_id` must belong to the line's item.
2. Move items with `available = 0` to `unavailable`.
3. Fill `variant_id` with the default variant when there is exactly one variant.
4. Check option names and values against `item_options`; remove invalid ones, so they are asked. Valid pairs are stored in the `{name: value}` form the API uses.
5. Treat `note` and `not_found` as untrusted text: remove control characters, cut each to 80 characters, keep at most 5 `not_found` entries.
6. Look up prices in the DB and compute `total_cents` (empty while any variant is missing). A line whose variant changed gets a new `quoted_cents`; other lines keep theirs.
7. Build `question` and its choices (9.4) from the DB, not from the model.
8. Build `confirm_text` from a template, including any notes, not from the model.
9. Mark the draft's `source` as `voice`.
10. If the ops would take the draft past 20 lines, apply none and return **400** `bad_request`.

### 9.4 Clarifying questions
The server writes every question. It is worked out from the draft lines each time a draft is returned, so nothing about it is stored.

- **One question at a time.** Lines are checked in `seq` order (the order they were added). For each line, the variant comes first, then required options in alphabetical order of `name`.
- **Variant question:** the item name and the variant names, e.g. "Μπανόφι: κομμάτι ή ολόκληρο;". Choices show prices.
- **Option question:** the item name and `item_options.question_el`. Choices come from `values_json`.
- Every question names its `line_id`. After each answer, the next missing detail is asked, until the draft is ready.
- The same applies to tapped drafts.

### 9.5 Examples

| Current draft | Transcript | Expected ops from the model | Server's question |
|---|---|---|---|
| empty | "Θέλω ένα banoffee" | add banoffee, variant null, qty 1 | "Μπανόφι: κομμάτι ή ολόκληρο;" |
| empty | "Δύο φρέντο, ο ένας σκέτος, ο άλλος μέτριος" | add freddo ×1 σκέτο; add freddo ×1 μέτριο | none |
| empty | "Ένα φρέντο… όχι, δύο" | add freddo ×2, no sugar | "Φρέντο εσπρέσο: πόση ζάχαρη;" |
| empty | "Μια πίτσα μαργαρίτα" | none; not_found ["πίτσα μαργαρίτα"] | none |
| l1 banoffee slice ×1, l2 freddo σκέτο ×1 | "Όχι, δύο φρέντο, και ακύρωσε το μπανόφι" | update l2 qty 2; remove l1 | none (l2 keeps its sugar) |
| l1 banoffee slice ×1 | "Και ένα φρέντο σκέτο" | add freddo ×1 σκέτο (becomes l2) | none |

---

## 10. Security, limits and privacy

> **Launch blocker: staff page access control is undecided.** As specified, anyone who knows the address can open `/staff` and call every `/staff/api/*` route. They could read orders and transcripts, accept, reject or cancel orders, change the menu and prices, rotate table tokens, switch ordering on or off, and make the shop look online. Do not expose these routes on the public internet until this is settled. One option is Cloudflare Access in front of both `/staff` and `/staff/api/*`; it has not been adopted.

| Risk | Control |
|---|---|
| Someone orders from home | Table token in the QR; orders only while the shop is open; staff accept every order (reject reason `no_customer`); tokens can be rotated per table. **Only partly solved, see below** |
| Reading or changing another table's order | Ownership check on every draft and order call; random IDs |
| Credit abuse (spamming AI calls) | Audio ≤ 512 KB and ≤ 20 s, both checked by the server; per-table limits; **shop-wide cap of 300 voice calls per day** |
| Flooding the shop with orders or drafts | Limits below; at most 3 waiting orders per table, checked inside the confirm write so parallel confirms can't pass it (6.8); 20 lines per draft |
| Leaked API keys | Keys only as Worker secrets; never in the page, the repo or logs |
| Someone opens the staff page | **Not solved: access control undecided** (see above) |
| Missed orders (tablet asleep, tab closed, page reloaded) | Wake lock, offline banner, repeating sound, heartbeat only after "Start shift" so a muted page can't keep the shop open, ordering stops when the heartbeat stops, 3-min customer fallback |
| Duplicate orders | `Idempotency-Key` on confirm; `idem_key` and `draft_id` unique in DB |
| Price tampering | Prices only from DB; client totals ignored |
| Prompt injection ("ignore the menu and…") | The model has no tools, and sees only the instructions, menu, current draft and transcript. IDs, quantities and option values are validated. **`note` and `not_found` are free text** and can contain anything: see below |

**Limits** (counted per table unless stated; over the limit → **429**)

| Calls | Limit |
|---|---|
| `POST /api/voice` | 6 per minute, 60 per hour |
| `POST /api/voice`, whole shop | 300 per day (UTC), `daily_limit` |
| `POST /api/drafts` | 10 per minute |
| Draft answer, `PATCH`, `DELETE`; order cancel | 60 per minute in total |
| `POST /api/orders` | 5 per minute, 20 per hour; 3 orders waiting at once (`too_many_waiting`) |
| `GET /api/menu`, `GET /api/orders/{orderId}` | 120 per minute in total |

- Counters are increased in one atomic statement (`INSERT … ON CONFLICT DO UPDATE … RETURNING count`), so parallel requests can't slip past.
- At the token sizes in section 13, 300 voice calls with every retry used cost about $1 per day. Also set a budget alert in the OpenAI account.
- Someone abusing the limits can block voice for one table. A single token can also use up the shop's daily cap in about 5 hours, stopping voice for everyone that day. The tappable menu keeps working, within its own per-table limits.

**QR photos: what remains unsolved.** The token is printed and does not change by itself, so anyone with a photo of the QR can order from elsewhere while the shop is open, until the token is rotated and the code reprinted. The controls above limit the damage, and staff can reject an order for an empty table, but nothing proves the customer is there. Stronger measures, none adopted: a QR that changes on a small display, staff opening each table before it can order, requiring the shop's Wi-Fi, or paying up front.

**Free text** (`note`, `not_found`, `transcript`)
- Both pages show it as plain text only (`textContent`, never `innerHTML`), with a Content-Security-Policy that blocks inline scripts.
- A note never changes a price or an item. The customer sees every note before confirming and can remove it. The staff page marks it as a customer note.

**Privacy**
- Show before the first recording: *"Your voice is sent to an AI service to write down your order. We don't keep the recording."*
- Do not store audio. The scheduled job (7.4) deletes drafts a day after they close and removes order transcripts after 30 days (adjust after legal review).
- Never write transcripts or notes to logs.
- No customer names or phones are needed for table orders.
- Check your obligations under GDPR with an advisor before launch; this spec is not legal advice.

---

## 11. Configuration

| Name | Type | Example | Notes |
|---|---|---|---|
| `OPENAI_API_KEY` | secret | — | `wrangler secret put` |
| `STAFF_POLL_SECONDS` | var | `3` | Used by the staff page |
| `STAFF_OFFLINE_SEC` | var | `30` | No heartbeat for this long → shop treated as closed |
| `HEARTBEAT_WRITE_SEC` | var | `10` | Heartbeat is written only if the stored one is older than this |
| `CUSTOMER_POLL_SECONDS` | var | `5` | While `sent` or `unanswered`; `30` while `accepted` (6.9) |
| `RECORD_BITS_PER_SEC` | var | `32000` | Sent to the page for `MediaRecorder`, mono |
| `STT_MODEL` | var | `gpt-transcribe` | |
| `LLM_MODEL` | var | (current small model ID) | |
| `MAX_AUDIO_BYTES` | var | `524288` | 512 KB |
| `MAX_AUDIO_SECONDS` | var | `20` | Enforced in the page and measured again on the server |
| `MAX_VOICE_CALLS_PER_DAY` | var | `300` | Shop-wide spending cap |
| `MAX_OPEN_ORDERS_PER_TABLE` | var | `3` | `sent` + `unanswered` |
| `MAX_LINES_PER_DRAFT` | var | `20` | |
| `ACCEPT_TIMEOUT_SEC` | var | `180` | sent → unanswered |
| `UNANSWERED_CLOSE_SEC` | var | `900` | Counted from sending; unanswered → missed |
| `DRAFT_TTL_MIN` | var | `15` | Since the last change |
| `DRAFT_KEEP_HOURS` | var | `24` | Closed drafts are then deleted |
| `TRANSCRIPT_RETENTION_DAYS` | var | `30` | Order transcripts |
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

Retries, repeated recordings and longer orders can raise this a few times over. It stays small next to your time and support. The daily cap (section 10) limits a bad day to about $1 at these token sizes.

---

## 14. Testing and launch checklist

**Before building further: the accuracy test**
- [ ] Record 30 real orders: different voices, café noise, real product names, corrections.
- [ ] Measure **orders 100% correct after confirmation** and **orders correct with no clarifying question**.
- [ ] Target suggestion: ≥ 27/30 correct after confirmation. Otherwise compare another speech-to-text provider on the same recordings.

**Functional**
- [ ] iPhone Safari and Android Chrome: mic permission, recording at the requested 32 kbps mono (check the actual size), upload; a 20 s recording fits well within 512 KB.
- [ ] With the mic denied, an order can be built by tapping and confirmed.
- [ ] A draft with several missing details is asked about one at a time until ready.
- [ ] A draft with 10 or more lines keeps the order they were added, on screen, in questions and on the staff page.
- [ ] A second recording that corrects or removes lines ("όχι, δύο φρέντο, και ακύρωσε το μπανόφι") changes the right lines, keeps their `line_id`s and choices, and doesn't duplicate items.
- [ ] A late accept, a reject and a `missed` order after `unanswered` all reach the customer's screen; a staff cancel after accept does too.
- [ ] Parallel confirms of several drafts from one table never leave more than 3 orders waiting.
- [ ] Day summary splits voice and tapped orders correctly, also for orders older than 30 days.
- [ ] Each error code shows a clear message and the menu.
- [ ] Double-tap on Confirm creates one order.
- [ ] Sold-out switch removes an item from the menu and the prompt.
- [ ] Two staff tap Accept at once → one wins, the other sees "already handled".
- [ ] Customer cancels a draft and a sent order; staff cancel an accepted order; each screen updates as specified.
- [ ] Unanswered, missed and expired timers work.
- [ ] "Taking orders" off, or the staff page closed for 30 s → new orders and voice calls refused.
- [ ] Staff page: sound after "Start shift", repeats until tapped; offline banner when Wi-Fi is cut; screen stays on.
- [ ] Reloading the staff page without tapping "Start shift" closes the shop within 30 s; tapping it reopens.
- [ ] A shift of polling writes the heartbeat at most once per 10 s (check D1 rows written).
- [ ] Staff page on the shop's real tablet for a full shift.

**Security**
- [ ] **Staff access control decided, built and tested:** `/staff` and `/staff/api/*` refuse unauthorised requests.
- [ ] No key visible in page source or network responses.
- [ ] Wrong table token → 401; another table's draft or order → 404; each rate limit and the daily cap trigger.
- [ ] A recording over 20 s but under 512 KB, also with a false header length, is refused before any AI call; measuring length stays within the Worker's CPU limit.
- [ ] A note or transcript containing HTML shows as plain text on both pages.
- [ ] Old drafts are deleted and order transcripts removed on schedule.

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
| **Staff page access control** | **Undecided: blocks launch** | Must be settled; Cloudflare Access is one option |
| Proof the customer is at the table | None beyond the QR token | Remote or prank orders appear |
| Opening hours | Staff switch only, no schedule | Staff forget to switch it off |
| Data retention | No audio, transcripts 30 days; notes kept with the order | After legal advice |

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
| Heartbeat | A regular signal showing the staff page is still online |
| Wake lock | A browser request to keep the screen from sleeping |
| Rate limit | A cap on requests per time window |
