import { describe, expect, it } from 'vitest';
import { MAX_ACTIVE_KEYS, type ApiKey, activeKeys, dispatchActions, distanceText, isRunning, issueKeyBlock, outcomeText, secondsLeft } from './dispatch';

const key = (id: string, revoked = false): ApiKey => ({ id, label: id, prefix: id, createdAt: '2026-12-01T00:00:00Z', lastUsedAt: null, revokedAt: revoked ? '2026-12-02T00:00:00Z' : null });

describe('dispatch board', () => {
  it('treats searching and offered as running', () => {
    expect(isRunning('SEARCHING')).toBe(true);
    expect(isRunning('OFFERED')).toBe(true);
    expect(isRunning('FAILED')).toBe(false);
  });

  it('offers stop on a running search and restart on an ended one while the order is open', () => {
    expect(dispatchActions({ status: 'OFFERED', order: { status: 'OPEN' } })).toEqual({ stop: true, restart: false });
    expect(dispatchActions({ status: 'FAILED', order: { status: 'OPEN' } })).toEqual({ stop: false, restart: true });
    expect(dispatchActions({ status: 'STOPPED', order: { status: 'CANCELLED' } })).toEqual({ stop: false, restart: false });
    expect(dispatchActions({ status: 'ASSIGNED', order: { status: 'ASSIGNED' } })).toEqual({ stop: false, restart: false });
  });

  it('explains outcomes, keeping unknown codes as they are', () => {
    expect(outcomeText('NO_EARNING_RULE')).toMatch(/earning rule/);
    expect(outcomeText('SOMETHING_NEW')).toBe('SOMETHING_NEW');
    expect(outcomeText(null)).toBe('—');
  });

  it('formats distances and time left', () => {
    expect(distanceText(850)).toBe('850 m');
    expect(distanceText(1250)).toBe('1.3 km');
    expect(secondsLeft('2026-12-04T10:00:30Z', new Date('2026-12-04T10:00:00Z').getTime())).toBe(30);
    expect(secondsLeft('2026-12-04T09:59:00Z', new Date('2026-12-04T10:00:00Z').getTime())).toBe(0);
  });
});

describe('API client keys', () => {
  it('counts only keys not revoked', () => {
    expect(activeKeys({ keys: [key('a'), key('b', true)] }).map((k) => k.id)).toEqual(['a']);
  });

  it('blocks a new key at the active-key cap, and not before', () => {
    const atCap = Array.from({ length: MAX_ACTIVE_KEYS }, (_, i) => key(String(i)));
    expect(issueKeyBlock({ keys: atCap })).toMatch(/Revoke one first/);
    expect(issueKeyBlock({ keys: [...atCap.slice(1), key('old', true)] })).toBeNull();
  });
});
