# Local development

Cloudflare Worker (TypeScript) + D1, built from `voice-ordering-api.md`. Local only: nothing is deployed
and no Cloudflare resources exist yet (the D1 `database_id` in `wrangler.jsonc` is a placeholder).

## Run

```sh
npm install
cp .env.example .env                  # local only: settings and API keys; git-ignored
npm run db:migrate:local
npm run db:seed:local                 # tables 1, 2, 7 (dev tokens dev-token-N) + the café menu
npm run dev                           # http://localhost:8787
```

- Customer page: http://localhost:8787/t/7?k=dev-token-7
- Staff page: http://localhost:8787/staff (tap **Start shift**; ordering opens only after that)
- Scheduled job: not triggered automatically in local dev; it is covered by `test/cron.test.ts`.

## Menu

The café menu comes from the POS export in `seed/menu-source.json` (image links removed).

```sh
npm run menu:import      # regenerates seed/menu.sql and seed/menu-import-report.md
npm run db:menu:local    # loads it into the local D1 (rerunnable)
```

- Table orders use the eat-in price, or takeaway when there is no eat-in price. Prices are copied
  unchanged; anything odd is listed in `seed/menu-import-report.md` for the owner to confirm.
- `variation` groups become variants. With `pricingDisplayType: optionPrices` the variant price is the
  variation's price; otherwise it is the base price plus the variation's.
- Other groups become options: `single` = one value, `multiple` = several (stored as a list).
  Priced values are surcharges, added by the server to the line price. `isMandatory` groups are asked;
  the rest are never asked, but can be said by voice or picked under **Επιλογές** on a line.
- Items and variants that leave the menu are unlisted, not deleted, so old drafts and orders still resolve.
- Voice aliases (Greek spellings of Latin names, short forms) are in `src/menu-import.ts` (`ALIASES`).

## Test

```sh
npm run typecheck
npm test
```

Tests run inside the Workers runtime (`@cloudflare/vitest-plugin`) against a local D1 with the migration applied.

## Safety defaults

- **AI:** `AI_PROVIDER` is `fake` (no network, no cost). Set it in `.env` to `gemini` (needs `GEMINI_API_KEY`;
  Gemini does both transcription and order parsing, model `GEMINI_MODEL` in `wrangler.jsonc`) or `openai`
  (needs `OPENAI_API_KEY`). Restart `npm run dev` after changing `.env`. Both providers are untested against
  the live APIs. Set a spending limit on the account before adding a key.
- **Secrets:** keys go only in `.env` locally (git-ignored) and as Worker secrets when deployed
  (`wrangler secret put GEMINI_API_KEY`), never in `wrangler.jsonc`.
- **Staff access (launch blocker):** staff routes answer 403 unless `STAFF_ACCESS_MODE=dev-open` **and** the
  host is localhost. Real access control is still undecided.

## Layout

| Path | What |
|---|---|
| `src/app.ts` | Router, customer API |
| `src/draft.ts` | Draft model, edits, questions, rendering, guarded saves |
| `src/voice.ts` | `POST /api/voice` and validation of model output |
| `src/orders.ts` | Confirm (idempotent, atomic waiting-orders cap), status, cancel |
| `src/staff.ts` | Staff API |
| `src/cron.ts` | Scheduled job |
| `src/audio.ts` | Audio length from Opus/AAC frames |
| `src/ratelimit.ts` | Atomic D1 counters |
| `src/ai/` | `transcribe()` / `parseOrder()` interfaces, fake, OpenAI and Gemini versions |
| `src/pages.ts` | Minimal customer and staff pages |
| `migrations/` | D1 schema |
