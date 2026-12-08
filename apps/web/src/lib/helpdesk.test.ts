import { describe, expect, it } from 'vitest';
import { decideBody, replyBody, settleBody, staffTicketBody, ticketActions } from './helpdesk';

const ticket = (over: object = {}) => ({ status: 'OPEN' as const, assignedToId: null as string | null, claim: null as { status: 'SUBMITTED' | 'APPROVED' | 'PART_APPROVED' | 'REJECTED' | 'SETTLED'; decidedById?: string | null } | null, ...over });

describe('ticketActions', () => {
  it('offers acknowledging only an open ticket, and nothing but viewing on a closed one', () => {
    expect(ticketActions(ticket(), 'OPS', 'u1')).toMatchObject({ acknowledge: true, reply: true, take: true, resolve: true, decide: false, settle: false });
    expect(ticketActions(ticket({ status: 'ACKNOWLEDGED' }), 'OPS', 'u1').acknowledge).toBe(false);
    expect(ticketActions(ticket({ status: 'RESOLVED' }), 'OPS', 'u1')).toMatchObject({ reply: true, resolve: false, resolveBlocked: null });
    expect(ticketActions(ticket({ status: 'CLOSED' }), 'ADMIN', 'u1')).toMatchObject({ acknowledge: false, reply: false, take: false, resolve: false });
  });

  it('does not offer taking a ticket already assigned to you', () => {
    expect(ticketActions(ticket({ assignedToId: 'u1' }), 'OPS', 'u1').take).toBe(false);
    expect(ticketActions(ticket({ assignedToId: 'u2' }), 'OPS', 'u1').take).toBe(true);
  });

  it('holds resolving until the claim is decided, and lets only admin and finance decide and pay', () => {
    const undecided = ticket({ status: 'ACKNOWLEDGED', claim: { status: 'SUBMITTED' } });
    expect(ticketActions(undecided, 'OPS', 'u1')).toMatchObject({ resolve: false, resolveBlocked: expect.stringMatching(/Decide the claim/), decide: false });
    expect(ticketActions(undecided, 'FINANCE', 'u1')).toMatchObject({ decide: true, settle: false });
    expect(ticketActions(ticket({ claim: { status: 'PART_APPROVED' } }), 'FINANCE', 'u1')).toMatchObject({ decide: false, settle: true, resolve: true });
    expect(ticketActions(ticket({ claim: { status: 'APPROVED' } }), 'OPS', 'u1').settle).toBe(false);
    expect(ticketActions(ticket({ claim: { status: 'SETTLED' } }), 'ADMIN', 'u1')).toMatchObject({ decide: false, settle: false });
  });

  it('does not offer paying a claim to the person who approved it', () => {
    const approved = (decidedById: string | null) => ticket({ claim: { status: 'APPROVED', decidedById } });
    expect(ticketActions(approved('u1'), 'FINANCE', 'u1')).toMatchObject({ settle: false, settleBlocked: expect.stringMatching(/someone else/) });
    expect(ticketActions(approved('u2'), 'FINANCE', 'u1')).toMatchObject({ settle: true, settleBlocked: null });
    // An older answer without the decider still offers it; the API refuses the approver.
    expect(ticketActions(ticket({ claim: { status: 'PART_APPROVED' } }), 'ADMIN', 'u1')).toMatchObject({ settle: true, settleBlocked: null });
    expect(ticketActions(approved('u1'), 'OPS', 'u1')).toMatchObject({ settle: false, settleBlocked: null });
  });

  it('offers nothing to a role outside the desk', () => {
    expect(ticketActions(ticket(), 'SUPPLY', 'u1')).toMatchObject({ acknowledge: false, reply: false, take: false, resolve: false, decide: false });
  });
});

describe('replyBody', () => {
  it('trims, refuses an empty or long reply, and marks internal notes', () => {
    expect(replyBody({ body: '  Looking into it ', internal: false })).toEqual({ body: { body: 'Looking into it' }, errors: null });
    expect(replyBody({ body: 'note', internal: true }).body).toEqual({ body: 'note', internal: true });
    expect(replyBody({ body: '   ', internal: false }).errors?.body).toBeTruthy();
    expect(replyBody({ body: 'x'.repeat(3001), internal: false }).errors?.body).toBeTruthy();
    expect(replyBody({ body: 'x'.repeat(3000), internal: false }).body).not.toBeNull();
  });
});

describe('decideBody', () => {
  const claim = { claimedPaise: 50_000_00, capPaise: 20_000_00 };
  const note = 'Photos show the damage';

  it('approves within the cap in paise, and 0 rejects', () => {
    expect(decideBody({ approvedRupees: '15,000.50', note, aboveCap: false }, claim, 'FINANCE')).toEqual({ body: { approvedPaise: 15_000_50, note, }, errors: null });
    expect(decideBody({ approvedRupees: '0', note, aboveCap: false }, claim, 'FINANCE').body?.approvedPaise).toBe(0);
    expect(decideBody({ approvedRupees: '20000', note, aboveCap: false }, claim, 'FINANCE').body?.approvedPaise).toBe(20_000_00);
  });

  it('refuses more than was claimed, an empty amount and a short note', () => {
    expect(decideBody({ approvedRupees: '50000.01', note, aboveCap: true }, claim, 'ADMIN').errors?.approvedRupees).toMatch(/more than was claimed/);
    expect(decideBody({ approvedRupees: '50000', note, aboveCap: true }, claim, 'ADMIN').body?.approvedPaise).toBe(50_000_00);
    expect(decideBody({ approvedRupees: '', note, aboveCap: false }, claim, 'ADMIN').errors?.approvedRupees).toBeTruthy();
    expect(decideBody({ approvedRupees: '-5', note, aboveCap: false }, claim, 'ADMIN').errors?.approvedRupees).toBeTruthy();
    expect(decideBody({ approvedRupees: '100', note: ' abcd ', aboveCap: false }, claim, 'ADMIN').errors?.note).toBeTruthy();
    expect(decideBody({ approvedRupees: '100', note: 'abcde', aboveCap: false }, claim, 'ADMIN').body?.note).toBe('abcde');
  });

  it('goes above the cap only for an admin who ticks it, and sends aboveCap only then', () => {
    expect(decideBody({ approvedRupees: '20000.01', note, aboveCap: true }, claim, 'FINANCE').errors?.approvedRupees).toMatch(/only an admin/);
    expect(decideBody({ approvedRupees: '30000', note, aboveCap: false }, claim, 'ADMIN').errors?.aboveCap).toMatch(/tick/);
    expect(decideBody({ approvedRupees: '30000', note, aboveCap: true }, claim, 'ADMIN').body).toEqual({ approvedPaise: 30_000_00, note, aboveCap: true });
    expect(decideBody({ approvedRupees: '100', note, aboveCap: true }, claim, 'ADMIN').body).toEqual({ approvedPaise: 100_00, note });
  });
});

describe('settleBody', () => {
  it('pays by a known mode, with an optional reference and a recovery no larger than the payment', () => {
    expect(settleBody({ mode: 'UPI', reference: ' UTR123 ', recoverRupees: '' }, 10_000_00)).toEqual({ body: { mode: 'UPI', reference: 'UTR123' }, errors: null });
    expect(settleBody({ mode: 'BANK', reference: '', recoverRupees: '10000' }, 10_000_00).body).toEqual({ mode: 'BANK', recoverPaise: 10_000_00 });
    expect(settleBody({ mode: 'BANK', reference: '', recoverRupees: '10000.01' }, 10_000_00).errors?.recoverRupees).toMatch(/more than the claim pays/);
    expect(settleBody({ mode: 'BANK', reference: '', recoverRupees: 'abc' }, 10_000_00).errors?.recoverRupees).toBeTruthy();
    expect(settleBody({ mode: 'CHEQUE' as 'BANK', reference: '', recoverRupees: '' }, 10_000_00).errors?.mode).toBeTruthy();
    expect(settleBody({ mode: 'CASH', reference: 'x'.repeat(101), recoverRupees: '' }, 10_000_00).errors?.reference).toBeTruthy();
    expect(settleBody({ mode: 'CASH', reference: 'x'.repeat(100), recoverRupees: '0' }, 10_000_00).body).toEqual({ mode: 'CASH', reference: 'x'.repeat(100) });
  });
});

describe('staffTicketBody', () => {
  const base = { customerId: 'c1', channel: 'PHONE' as const, category: 'OTHER', orderId: '', subject: '', description: 'Called about the invoice', claimedRupees: '' };

  it('takes a general complaint with no booking', () => {
    expect(staffTicketBody(base)).toEqual({ body: { customerId: 'c1', channel: 'PHONE', category: 'OTHER', description: 'Called about the invoice' }, errors: null });
  });

  it('needs the customer, the booking for booking complaints, and ten characters', () => {
    const r = staffTicketBody({ ...base, customerId: '', category: 'DELAY', description: 'too short' });
    expect(Object.keys(r.errors ?? {}).sort()).toEqual(['customerId', 'description', 'orderId']);
    expect(staffTicketBody({ ...base, description: 'abcdefghij' }).body).not.toBeNull();
    expect(staffTicketBody({ ...base, subject: 'x'.repeat(121) }).errors?.subject).toBeTruthy();
    expect(staffTicketBody({ ...base, category: 'PAYMENT' }).errors?.category).toBeTruthy();
  });

  it('asks a claim for whole rupees within the ceiling, and sends no amount otherwise', () => {
    const claim = { ...base, category: 'DAMAGE', orderId: 'o1' };
    expect(staffTicketBody({ ...claim, claimedRupees: '12,500' }).body).toMatchObject({ orderId: 'o1', claimedRupees: 12_500 });
    expect(staffTicketBody({ ...claim, claimedRupees: '12.5' }).errors?.claimedRupees).toBeTruthy();
    // Number() reads these as whole numbers; only plain digits are an amount.
    for (const odd of ['1e3', '0x10', '+500']) expect(staffTicketBody({ ...claim, claimedRupees: odd }).errors?.claimedRupees).toBeTruthy();
    expect(staffTicketBody({ ...claim, claimedRupees: '0' }).errors?.claimedRupees).toBeTruthy();
    expect(staffTicketBody({ ...claim, claimedRupees: '20000001' }).errors?.claimedRupees).toBeTruthy();
    expect(staffTicketBody({ ...claim, claimedRupees: '20000000' }).body?.claimedRupees).toBe(20_000_000);
    expect(staffTicketBody({ ...base, claimedRupees: '500' }).body).not.toHaveProperty('claimedRupees');
  });
});
