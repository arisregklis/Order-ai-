# Order-ai

Voice ordering for cafés. A customer scans a QR code at a table, says their order in Greek, confirms it on screen, and staff accept it on the shop's own web page.

> **Status:** design stage, nothing built yet. This repository currently holds the specification (v0.2 draft, 1 Dec 2026).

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
2. They tap **Order with AI** and speak (up to 20 seconds).
3. The server transcribes the audio, turns the text into menu items and prices them from the database.
4. If something is missing, such as size or sugar, the page asks one short question.
5. The customer checks the order and confirms it.
6. Staff see it on their tablet and tap **Accept** or **Reject**. If nobody answers within 3 minutes, the customer is asked to order at the counter.

Payment happens at the counter, and the shop's POS issues the fiscal receipt.

## Design principles

- **The AI never sets prices.** The model returns item IDs and quantities; the server looks up prices.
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
| `POST /api/drafts/{draftId}/answer` | Answer a clarifying question |
| `PATCH /api/drafts/{draftId}` | Edit the draft by tapping |
| `POST /api/orders` | Confirm and send the order |
| `GET /api/orders/{orderId}` | Check order status |

API calls carry the table token in the `X-Table-Token` header.

### Staff

| Method & path | Purpose |
|---|---|
| `POST /staff/api/login`, `/logout` | Start or end a shift session |
| `GET /staff/api/orders?since={iso}` | Orders changed since the last poll |
| `POST /staff/api/orders/{id}/accept`, `/reject`, `/done` | Handle an order |
| `PATCH /staff/api/items/{id}` | Mark an item sold out or available |
| `PUT /staff/api/menu` | Replace the menu (manager) |
| `POST /staff/api/tables/{id}/rotate` | Issue a new table QR token (manager) |
| `GET /staff/api/summary?date=…` | Day summary (manager) |

Request and response formats are in the [public API](voice-ordering-api.md#6-public-api-customer-page) and [staff API](voice-ordering-api.md#7-staff-web-page-and-api) sections.

## Configuration

Secrets are set with `wrangler secret put` and must never be committed.

| Name | Type | Planned value |
|---|---|---|
| `OPENAI_API_KEY` | secret | Your OpenAI key |
| `SESSION_SECRET` | secret | Random string, 32+ characters |
| `DB` | D1 binding | `voice_orders` |

Timeouts, limits and model names are listed under [Configuration](voice-ordering-api.md#11-configuration).

## Security and privacy

- A per-table token in each QR code, which can be rotated.
- Recordings capped at 2 MB and 20 seconds; 6 voice calls per table per minute and 60 per hour.
- Staff sign in with a hashed 6-digit PIN, locked for 15 minutes after 5 wrong tries.
- Customers are told before recording that their voice is sent to an AI service.
- Transcripts are kept for at most 30 days, subject to legal review.

Details are in [Security, limits and privacy](voice-ordering-api.md#10-security-limits-and-privacy).

## Estimated cost

About **$1.75 per month** in AI usage for 1,000 orders with 20 seconds of speech each, based on list prices found in late November 2026. Retries and longer orders can raise this a few times over. Cloudflare's free plan is the planned starting point. Verify current prices and limits before launch.

## Next steps

1. **Test accuracy first:** record 30 real orders with different voices, café noise and corrections. The suggested target is at least 27 of 30 correct after confirmation.
2. Build and run the [functional and security checks](voice-ordering-api.md#14-testing-and-launch-checklist).
3. Pilot in one shop for two weeks.

Choices still to be made are listed under [Open decisions](voice-ordering-api.md#15-open-decisions).
