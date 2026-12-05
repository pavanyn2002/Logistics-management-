import { allocate, cashUp, codAmountProblem, remittanceCsv, rupeeFigure } from './cod';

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
});
