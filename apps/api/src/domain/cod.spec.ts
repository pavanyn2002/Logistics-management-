import { allocate, cashUp, codAmountProblem, nettingOn, pickNetting, remittanceCsv, rupeeFigure } from './cod';

describe('cash on delivery rules', () => {
  it('takes whole paise up to the limit, and none at all', () => {
    expect(codAmountProblem(0, 50_000_00)).toBeNull();
    expect(codAmountProblem(50_000_00, 50_000_00)).toBeNull();
    expect(codAmountProblem(50_000_01, 50_000_00)).toMatch(/limited to Rs 50000.00/);
    expect(codAmountProblem(-1, 50_000_00)).toMatch(/zero or more/);
    expect(codAmountProblem(1.5, 50_000_00)).toMatch(/whole paise/);
  });

  it('counts a route\'s cash: a shortage stays on the driver, more than the route took is refused', () => {
    expect(cashUp(1000_00, 1000_00)).toEqual({ ok: true, shortPaise: 0 });
    expect(cashUp(1000_00, 950_00)).toEqual({ ok: true, shortPaise: 50_00 });
    expect(cashUp(1000_00, 0)).toEqual({ ok: true, shortPaise: 1000_00 });
    expect(cashUp(1000_00, 1000_01)).toMatchObject({ ok: false, error: expect.stringMatching(/more than that/) });
    expect(cashUp(1000_00, -1)).toMatchObject({ ok: false });
  });

  it('applies money handed over to the oldest collections first, never beyond what each owes', () => {
    const open = [{ id: 'a', outstandingPaise: 300 }, { id: 'b', outstandingPaise: 0 }, { id: 'c', outstandingPaise: 500 }, { id: 'd', outstandingPaise: 200 }];
    expect(allocate(600, open)).toEqual([{ id: 'a', takePaise: 300 }, { id: 'c', takePaise: 300 }]);
    expect(allocate(0, open)).toEqual([]);
    expect(allocate(5000, open)).toEqual([{ id: 'a', takePaise: 300 }, { id: 'c', takePaise: 500 }, { id: 'd', takePaise: 200 }]);
  });

  it('writes the remittance statement with a total, safe to open in a spreadsheet', () => {
    const csv = remittanceCsv([
      { orderNo: 'ORD/26/0001', externalRef: 'shopify-1', collectedAt: new Date('2026-12-06T06:30:00Z'), mode: 'CASH', amountPaise: 1499_50 },
      { orderNo: 'ORD/26/0002', externalRef: '=HYPERLINK("x")', collectedAt: new Date('2026-12-06T20:00:00Z'), mode: 'UPI', amountPaise: 5 },
    ]);
    expect(csv.split('\r\n')).toEqual([
      'Order,Store reference,Collected on (IST),Mode,Amount (Rs)',
      'ORD/26/0001,shopify-1,2026-12-06 12:00,CASH,1499.50',
      'ORD/26/0002,"\'=HYPERLINK(""x"")",2026-12-07 01:30,UPI,0.05',
      'Total,,,,1499.55',
      '',
    ]);
    expect(rupeeFigure(-250)).toBe('-2.50');
  });
  it("nets a merchant's invoices out of its COD only when it or the setting says so (L44)", () => {
    expect(nettingOn('DEFAULT', false)).toBe(false);
    expect(nettingOn('DEFAULT', true)).toBe(true);
    expect(nettingOn('ON', false)).toBe(true);
    expect(nettingOn('OFF', true)).toBe(false);
  });

  it('takes whole invoices oldest first while they fit, skipping one too large and those with nothing owed (L44)', () => {
    const inv = (id: string, duePaise: number) => ({ id, duePaise });
    expect(pickNetting(1000_00, [inv('a', 400_00), inv('b', 700_00), inv('c', 500_00), inv('d', 100_00)])).toEqual({ picked: [inv('a', 400_00), inv('c', 500_00), inv('d', 100_00)], nettedPaise: 1000_00 });
    expect(pickNetting(300_00, [inv('a', 400_00)])).toEqual({ picked: [], nettedPaise: 0 });
    expect(pickNetting(300_00, [inv('a', 0), inv('b', 300_00)])).toEqual({ picked: [inv('b', 300_00)], nettedPaise: 300_00 });
    expect(pickNetting(500_00, [])).toEqual({ picked: [], nettedPaise: 0 });
  });

  it('lists the invoices taken off on the statement and what is paid (L44)', () => {
    const csv = remittanceCsv(
      [{ orderNo: 'ORD/1', externalRef: null, collectedAt: new Date('2026-12-08T06:00:00Z'), mode: 'CASH', amountPaise: 1000_00 }],
      [{ invoiceNo: 'INV/2026-27/000001', issuedAt: new Date('2026-12-07T06:00:00Z'), nettedPaise: 945_00 }],
    );
    expect(csv).toContain('Total,,,,1000.00\r\n');
    expect(csv).toContain('Less invoice INV/2026-27/000001,,');
    expect(csv).toContain('2026-12-07 11:30,,945.00\r\n');
    expect(csv).toContain('Paid,,,,55.00\r\n');
  });
});
