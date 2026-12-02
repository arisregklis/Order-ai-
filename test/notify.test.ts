import { describe, expect, it } from 'vitest';
import { NOTIFY_CLIENT_JS, orderNotice } from '../src/notify';

describe('orderNotice', () => {
  it('says nothing for the status the customer already sees, or right after confirming', () => {
    expect(orderNotice('sent', 'sent', 'x', false)).toBeNull();
    expect(orderNotice(null, 'sent', 'x', false)).toBeNull();
    expect(orderNotice('accepted', 'accepted', 'x', false)).toBeNull();
  });

  it('announces acceptance with a good chime and vibration', () => {
    const n = orderNotice('sent', 'accepted', 'Έγινε δεκτή, έρχεται στο τραπέζι σας', false)!;
    expect(n).toMatchObject({ tone: 'good', title: '✓ Έγινε δεκτή', sound: 'good' });
    expect(n.text).toBe('Έγινε δεκτή, έρχεται στο τραπέζι σας');
    expect(n.vibrate?.length).toBeGreaterThan(0);
  });

  it('includes the reject reason and a next step', () => {
    const n = orderNotice('sent', 'rejected', 'Δεν έγινε δεκτή: κάτι εξαντλήθηκε', false)!;
    expect(n.tone).toBe('bad');
    expect(n.text).toContain('κάτι εξαντλήθηκε');
    expect(n.text).toContain('πάγκο');
  });

  it('is quiet when the customer cancelled, loud when the shop did', () => {
    expect(orderNotice('sent', 'cancelled', '', true)).toMatchObject({ tone: 'info', sound: null, vibrate: null });
    expect(orderNotice('accepted', 'cancelled', '', false)).toMatchObject({ tone: 'bad', sound: 'bad', title: 'Ακυρώθηκε από το κατάστημα' });
  });

  it('tells the customer to go to the counter when unanswered or missed', () => {
    expect(orderNotice('sent', 'unanswered', '', false)?.text).toContain('πάγκο');
    expect(orderNotice('unanswered', 'missed', '', false)).toMatchObject({ tone: 'bad' });
  });

  it('catches up on several changes at once (page was hidden): reports the latest status', () => {
    // sent → accepted → done while the phone was down: one notice for "done".
    expect(orderNotice('sent', 'done', '', false)).toMatchObject({ status: 'done', tone: 'good' });
  });

  it('late acceptance after "unanswered" is announced as good news', () => {
    expect(orderNotice('unanswered', 'accepted', 'Έγινε δεκτή', false)).toMatchObject({ tone: 'good' });
  });

  it('the browser glue is valid JavaScript and embeds orderNotice', () => {
    expect(NOTIFY_CLIENT_JS).toContain('const orderNotice = ');
    // Parse only (no DOM here); new Function throws on a syntax error.
    expect(() => new Function('document', 'window', 'navigator', 'location', NOTIFY_CLIENT_JS)).not.toThrow();
  });
});
