import { describe, expect, it } from 'vitest';
import { errorReport, sheetFileError, sheetTextError, uploadSummary } from './upload';
import { canRedeliver, endpointBody, endpointUrlError, eventsText, lastAnswer, oldSecretSigns } from './webhooks';

describe('webhook endpoints', () => {
  it('takes https, and http to this machine only', () => {
    expect(endpointUrlError('https://shop.example.in/hooks')).toBeUndefined();
    expect(endpointUrlError('http://127.0.0.1:4000/hooks')).toBeUndefined();
    expect(endpointUrlError('http://shop.example.in/hooks')).toMatch(/https/);
    expect(endpointUrlError('https://me:pw@shop.example.in/')).toMatch(/user name/);
    expect(endpointUrlError('')).toBeTruthy();
    expect(endpointUrlError('shop')).toMatch(/not a web address/);
  });

  it('sends every event when all or none are ticked, and the ticked ones in a fixed order otherwise', () => {
    expect(endpointBody(' https://a.in/h ', [])).toEqual({ url: 'https://a.in/h', events: [] });
    expect(endpointBody('https://a.in/h', ['order.delivered', 'order.created'])).toEqual({ url: 'https://a.in/h', events: ['order.created', 'order.delivered'] });
    expect(endpointBody('https://a.in/h', ['order.created', 'order.cancelled', 'order.slot_changed', 'order.eta_changed', 'trip.assigned', 'trip.status_changed', 'order.delivered', 'order.returned']).events).toEqual([]);
    expect(eventsText([])).toBe('Every event');
    expect(eventsText(['order.created'])).toBe('Order created');
  });

  it('says what a delivery last got, and which can be sent again', () => {
    expect(lastAnswer({ status: 'PENDING', attempts: 0, lastStatus: null, lastError: null })).toBe('Not tried yet');
    expect(lastAnswer({ status: 'SUCCEEDED', attempts: 1, lastStatus: 204, lastError: null })).toBe('Answered 204');
    expect(lastAnswer({ status: 'PENDING', attempts: 2, lastStatus: null, lastError: 'connect ECONNREFUSED' })).toBe('connect ECONNREFUSED');
    expect(canRedeliver({ status: 'FAILED' })).toBe(true);
    expect(canRedeliver({ status: 'PENDING' })).toBe(false);
  });
});

describe('sheet upload', () => {
  const rows = [
    { line: 2, reference: 'SO-1', status: 'CREATED' as const, orderNo: 'ORD/1' },
    { line: 3, reference: 'SO-2', status: 'ERROR' as const, errors: ['weightKg: a whole number', 'dropName: needed on every row'] },
    { line: 4, reference: null, status: 'ERROR' as const, errors: ['reference: 1 to 100 letters'] },
  ];

  it('sums up a check and an upload', () => {
    expect(uploadSummary({ dryRun: true, rows: [], created: 0, ready: 1, existing: 0, errors: 2 })).toBe('1 row ready, 2 rows to fix');
    expect(uploadSummary({ dryRun: false, rows: [], created: 3, ready: 0, existing: 1, errors: 0 })).toBe('3 orders created, 1 already uploaded');
  });

  it('takes a CSV file only, not too big, and lists the rows to fix', () => {
    expect(sheetFileError(null)).toBeTruthy();
    expect(sheetFileError({ name: 'orders.xlsx', size: 10 })).toMatch(/CSV/);
    expect(sheetFileError({ name: 'orders.CSV', size: 300_000 })).toMatch(/too big/);
    expect(sheetFileError({ name: 'orders.csv', size: 1000 })).toBeUndefined();
    // Under the file limit, but every quote and line break grows when sent: refused before sending, not by the server.
    expect(sheetTextError('a,b\r\n'.repeat(1000))).toBeUndefined();
    expect(sheetTextError('"\r\n'.repeat(70_000))).toMatch(/too big/);
    expect(errorReport(rows)).toBe('Line 3 (SO-2): weightKg: a whole number; dropName: needed on every row\nLine 4: reference: 1 to 100 letters');
  });
});

describe('the old secret after a rotation', () => {
  const now = new Date('2026-12-06T10:00:00Z');
  it('signs until its time, then not; none after a rotation that stopped it', () => {
    expect(oldSecretSigns({ previousSecretUntil: '2026-12-07T10:00:00.000Z' }, now)).toBe(true);
    expect(oldSecretSigns({ previousSecretUntil: '2026-12-06T10:00:00.000Z' }, now)).toBe(false);
    expect(oldSecretSigns({ previousSecretUntil: null }, now)).toBe(false);
  });
});
