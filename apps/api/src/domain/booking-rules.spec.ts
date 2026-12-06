import {
  RESTRICTED_GOODS, cancellationFee, fareOnlyPaise, settledOnBooking, cancellationStage, liability, restrictedGoodsList, restrictedGoodsWord, settleAdjustments,
} from './booking-rules';

/** Booking rules (PRD FARE-5, BKG-6, BKG-11, BKG-12; task L22). */
describe('booking rules', () => {
  const now = new Date('2026-12-04T10:00:00Z');
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

  describe('cancellation stage', () => {
    it('is free with no vehicle, or when the trip was cancelled', () => {
      expect(cancellationStage(null, null, now, 3)).toBe('FREE');
      expect(cancellationStage('CANCELLED', minutesAgo(30), now, 3)).toBe('FREE');
    });

    it('is free for the grace minutes after a vehicle is assigned, then charged', () => {
      expect(cancellationStage('ASSIGNED', minutesAgo(2), now, 3)).toBe('FREE');
      expect(cancellationStage('ASSIGNED', minutesAgo(3), now, 3)).toBe('ASSIGNED');
      expect(cancellationStage('ASSIGNED', minutesAgo(10), now, 3)).toBe('ASSIGNED');
      expect(cancellationStage('ASSIGNED', minutesAgo(1), now, 0)).toBe('ASSIGNED');
      expect(cancellationStage('ASSIGNED', null, now, 3)).toBe('ASSIGNED');
    });

    it('is the arrival stage at the pickup, and locked once the goods are loaded', () => {
      expect(cancellationStage('AT_PICKUP', minutesAgo(1), now, 3)).toBe('ARRIVED');
      for (const s of ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'POD_SUBMITTED', 'HELD', 'RETURNING']) expect(cancellationStage(s, minutesAgo(60), now, 3)).toBe('LOCKED');
    });
  });

  it('charges the stage fee, and nothing when free or locked', () => {
    const rules = { cancelFeeAssignedPaise: 50_00, cancelFeeArrivedPaise: 120_00, cancelGraceMinutes: 3 };
    expect(cancellationFee('FREE', rules)).toBe(0);
    expect(cancellationFee('ASSIGNED', rules)).toBe(50_00);
    expect(cancellationFee('ARRIVED', rules)).toBe(120_00);
    expect(cancellationFee('LOCKED', rules)).toBe(0);
  });

  describe('settling earlier cancellations on the next booking', () => {
    it('adds fees in full and nets them against credits', () => {
      expect(settleAdjustments([], 500_00)).toEqual({ linePaise: 0, carriedCreditPaise: 0 });
      expect(settleAdjustments([{ kind: 'CANCELLATION_FEE', amountPaise: 50_00 }, { kind: 'CANCELLATION_FEE', amountPaise: 20_00 }], 100_00)).toEqual({ linePaise: 70_00, carriedCreditPaise: 0 });
      expect(settleAdjustments([{ kind: 'CANCELLATION_FEE', amountPaise: 50_00 }, { kind: 'CANCELLATION_CREDIT', amountPaise: 20_00 }], 100_00)).toEqual({ linePaise: 30_00, carriedCreditPaise: 0 });
      expect(settleAdjustments([{ kind: 'CANCELLATION_FEE', amountPaise: 50_00 }, { kind: 'CANCELLATION_CREDIT', amountPaise: 50_00 }], 100_00)).toEqual({ linePaise: 0, carriedCreditPaise: 0 });
    });

    it('takes a credit off up to the price and carries the rest forward', () => {
      expect(settleAdjustments([{ kind: 'CANCELLATION_CREDIT', amountPaise: 80_00 }], 300_00)).toEqual({ linePaise: -80_00, carriedCreditPaise: 0 });
      expect(settleAdjustments([{ kind: 'CANCELLATION_CREDIT', amountPaise: 300_00 }], 300_00)).toEqual({ linePaise: -300_00, carriedCreditPaise: 0 });
      expect(settleAdjustments([{ kind: 'CANCELLATION_CREDIT', amountPaise: 500_00 }, { kind: 'CANCELLATION_FEE', amountPaise: 50_00 }], 300_00)).toEqual({ linePaise: -300_00, carriedCreditPaise: 150_00 });
    });
  });

  describe('liability', () => {
    const rules = { liabilityFreightMultiple: 10, riskRateBps: 50 };

    it('is capped at a multiple of the freight unless the customer chooses carrier\'s risk on a higher value', () => {
      expect(liability(400_00, null, false, rules)).toEqual({ capPaise: 4000_00, riskChargePaise: 0 });
      expect(liability(400_00, 100000_00, false, rules)).toEqual({ capPaise: 4000_00, riskChargePaise: 0 });
      expect(liability(400_00, null, true, rules)).toEqual({ capPaise: 4000_00, riskChargePaise: 0 });
      // A declared value within the standard cap needs no risk charge.
      expect(liability(400_00, 4000_00, true, rules)).toEqual({ capPaise: 4000_00, riskChargePaise: 0 });
    });

    it('lifts the cap to the declared value and charges the risk rate on it', () => {
      expect(liability(400_00, 100000_00, true, rules)).toEqual({ capPaise: 100000_00, riskChargePaise: 500_00 });
      expect(liability(400_00, 4000_01, true, rules)).toEqual({ capPaise: 4000_01, riskChargePaise: 2000 });
    });

    it('offers no carrier\'s risk while no risk rate is set', () => {
      expect(liability(400_00, 100000_00, true, { ...rules, riskRateBps: 0 })).toEqual({ capPaise: 4000_00, riskChargePaise: 0 });
    });
  });

  describe('the fare inside a booking price', () => {
    const lines = [
      { code: 'BASE', amountPaise: 250_00 }, { code: 'DISTANCE', amountPaise: 100_00 },
      { code: 'CARRIER_RISK', amountPaise: 500_00 }, { code: 'CANCELLATION_FEE', amountPaise: 50_00 },
    ];

    it('takes the booking\'s own lines off the price', () => {
      expect(fareOnlyPaise(900_00, lines)).toBe(350_00);
      expect(fareOnlyPaise(0, [{ code: 'BASE', amountPaise: 300_00 }, { code: 'CANCELLATION_CREDIT', amountPaise: -300_00 }])).toBe(300_00);
      // The slot's delivery fee is the merchant's charge for the window: the driver's earning leaves it out (PRD SLT-5).
      expect(fareOnlyPaise(375_00, [{ code: 'BASE', amountPaise: 350_00 }, { code: 'SLOT_FEE', amountPaise: 25_00 }])).toBe(350_00);
      expect(fareOnlyPaise(300_00, null)).toBe(300_00);
      expect(fareOnlyPaise(300_00, 'not lines')).toBe(300_00);
    });

    it('nets what a booking settled of earlier cancellations', () => {
      expect(settledOnBooking(lines)).toBe(50_00);
      expect(settledOnBooking([{ code: 'CANCELLATION_CREDIT', amountPaise: -80_00 }, { code: 'CANCELLATION_FEE', amountPaise: 20_00 }])).toBe(-60_00);
      expect(settledOnBooking([{ code: 'CARRIER_RISK', amountPaise: 500_00 }])).toBe(0);
      expect(settledOnBooking(undefined)).toBe(0);
    });
  });

  describe('restricted goods', () => {
    it('finds a restricted word, whole words only, in any case', () => {
      expect(restrictedGoodsWord('Diwali firecrackers, 4 boxes')).toBe('firecrackers');
      expect(restrictedGoodsWord('Two LPG cylinders')).toBe('lpg');
      expect(restrictedGoodsWord('empty gas  cylinders')).toBe('gas cylinders');
      expect(restrictedGoodsWord('Gold jewellery')).toBe('gold jewellery');
      expect(restrictedGoodsWord('Live chickens, 3 crates')).toBe('live chickens');
      expect(restrictedGoodsWord('20 litre diesel can')).toBe('diesel can');
    });

    it('lets ordinary goods that contain a restricted word inside another word through', () => {
      for (const ok of [
        'Gunny bags', 'Cashew nuts, 20 kg', 'Goldfish bowl', 'Acidity tablets', 'Household goods', 'Tiles and cement', 'Silverware polish kit',
        'Cattle feed, 20 bags', 'Poultry feed', 'Cream crackers', 'Diesel generator', 'Acid-free paper', 'Silver foil rolls', 'Glue gun', 'Gold paint', 'पशु आहार', 'Antacid tablets',
      ]) {
        expect(restrictedGoodsWord(ok)).toBeNull();
      }
    });

    it('reads Hindi and Kannada descriptions', () => {
      expect(restrictedGoodsWord('दिवाली के पटाखे')).toBe('पटाखे');
      expect(restrictedGoodsWord('ಪೆಟ್ರೋಲ್ ಕ್ಯಾನ್')).toBe('ಪೆಟ್ರೋಲ್ ಕ್ಯಾನ್');
      expect(restrictedGoodsWord('घर का सामान')).toBeNull();
      expect(restrictedGoodsWord('ಮನೆ ಸಾಮಾನು')).toBeNull();
    });

    it('adds the install\'s own words, trimmed, and treats their characters literally', () => {
      expect(restrictedGoodsWord('Asbestos sheets', [' Asbestos '])).toBe('asbestos');
      expect(restrictedGoodsWord('Asbestos sheets', ['', '  '])).toBeNull();
      expect(restrictedGoodsWord('a+b mix', ['a+b'])).toBe('a+b');
      expect(restrictedGoodsWord('aab mix', ['a+b'])).toBeNull();
    });

    it('lists every category with a name in each language', () => {
      for (const lang of ['en', 'hi', 'kn'] as const) {
        const list = restrictedGoodsList(lang);
        expect(list).toHaveLength(RESTRICTED_GOODS.length);
        for (const item of list) expect(item.name.length).toBeGreaterThan(2);
      }
      expect(restrictedGoodsList('hi').find((i) => i.code === 'EXPLOSIVES')?.name).toBe('विस्फोटक और पटाखे');
    });
  });
});
