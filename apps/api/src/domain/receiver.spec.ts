import { cleanNote, clockText, deliveryWindow, minutesUntil, nextVisitIndex, rebookProblem, receiverNoteProblem, visitsBefore, windowMoved, windowNoticeDue, windowText } from './receiver';

describe('the receiver\'s day', () => {
  it('tells a changed window again when either end moved 15 minutes or more (L41)', () => {
    const w = { from: new Date('2026-12-08T08:30:00Z'), to: new Date('2026-12-08T09:30:00Z') };
    const shift = (min: number, end: 'from' | 'to' | 'both') => ({
      from: end === 'to' ? w.from : new Date(w.from.getTime() + min * 60_000),
      to: end === 'from' ? w.to : new Date(w.to.getTime() + min * 60_000),
    });
    expect(windowMoved(w, w, 15)).toBe(false);
    expect(windowMoved(w, shift(10, 'both'), 15)).toBe(false);
    expect(windowMoved(w, shift(15, 'both'), 15)).toBe(true);
    expect(windowMoved(w, shift(-15, 'from'), 15)).toBe(true);
    expect(windowMoved(w, shift(15, 'to'), 15)).toBe(true);
    expect(windowMoved(w, shift(14, 'to'), 15)).toBe(false);
  });
  it('tells the slot as the window, or a window around the planned arrival rounded out to five minutes', () => {
    const slot = { from: new Date('2026-12-08T08:30:00Z'), to: new Date('2026-12-08T10:30:00Z') };
    expect(deliveryWindow(slot, new Date('2026-12-08T09:00:00Z'), 60)).toEqual(slot);
    expect(deliveryWindow(null, new Date('2026-12-08T09:07:00Z'), 60)).toEqual({ from: new Date('2026-12-08T08:35:00Z'), to: new Date('2026-12-08T09:40:00Z') });
    expect(deliveryWindow(null, null, 60)).toBeNull();
    // A slot the route will miss is not promised (L41): arriving at its end keeps it, after it the planned window is told.
    expect(deliveryWindow(slot, slot.to, 60)).toEqual(slot);
    expect(deliveryWindow(slot, null, 60)).toEqual(slot);
    expect(deliveryWindow(slot, new Date('2026-12-08T11:07:00Z'), 60)).toEqual({ from: new Date('2026-12-08T10:35:00Z'), to: new Date('2026-12-08T11:40:00Z') });
    // 08:30 UTC is 2:00 pm in India.
    expect(windowText(slot)).toBe('2:00 pm to 4:00 pm');
    expect(clockText(new Date('2026-12-08T18:30:00Z'))).toBe('12:00 am');
    expect(clockText(new Date('2026-12-08T06:35:00Z'))).toBe('12:05 pm');
  });

  it('sends the window message on the route\'s day only, from the hour set (India time)', () => {
    // 01:30 UTC is 7:00 am in India.
    expect(windowNoticeDue('2026-12-08', new Date('2026-12-08T01:30:00Z'), 420)).toBe(true);
    expect(windowNoticeDue('2026-12-08', new Date('2026-12-08T01:29:00Z'), 420)).toBe(false);
    expect(windowNoticeDue('2026-12-09', new Date('2026-12-08T01:30:00Z'), 420)).toBe(false);
    // 19:00 UTC on the 7th is already the 8th in India.
    expect(windowNoticeDue('2026-12-08', new Date('2026-12-07T19:00:00Z'), 0)).toBe(true);
  });

  it('finds the next drop and counts the drops before a stop, leaving out those made or failed', () => {
    const stops = [
      { kind: 'PICKUP' as const, status: 'DONE' as const },
      { kind: 'DROP' as const, status: 'DONE' as const },
      { kind: 'DROP' as const, status: 'FAILED' as const },
      { kind: 'PICKUP' as const, status: 'PENDING' as const },
      { kind: 'DROP' as const, status: 'PENDING' as const },
      { kind: 'DROP' as const, status: 'PENDING' as const },
    ];
    expect(nextVisitIndex(stops)).toBe(4);
    expect(visitsBefore(stops, 5)).toBe(1);
    expect(visitsBefore(stops, 4)).toBe(0);
    expect(nextVisitIndex(stops.slice(0, 3))).toBe(-1);
    // A reverse pickup is a visit at its pickup (the customer hands the goods over), not at its drop at the hub (L43).
    const back = [
      { kind: 'PICKUP' as const, status: 'DONE' as const },
      { kind: 'DROP' as const, status: 'DONE' as const },
      { kind: 'PICKUP' as const, toHub: true, status: 'PENDING' as const },
      { kind: 'DROP' as const, status: 'PENDING' as const },
      { kind: 'DROP' as const, toHub: true, status: 'PENDING' as const },
    ];
    expect(nextVisitIndex(back)).toBe(2);
    expect(visitsBefore(back, 3)).toBe(1);
    expect(visitsBefore(back, 5)).toBe(2);
    expect(minutesUntil(new Date('2026-12-08T09:10:30Z'), new Date('2026-12-08T09:00:00Z'))).toBe(11);
    expect(minutesUntil(new Date('2026-12-08T08:59:00Z'), new Date('2026-12-08T09:00:00Z'))).toBe(1);
  });

  it('keeps a receiver\'s note as plain, short text', () => {
    expect(receiverNoteProblem('  Leave it with the guard  ')).toBeNull();
    expect(cleanNote('  Leave it\n with   the guard ')).toBe('Leave it with the guard');
    expect(receiverNoteProblem('x')).toMatch(/few words/);
    expect(receiverNoteProblem('x'.repeat(301))).toMatch(/300/);
    expect(receiverNoteProblem('Gate \u0007 code')).toMatch(/characters/);
    expect(receiverNoteProblem('ಗೇಟ್ ಬಳಿ ಇಡಿ')).toBeNull();
  });

  it('books a missed delivery again only when held, from a hub, with attempts left', () => {
    const order = { hubId: 'h', toHub: false, attempts: 1 };
    expect(rebookProblem({ status: 'HELD' }, order, 3)).toBeNull();
    expect(rebookProblem({ status: 'HELD' }, { ...order, attempts: 2 }, 3)).toBeNull();
    expect(rebookProblem({ status: 'AT_DROP' }, order, 3)?.code).toBe('NOT_HELD');
    expect(rebookProblem({ status: 'HELD' }, { ...order, hubId: null }, 3)?.code).toBe('REBOOK_NEEDS_HUB');
    expect(rebookProblem({ status: 'HELD' }, { ...order, toHub: true }, 3)?.code).toBe('REBOOK_NEEDS_HUB');
    // A transfer between hubs is delivered to a hub, which chooses no slot (PRD HUB-5).
    expect(rebookProblem({ status: 'HELD' }, { ...order, transferToHubId: 'h2' }, 3)?.code).toBe('REBOOK_NEEDS_HUB');
    expect(rebookProblem({ status: 'HELD' }, { ...order, attempts: 3 }, 3)).toEqual({ code: 'ATTEMPTS_USED', message: expect.stringMatching(/3 delivery attempts/) });
  });
});
