-- Schema from voice-ordering-api.md v0.3, section 5, plus fixes from the cloud review:
--   * draft_lines.position / order_lines.position: numeric order lines were added (l10 no longer sorts before l2)
--   * drafts.used_voice + orders.source: voice vs tapped survives transcript deletion
--   * drafts.next_line: line IDs are never reused within a draft
--   * drafts.write_id: guards read-modify-write of a draft against a concurrent change
--   * order_lines.item_name / variant_name: name copied at order time, like unit_cents
--   * indexes for polling, timers and per-table caps

CREATE TABLE items (
  id            TEXT PRIMARY KEY,
  name_el       TEXT NOT NULL,
  name_en       TEXT,
  category      TEXT,
  aliases       TEXT,                      -- JSON array of strings
  sort_order    INTEGER NOT NULL DEFAULT 0,
  available     INTEGER NOT NULL DEFAULT 1 -- sold-out switch; also 0 for items removed from the menu
);

CREATE TABLE item_variants (
  id            TEXT PRIMARY KEY,
  item_id       TEXT NOT NULL REFERENCES items(id),
  name_el       TEXT NOT NULL,
  price_cents   INTEGER NOT NULL CHECK (price_cents >= 0),
  is_default    INTEGER NOT NULL DEFAULT 0,
  sort_order    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX item_variants_item ON item_variants(item_id);

CREATE TABLE item_options (
  item_id       TEXT NOT NULL REFERENCES items(id),
  name          TEXT NOT NULL,
  question_el   TEXT NOT NULL,
  values_json   TEXT NOT NULL,
  required      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, name)
);

CREATE TABLE shop_tables (
  id            INTEGER PRIMARY KEY,
  token         TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE drafts (
  id            TEXT PRIMARY KEY,
  table_id      INTEGER NOT NULL REFERENCES shop_tables(id),
  status        TEXT NOT NULL DEFAULT 'open', -- open | confirmed | cancelled | expired
  transcript    TEXT,
  used_voice    INTEGER NOT NULL DEFAULT 0,
  version       INTEGER NOT NULL DEFAULT 0,
  write_id      TEXT,
  next_line     INTEGER NOT NULL DEFAULT 1,
  not_found_json TEXT,
  unavailable_json TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX drafts_status_updated ON drafts(status, updated_at);

CREATE TABLE draft_lines (
  draft_id      TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  line_id       TEXT NOT NULL,
  position      INTEGER NOT NULL,
  item_id       TEXT NOT NULL REFERENCES items(id),
  variant_id    TEXT REFERENCES item_variants(id),
  qty           INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 20),
  options_json  TEXT,
  note          TEXT CHECK (length(note) <= 80),
  quoted_cents  INTEGER,
  PRIMARY KEY (draft_id, line_id)
);

CREATE TABLE orders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id     TEXT NOT NULL UNIQUE,
  draft_id      TEXT NOT NULL UNIQUE,
  table_id      INTEGER NOT NULL REFERENCES shop_tables(id),
  status        TEXT NOT NULL,             -- sent | unanswered | accepted | rejected | cancelled | missed | done
  source        TEXT NOT NULL,             -- voice | tap
  total_cents   INTEGER NOT NULL,
  transcript    TEXT,
  idem_key      TEXT NOT NULL UNIQUE,
  reject_reason TEXT,
  reject_note   TEXT CHECK (length(reject_note) <= 200),
  cancelled_by  TEXT,
  sent_at       TEXT NOT NULL,
  decided_at    TEXT,
  updated_at    TEXT NOT NULL
);
CREATE INDEX orders_updated ON orders(updated_at);
CREATE INDEX orders_table_status ON orders(table_id, status);
CREATE INDEX orders_status_sent ON orders(status, sent_at);

CREATE TABLE order_lines (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id      INTEGER NOT NULL REFERENCES orders(id),
  position      INTEGER NOT NULL,
  variant_id    TEXT NOT NULL REFERENCES item_variants(id),
  item_name     TEXT NOT NULL,
  variant_name  TEXT NOT NULL,
  qty           INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 20),
  options_json  TEXT,
  note          TEXT CHECK (length(note) <= 80),
  unit_cents    INTEGER NOT NULL
);
CREATE INDEX order_lines_order ON order_lines(order_id);

CREATE TABLE shop_state (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  accepting     INTEGER NOT NULL DEFAULT 0,
  last_seen_at  TEXT
);
INSERT INTO shop_state (id) VALUES (1);

CREATE TABLE rate_limits (
  key           TEXT PRIMARY KEY,
  count         INTEGER NOT NULL,
  expires_at    TEXT NOT NULL
);
CREATE INDEX rate_limits_expires ON rate_limits(expires_at);
