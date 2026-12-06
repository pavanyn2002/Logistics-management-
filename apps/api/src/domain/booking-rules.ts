import type { FareLineCode } from './fares';
import type { Language } from './languages';

/**
 * Booking rules for the customer app (PRD FARE-5, BKG-6, BKG-9 to BKG-12). Pure: the service reads the settings and
 * the order, these decide.
 */

export interface CancellationRules {
  cancelFeeAssignedPaise: number;
  cancelFeeArrivedPaise: number;
  cancelGraceMinutes: number;
}

/**
 * How far a booking has gone, for the cancellation fee (FARE-5). FREE: no vehicle yet, or within the grace minutes of
 * one being assigned. ASSIGNED: a vehicle is on its way. ARRIVED: it is at the pickup. LOCKED: the goods are loaded,
 * so the booking can no longer be cancelled in the app.
 */
export type CancellationStage = 'FREE' | 'ASSIGNED' | 'ARRIVED' | 'LOCKED';

export function cancellationStage(tripStatus: string | null, assignedAt: Date | null, now: Date, graceMinutes: number): CancellationStage {
  if (!tripStatus || tripStatus === 'CANCELLED') return 'FREE';
  if (tripStatus === 'AT_PICKUP') return 'ARRIVED';
  if (tripStatus !== 'ASSIGNED') return 'LOCKED';
  if (assignedAt && now.getTime() - assignedAt.getTime() < graceMinutes * 60_000) return 'FREE';
  return 'ASSIGNED';
}

/**
 * The fee for cancelling at a stage. The same amount is the credit the customer gets when the operator cancels at that
 * stage: a fee may be charged only if the operator bears a similar charge (Consumer Protection (E-Commerce) Rules
 * 2020, r.4(8)), so both come from the same settings.
 */
export function cancellationFee(stage: CancellationStage, rules: CancellationRules): number {
  if (stage === 'ASSIGNED') return rules.cancelFeeAssignedPaise;
  if (stage === 'ARRIVED') return rules.cancelFeeArrivedPaise;
  return 0;
}

export interface AdjustmentEntry {
  kind: 'CANCELLATION_FEE' | 'CANCELLATION_CREDIT';
  amountPaise: number;
}

/**
 * What earlier cancellations add to (or take off) the next booking's price. A fee is added in full; a credit is
 * taken off up to the price, and what is left carries forward.
 */
export function settleAdjustments(entries: AdjustmentEntry[], pricePaise: number): { linePaise: number; carriedCreditPaise: number } {
  const net = entries.reduce((sum, e) => sum + (e.kind === 'CANCELLATION_FEE' ? e.amountPaise : -e.amountPaise), 0);
  if (net >= 0) return { linePaise: net, carriedCreditPaise: 0 };
  const usable = Math.min(-net, pricePaise);
  return { linePaise: -usable, carriedCreditPaise: -net - usable };
}

export interface LiabilityRules {
  liabilityFreightMultiple: number;
  riskRateBps: number;
}

/**
 * The carrier's liability for the goods (BKG-12; Carriage by Road Act 2007, ⚠ verify the wording with the client's
 * lawyer): capped at a multiple of the freight, unless the customer declares a higher value and chooses carrier's
 * risk, which costs the risk rate on the declared value and lifts the cap to it. Carrier's risk is never chosen for
 * the customer.
 */
export function liability(freightPaise: number, declaredValuePaise: number | null, carrierRisk: boolean, rules: LiabilityRules): { capPaise: number; riskChargePaise: number } {
  const standard = freightPaise * rules.liabilityFreightMultiple;
  // Without a risk rate the operator does not offer carrier's risk: the cap stays the standard one.
  if (!carrierRisk || rules.riskRateBps <= 0 || declaredValuePaise == null || declaredValuePaise <= standard) return { capPaise: standard, riskChargePaise: 0 };
  return { capPaise: declaredValuePaise, riskChargePaise: Math.round((declaredValuePaise * rules.riskRateBps) / 10_000) };
}

/**
 * Lines a booking adds to the fare rule's price; the driver's earning and the liability cap are worked out without them,
 * and a re-priced trip keeps them. The slot's delivery fee (PRD SLT-5) is the merchant's charge for the window, not fare.
 */
export const BOOKING_EXTRA_LINES: readonly FareLineCode[] = ['CARRIER_RISK', 'CANCELLATION_FEE', 'CANCELLATION_CREDIT', 'SLOT_FEE'];

/** The fare alone: the order's price less the booking's own lines (carrier's risk, earlier cancellations). */
export function fareOnlyPaise(pricePaise: number, fareLines: unknown): number {
  const lines = Array.isArray(fareLines) ? (fareLines as { code?: string; amountPaise?: number }[]) : [];
  const extra = lines.filter((l) => BOOKING_EXTRA_LINES.includes(l.code as FareLineCode)).reduce((sum, l) => sum + (l.amountPaise ?? 0), 0);
  return pricePaise - extra;
}

/** The net of the earlier-cancellation lines on a booking: positive is fees it collected, negative is credit it used. */
export function settledOnBooking(fareLines: unknown): number {
  const lines = Array.isArray(fareLines) ? (fareLines as { code?: string; amountPaise?: number }[]) : [];
  return lines.filter((l) => l.code === 'CANCELLATION_FEE' || l.code === 'CANCELLATION_CREDIT').reduce((sum, l) => sum + (l.amountPaise ?? 0), 0);
}

/** Bump when the list changes: a customer accepts a version, and a booking on an older one is refused. */
export const RESTRICTED_GOODS_VERSION = 'v1';

interface RestrictedGood {
  code: string;
  names: Record<Language, string>;
  /** Words that name it in a goods description, in each language. Matched as whole words. */
  words: string[];
}

/** Goods the operator does not carry (BKG-11). ⚠ The client confirms the list with their lawyer and insurer. */
export const RESTRICTED_GOODS: RestrictedGood[] = [
  // Words that name only the restricted thing: "cream crackers", "cattle feed", "diesel generator", "glue gun",
  // "silver foil" and "acid-free paper" are ordinary goods and pass.
  { code: 'EXPLOSIVES', names: { en: 'Explosives and fireworks', hi: 'विस्फोटक और पटाखे', kn: 'ಸ್ಫೋಟಕಗಳು ಮತ್ತು ಪಟಾಕಿಗಳು' }, words: ['explosive', 'explosives', 'firecracker', 'firecrackers', 'fireworks', 'gunpowder', 'detonator', 'detonators', 'विस्फोटक', 'पटाखे', 'पटाखा', 'ಸ್ಫೋಟಕ', 'ಪಟಾಕಿ'] },
  { code: 'WEAPONS', names: { en: 'Firearms and ammunition', hi: 'हथियार और गोला-बारूद', kn: 'ಬಂದೂಕುಗಳು ಮತ್ತು ಮದ್ದುಗುಂಡು' }, words: ['firearm', 'firearms', 'ammunition', 'cartridges', 'pistol', 'pistols', 'rifle', 'rifles', 'revolver', 'बंदूक', 'गोला-बारूद', 'ಬಂದೂಕು', 'ಮದ್ದುಗುಂಡು'] },
  { code: 'FUEL_GAS', names: { en: 'Fuel and gas cylinders', hi: 'ईंधन और गैस सिलेंडर', kn: 'ಇಂಧನ ಮತ್ತು ಗ್ಯಾಸ್ ಸಿಲಿಂಡರ್' }, words: ['petrol can', 'petrol cans', 'diesel can', 'diesel cans', 'diesel drum', 'diesel drums', 'fuel can', 'fuel cans', 'jerrycan', 'kerosene', 'lpg', 'cng cylinder', 'gas cylinder', 'gas cylinders', 'पेट्रोल कैन', 'डीजल कैन', 'केरोसिन', 'गैस सिलेंडर', 'ಪೆಟ್ರೋಲ್ ಕ್ಯಾನ್', 'ಡೀಸೆಲ್ ಕ್ಯಾನ್', 'ಸೀಮೆಎಣ್ಣೆ', 'ಗ್ಯಾಸ್ ಸಿಲಿಂಡರ್'] },
  { code: 'CHEMICALS', names: { en: 'Acids, poisons and hazardous chemicals', hi: 'तेज़ाब, ज़हर और खतरनाक रसायन', kn: 'ಆಮ್ಲ, ವಿಷ ಮತ್ತು ಅಪಾಯಕಾರಿ ರಾಸಾಯನಿಕಗಳು' }, words: ['acid', 'poison', 'pesticide', 'pesticides', 'hazardous', 'radioactive', 'तेज़ाब', 'तेजाब', 'ज़हर', 'जहर', 'ಆಮ್ಲ', 'ಆಸಿಡ್', 'ವಿಷ'] },
  { code: 'NARCOTICS', names: { en: 'Narcotics and illegal drugs', hi: 'नशीले पदार्थ', kn: 'ಮಾದಕ ವಸ್ತುಗಳು' }, words: ['narcotic', 'narcotics', 'ganja', 'cannabis', 'opium', 'नशीले', 'गांजा', 'अफीम', 'ಗಾಂಜಾ', 'ಅಫೀಮು'] },
  { code: 'VALUABLES', names: { en: 'Cash, gold, jewellery and other valuables', hi: 'नकदी, सोना, गहने और कीमती सामान', kn: 'ನಗದು, ಚಿನ್ನ, ಆಭರಣ ಮತ್ತು ಬೆಲೆಬಾಳುವ ವಸ್ತುಗಳು' }, words: ['cash', 'currency notes', 'gold ornaments', 'gold jewellery', 'gold bars', 'gold biscuits', 'silver ornaments', 'silver bars', 'jewellery', 'jewelry', 'diamonds', 'नकदी', 'गहने', 'ನಗದು', 'ಆಭರಣ'] },
  { code: 'LIVE_ANIMALS', names: { en: 'Live animals', hi: 'जीवित पशु', kn: 'ಜೀವಂತ ಪ್ರಾಣಿಗಳು' }, words: ['live animal', 'live animals', 'livestock', 'live cattle', 'live poultry', 'live chickens', 'जीवित पशु', 'ಜೀವಂತ ಪ್ರಾಣಿ'] },
];

/** Letters and digits of any script (and a hyphen, which joins words), so a word boundary works for Hindi and Kannada too. */
const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}-]';

/**
 * The restricted word a goods description contains, or null (BKG-11). Whole words only, so "gunny bags" and
 * "cashew" pass; `extraWords` are the install's own additions from the settings.
 */
export function restrictedGoodsWord(material: string, extraWords: string[] = []): string | null {
  const text = material.toLowerCase().normalize('NFC');
  const words = [...RESTRICTED_GOODS.flatMap((g) => g.words), ...extraWords.map((w) => w.trim().toLowerCase()).filter(Boolean)];
  for (const word of words) {
    const escaped = word.normalize('NFC').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    if (new RegExp(`(?<!${WORD_CHAR})${escaped}(?!${WORD_CHAR})`, 'u').test(text)) return word;
  }
  return null;
}

/** The list as a customer reads it, in their language. */
export const restrictedGoodsList = (lang: Language) => RESTRICTED_GOODS.map((g) => ({ code: g.code, name: g.names[lang] }));

/** Two bookings are the same trip when both ends are the same PIN code, or within this distance (BKG-9). */
export const DUPLICATE_RADIUS_M = 150;
