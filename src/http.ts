export type ErrorCode =
  | 'bad_request'
  | 'bad_table'
  | 'not_found'
  | 'changed'
  | 'draft_closed'
  | 'not_ready'
  | 'already_handled'
  | 'too_large'
  | 'not_understood'
  | 'rate_limited'
  | 'daily_limit'
  | 'ai_failed'
  | 'shop_closed'
  | 'staff_access_not_configured';

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  bad_table: 401,
  not_found: 404,
  changed: 409,
  draft_closed: 409,
  not_ready: 409,
  already_handled: 409,
  too_large: 413,
  not_understood: 422,
  rate_limited: 429,
  daily_limit: 429,
  ai_failed: 502,
  shop_closed: 503,
  staff_access_not_configured: 403,
};

const MESSAGES: Record<ErrorCode, string> = {
  bad_request: 'Κάτι δεν πήγε καλά με το αίτημα. Δοκιμάστε ξανά ή επιλέξτε από το μενού.',
  bad_table: 'Ο κωδικός του τραπεζιού δεν ισχύει. Ζητήστε βοήθεια από το προσωπικό.',
  not_found: 'Δεν βρέθηκε.',
  changed: 'Κάτι άλλαξε στο μενού. Ελέγξτε την παραγγελία σας.',
  draft_closed: 'Αυτή η παραγγελία δεν μπορεί πια να αλλάξει. Ξεκινήστε νέα.',
  not_ready: 'Λείπουν στοιχεία από την παραγγελία.',
  already_handled: 'Η παραγγελία έχει ήδη διεκπεραιωθεί.',
  too_large: 'Η ηχογράφηση είναι πολύ μεγάλη. Μιλήστε έως 20 δευτερόλεπτα.',
  not_understood: 'Δεν το καταλάβαμε. Δοκιμάστε ξανά ή επιλέξτε από το μενού.',
  rate_limited: 'Πολλές προσπάθειες. Δοκιμάστε σε λίγο ή επιλέξτε από το μενού.',
  daily_limit: 'Η φωνητική παραγγελία δεν είναι διαθέσιμη σήμερα. Επιλέξτε από το μενού.',
  ai_failed: 'Η φωνητική παραγγελία δεν λειτουργεί αυτή τη στιγμή. Επιλέξτε από το μενού.',
  shop_closed: 'Το κατάστημα δεν δέχεται παραγγελίες αυτή τη στιγμή. Ζητήστε από το προσωπικό.',
  staff_access_not_configured: 'Staff access control is not configured.',
};

export class ApiError extends Error {
  constructor(
    public code: ErrorCode,
    public extra: Record<string, unknown> = {},
    message?: string,
  ) {
    super(message ?? MESSAGES[code]);
  }
}

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS },
  });
}

export function errorResponse(e: ApiError): Response {
  return json({ error: { code: e.code, message: e.message, ...e.extra } }, STATUS[e.code]);
}

export function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // Free text is rendered with textContent only; no inline scripts allowed (spec section 10).
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      ...SECURITY_HEADERS,
    },
  });
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > 64 * 1024) throw new ApiError('bad_request');
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new ApiError('bad_request');
}
