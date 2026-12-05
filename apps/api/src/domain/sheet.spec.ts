import { parseCsv, readSheet, rowFields, rupeesToPaise, sheetTemplate } from './sheet';

describe('reading CSV', () => {
  it('reads quoted fields, doubled quotes, line breaks in quotes, CRLF and a BOM, and skips blank lines', () => {
    const text = '﻿a,b,c\r\n"1, Main Road","say ""hi""","two\nlines"\r\n\r\nx,,z\n';
    expect(parseCsv(text)).toEqual({ ok: true, rows: [['a', 'b', 'c'], ['1, Main Road', 'say "hi"', 'two\nlines'], ['x', '', 'z']] });
    expect(parseCsv('a,"open')).toMatchObject({ ok: false });
    expect(parseCsv('a,b')).toEqual({ ok: true, rows: [['a', 'b']] });
  });
});

describe('reading a sheet', () => {
  const header = 'reference,dropName,dropAddress,dropCity,dropState,material,weightKg,vehicleType,pickupAt';
  it('matches columns in any case and order, keeps line numbers and drops empty cells', () => {
    const r = readSheet(`${header.toUpperCase()}\nR1,Asha,"12, 4th Cross",Bengaluru,29,Groceries,12,TATA_ACE,2026-12-08 09:00\nR2,,,,,,,,`);
    expect(r).toEqual({
      ok: true,
      rows: [
        { line: 2, values: { reference: 'R1', dropName: 'Asha', dropAddress: '12, 4th Cross', dropCity: 'Bengaluru', dropState: '29', material: 'Groceries', weightKg: '12', vehicleType: 'TATA_ACE', pickupAt: '2026-12-08 09:00' } },
        { line: 3, values: { reference: 'R2' } },
      ],
    });
  });

  it('refuses unknown, repeated or missing columns, an empty sheet and too many rows', () => {
    expect(readSheet(`${header},colour\nR1`)).toMatchObject({ ok: false, message: expect.stringMatching(/Unknown column\(s\): colour/) });
    expect(readSheet(`${header},reference\nR1`)).toMatchObject({ ok: false, message: expect.stringMatching(/given twice: reference/) });
    expect(readSheet('reference,dropName\nR1,A')).toMatchObject({ ok: false, message: expect.stringMatching(/Missing column\(s\): dropAddress/) });
    expect(readSheet('')).toMatchObject({ ok: false, message: 'The sheet is empty' });
    expect(readSheet(header)).toMatchObject({ ok: false, message: expect.stringMatching(/no orders/) });
    expect(readSheet(`${header}\nR1\nR2\nR3`, 2)).toMatchObject({ ok: false, message: expect.stringMatching(/at most 2/) });
    expect(readSheet(sheetTemplate() + 'R1')).toMatchObject({ ok: true });
  });
});

describe("a row's order", () => {
  const base = { reference: 'SO-1', dropName: 'Asha', dropAddress: '12, 4th Cross', dropCity: 'Bengaluru', dropState: '29', material: 'Groceries', weightKg: '12', vehicleType: 'TATA_ACE' };

  it('takes a hub and slot, the service then the scheduled same-city one', () => {
    expect(rowFields({ ...base, hubCode: 'WH-1', slotDate: '2026-12-08', slotStart: '10:00', receiverPhone: '9876543210', priceRupees: '1,250.5', dropLat: '12.91', dropLng: '77.61' })).toEqual({
      ok: true, reference: 'SO-1', slot: { date: '2026-12-08', startMin: 600 },
      fields: {
        hubCode: 'WH-1', serviceType: 'CITY_SCHEDULED', dropName: 'Asha', dropAddress: '12, 4th Cross', dropCity: 'Bengaluru', dropState: '29', material: 'Groceries', vehicleType: 'TATA_ACE',
        consigneePhone: '9876543210', weightKg: 12, dropLat: 12.91, dropLng: 77.61, pricePaise: 125_050,
      },
    });
  });

  it('takes a pickup time as local time when there is no slot', () => {
    const r = rowFields({ ...base, pickupAt: '2026-12-08 09:30', serviceType: 'CITY_ON_DEMAND' });
    expect(r).toMatchObject({ ok: true, slot: null, fields: { reportingAt: '2026-12-08T04:00:00.000Z', serviceType: 'CITY_ON_DEMAND' } });
  });

  it('lists everything wrong with a row', () => {
    const r = rowFields({ reference: 'SO 1', weightKg: '12kg', priceRupees: 'free', slotDate: '8 Dec', slotStart: '10am', pickupAt: '2026-12-08 09:00', dropLat: 'north' });
    expect(r.ok).toBe(false);
    const errors = (r as { errors: string[] }).errors.join(' | ');
    for (const bit of ['reference:', 'dropName: needed', 'weightKg: a whole number', 'priceRupees:', 'give hubCode too', 'YYYY-MM-DD and HH:MM', 'pickupAt: leave it empty', 'dropLat:']) expect(errors).toContain(bit);
    expect(rowFields(base)).toMatchObject({ ok: false, errors: [expect.stringMatching(/pickupAt: needed/)] });
    expect(rowFields({ ...base, pickupAt: '2026-02-30 09:00' })).toMatchObject({ ok: false, errors: [expect.stringMatching(/not a date/)] });
  });

  it('reads cash on delivery and the receiver paying the fare at the drop', () => {
    const row = { reference: 'SO-1', dropName: 'Asha', dropAddress: 'BTM', dropCity: 'Bengaluru', dropState: '29', material: 'Retail', weightKg: '2', vehicleType: 'TWO_WHEELER', pickupAt: '2026-12-08 09:00' };
    expect(rowFields({ ...row, codRupees: '1,499.50', receiverPays: 'Yes' })).toMatchObject({ ok: true, fields: { codPaise: 149950, fareAtDrop: true } });
    expect(rowFields({ ...row, receiverPays: 'no' })).toMatchObject({ ok: true, fields: { fareAtDrop: false } });
    const bad = rowFields({ ...row, codRupees: 'all', receiverPays: 'maybe' });
    expect((bad as { errors: string[] }).errors).toEqual([expect.stringMatching(/^codRupees:/), expect.stringMatching(/^receiverPays:/)]);
  });

  it('turns rupees into paise without floating point', () => {
    expect(rupeesToPaise('0.29')).toBe(29);
    expect(rupeesToPaise('1,00,000')).toBe(10_000_000);
    expect(rupeesToPaise('19.9')).toBe(1_990);
    expect(rupeesToPaise('1.234')).toBeNull();
    expect(rupeesToPaise('-5')).toBeNull();
  });
});
