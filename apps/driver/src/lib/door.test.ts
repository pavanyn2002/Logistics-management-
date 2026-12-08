import { alreadyTaken, doorDue, giveBackPaths, rupees, upiReference } from './door';

const cod = (codPaise: number, taken = false) => ({ codPaise, collection: taken ? { amountPaise: codPaise, mode: 'CASH' as const, collectedAt: '2026-12-06T06:00:00Z' } : null });
const fare = (atDrop: boolean, taken = false) => ({ paymentMode: 'CASH', toCollectPaise: 120_00, atDrop, collection: taken ? { amountPaise: 120_00, collectedAt: '2026-12-06T06:00:00Z' } : null });

describe('a payment sent again after a lost answer', () => {
  it('counts as taken when the server already holds it, and as a failure otherwise', () => {
    expect(alreadyTaken({ status: 409, code: 'ALREADY_COLLECTED' })).toBe(true);
    expect(alreadyTaken({ status: 409, code: 'NOT_AT_DROP' })).toBe(false);
    expect(alreadyTaken(new Error('Network request failed'))).toBe(false);
    expect(alreadyTaken(null)).toBe(false);
  });
});

describe('money at the door', () => {
  it('takes the goods\' value and a receiver-paid fare only at the drop, and says what waits for it before', () => {
    expect(doorDue('IN_TRANSIT', cod(500_00), fare(true))).toEqual({ codPaise: 0, farePaise: 0, laterPaise: 620_00 });
    expect(doorDue('AT_DROP', cod(500_00), fare(true))).toEqual({ codPaise: 500_00, farePaise: 120_00, laterPaise: 0 });
    expect(doorDue('UNLOADED', cod(500_00, true), fare(true, true))).toEqual({ codPaise: 0, farePaise: 0, laterPaise: 0 });
  });

  it('lets a sender-paid cash fare be taken once the goods are loaded, and nothing outside a live trip', () => {
    expect(doorDue('LOADED', cod(0), fare(false))).toEqual({ codPaise: 0, farePaise: 120_00, laterPaise: 0 });
    expect(doorDue('AT_PICKUP', cod(0), fare(false))).toEqual({ codPaise: 0, farePaise: 0, laterPaise: 0 });
    expect(doorDue('ASSIGNED', cod(500_00), fare(false))).toEqual({ codPaise: 0, farePaise: 0, laterPaise: 0 });
    expect(doorDue('AT_DROP', null, { paymentMode: 'CREDIT', toCollectPaise: null, collection: null })).toEqual({ codPaise: 0, farePaise: 0, laterPaise: 0 });
  });

  it('offers to give back cash taken at the drop, never a UPI payment or a sender-paid fare', () => {
    expect(giveBackPaths('AT_DROP', 't1', cod(500_00, true), fare(true, true))).toEqual(['/trips/t1/cod/refund', '/trips/t1/cash/refund']);
    expect(giveBackPaths('AT_DROP', 't1', { codPaise: 500_00, collection: { amountPaise: 500_00, mode: 'UPI', collectedAt: '2026-12-06T06:00:00Z' } }, fare(false, true))).toEqual([]);
    expect(giveBackPaths('POD_SUBMITTED', 't1', cod(500_00, true), fare(true, true))).toEqual([]);
  });

  it('checks a UPI reference as the server does', () => {
    expect(upiReference('4123 5678 9012')).toBe('412356789012');
    expect(upiReference('12-34')).toBeNull();
    expect(upiReference('')).toBeNull();
  });

  it('shows rupees with paise', () => {
    expect(rupees(1_23_456_78)).toBe('₹1,23,456.78');
    expect(rupees(5)).toBe('₹0.05');
  });
});
