-- Real café menu support (seed/menu-source.json, imported by scripts/import-menu.ts):
--   * items.description: short text from the menu ("Φρεσκοστυμμένος")
--   * items.listed / item_variants.listed: 0 = no longer on the menu. Unlisted rows are kept so
--     drafts and past orders that refer to them stay valid, but they are never offered again.
--   * item_options.label_el: group name shown to people ("Γλυκαντικό"); `name` stays the key
--   * item_options.multi: 1 = several values may be chosen (stored as a JSON array)
--   * item_options.prices_json: surcharge in cents per value, e.g. {"Μέλι":30}
--   * item_options.sort_order: menu order of the groups
--   * order_lines.options_cents: surcharges included in unit_cents, copied at order time

ALTER TABLE items ADD COLUMN description TEXT;
ALTER TABLE items ADD COLUMN listed INTEGER NOT NULL DEFAULT 1;
ALTER TABLE item_variants ADD COLUMN listed INTEGER NOT NULL DEFAULT 1;
ALTER TABLE item_options ADD COLUMN label_el TEXT;
ALTER TABLE item_options ADD COLUMN multi INTEGER NOT NULL DEFAULT 0;
ALTER TABLE item_options ADD COLUMN prices_json TEXT;
ALTER TABLE item_options ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_lines ADD COLUMN options_cents INTEGER NOT NULL DEFAULT 0;

CREATE INDEX items_listed_sort ON items(listed, sort_order);
