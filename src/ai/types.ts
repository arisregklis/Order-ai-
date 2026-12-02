/**
 * The two external AI steps sit behind these functions (spec section 12), so a provider
 * swap touches one file. Whatever parseOrder returns is untrusted and is validated by
 * the server (src/voice.ts) before anything is stored.
 */
export interface MenuForModel {
  id: string;
  names: string[];
  variants: { id: string; name: string }[];
  /** label: the group's name as people say it; multi: several values may be chosen. */
  options: { name: string; label: string; values: string[]; required: boolean; multi: boolean }[];
}

/** Current draft as the model sees it, with line IDs, so edits can name the line (review finding 9). */
export interface DraftLineForModel {
  line_id: string;
  item_id: string;
  variant_id: string | null;
  qty: number;
  /** A string for single choice, a list of strings for multi-select options. */
  options: Record<string, string | string[]>;
  note: string | null;
}

/**
 * Model output contract (replaces the 9.2 schema). The model returns edit operations keyed by
 * line_id instead of a whole new list, so lines it does not mention stay as they are.
 *   add        item_id, variant_id|null, qty, options[{name,value}], note|null
 *   set_qty    line_id, qty
 *   remove     line_id
 *   set_variant line_id, variant_id
 *   set_option line_id, options[{name,value}]  (one pair per chosen value; for a multi-select
 *              option all pairs with that name together replace its values)
 *   set_note   line_id, note|null
 */
export interface ParseOutput {
  ops: unknown[];
  not_found: unknown[];
}

export interface AiServices {
  transcribe(audio: Uint8Array, mimeType: string, keywords: string[]): Promise<string>;
  parseOrder(text: string, menu: MenuForModel[], draft: DraftLineForModel[]): Promise<ParseOutput>;
}

export class AiError extends Error {}
