import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createFakeAi } from '../src/ai/fake';
import { handleRequest } from '../src/app';
import { planNotifications, type NotifyOrder } from '../src/staff-notify';

const BASE = 'Παραγγελίες καταστήματος';
const order = (id: string, number: number, table: number, status = 'sent', total_cents = 450): NotifyOrder => ({ id, number, table, status, total_cents });

describe('planNotifications', () => {
  it('announces one new waiting order with table and total', () => {
    const p = planNotifications([order('o_a', 1042, 7)], [], BASE);
    expect(p.waiting).toBe(1);
    expect(p.title).toBe('(1) Νέα παραγγελία');
    expect(p.notification).toMatchObject({ title: 'Νέα παραγγελία · Τραπέζι 7 · 4,50 €', tag: 'new-orders', orderId: 'o_a' });
    expect(p.notified).toEqual(['o_a']);
  });

  it('does not announce an order twice', () => {
    const p = planNotifications([order('o_a', 1042, 7)], ['o_a'], BASE);
    expect(p.notification).toBeNull();
    expect(p.title).toBe('(1) Νέα παραγγελία');
  });

  it('groups a burst into one notification, oldest first, capped at four lines', () => {
    const orders = [6, 2, 3, 4, 5].map((t, i) => order('o_' + i, 1050 - i, t, i % 2 ? 'unanswered' : 'sent', 300));
    const p = planNotifications(orders, [], BASE);
    expect(p.notification!.title).toBe('5 νέες παραγγελίες');
    expect(p.notification!.body.split('\n')).toEqual(['Τραπέζι 5 · 3,00 €', 'Τραπέζι 4 · 3,00 €', 'Τραπέζι 3 · 3,00 €', 'Τραπέζι 2 · 3,00 €', 'και 1 ακόμη']);
    expect(p.notification!.orderId).toBe('o_4');
    expect(p.title).toBe('(5) Νέες παραγγελίες');
  });

  it('clears the title and forgets handled orders', () => {
    const p = planNotifications([order('o_a', 1, 7, 'accepted'), order('o_b', 2, 2, 'rejected')], ['o_a', 'o_b'], BASE);
    expect(p).toMatchObject({ waiting: 0, title: BASE, notification: null, notified: [] });
  });

  it('falls back to summing lines when total_cents is missing', () => {
    const p = planNotifications([{ id: 'o_x', number: 1, table: 3, status: 'sent', lines: [{ qty: 2, unit_cents: 220 }, { qty: 1, unit_cents: 30 }] }], [], BASE);
    expect(p.notification!.title).toBe('Νέα παραγγελία · Τραπέζι 3 · 4,70 €');
  });
});

describe('staff notification files', () => {
  const get = (path: string, mode = 'dev-open') =>
    handleRequest(new Request('http://localhost' + path), { ...env, STAFF_ACCESS_MODE: mode, AI_PROVIDER: 'fake' }, { ai: createFakeAi() });

  it('serves the service worker as JavaScript, uncached, behind staff access', async () => {
    const r = await get('/staff-sw.js');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/javascript');
    expect(r.headers.get('cache-control')).toBe('no-cache');
    expect(await r.text()).toContain('notificationclick');
    expect((await get('/staff-sw.js', 'closed')).status).toBe(403);
  });

  it('serves the notification helper before the staff page script', async () => {
    const text = await (await get('/static/staff.js')).text();
    expect(text.indexOf('window.staffNotify =')).toBeGreaterThan(-1);
    expect(text.indexOf('window.staffNotify =')).toBeLessThan(text.indexOf("$('start').onclick"));
    expect(text).toContain('staffNotify.update(');
  });
});
