/**
 * Duties to platform drivers under the Karnataka Platform-based Gig Workers (Social Security and Welfare) Act, 2025
 * (PRD GIG-2; task L24). Pure: the service reads the records and the settings, these decide.
 *
 * ⚠ The wording, the grounds and the periods are placeholders for the client's lawyer to confirm.
 */
import type { Language } from './languages';
import { localDate } from './slots';

// The periods (terms notice s.12, deactivation notice s.14, payouts s.15, the dispute report s.22) are settings
// (`gig`), defaulting to the Act's, so a change in the law or its reading needs no code (task L46).
const DAY = 86_400_000;

/** Why a new version of the driver terms cannot take effect then, or null. The first version may start at once. */
export function termsEffectiveProblem(publishedAt: Date, effectiveFrom: Date, isFirst: boolean, noticeDays: number): string | null {
  if (isFirst) return effectiveFrom.getTime() < publishedAt.getTime() - 60_000 ? 'The terms cannot start in the past' : null;
  if (effectiveFrom.getTime() < publishedAt.getTime() + noticeDays * DAY) return `A change to the terms takes effect at least ${noticeDays} days after it is published`;
  return null;
}

/** The version in force at `now` (the latest that has started), and the next one if published. */
export function termsInForce<T extends { version: string; effectiveFrom: Date }>(versions: readonly T[], now: Date): { current: T | null; upcoming: T | null } {
  const sorted = [...versions].sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime());
  const started = sorted.filter((v) => v.effectiveFrom <= now);
  return { current: started[started.length - 1] ?? null, upcoming: sorted.find((v) => v.effectiveFrom > now) ?? null };
}

/**
 * s.14: the listed grounds for deactivating a driver. Only harm to people allows suspension at once; every other
 * ground takes effect after the notice period, with written reasons and a chance to appeal first.
 */
export const DEACTIVATION_GROUNDS = {
  HARM_TO_PEOPLE: { immediate: true, text: { en: 'Violence, harassment or danger to a person', hi: 'किसी व्यक्ति के साथ हिंसा, उत्पीड़न या खतरा', kn: 'ವ್ಯಕ್ತಿಯ ಮೇಲೆ ಹಿಂಸೆ, ಕಿರುಕುಳ ಅಥವಾ ಅಪಾಯ' } },
  FRAUD: { immediate: false, text: { en: 'Fraud, such as false trips or false receipts', hi: 'धोखाधड़ी, जैसे झूठी ट्रिप या झूठी रसीद', kn: 'ವಂಚನೆ, ಉದಾ. ಸುಳ್ಳು ಟ್ರಿಪ್ ಅಥವಾ ಸುಳ್ಳು ರಸೀದಿ' } },
  GOODS_THEFT: { immediate: false, text: { en: 'Theft of or deliberate damage to goods', hi: 'सामान की चोरी या जानबूझकर नुकसान', kn: 'ಸರಕಿನ ಕಳ್ಳತನ ಅಥವಾ ಉದ್ದೇಶಪೂರ್ವಕ ಹಾನಿ' } },
  INVALID_DOCUMENTS: { immediate: false, text: { en: 'Licence, registration or other papers false or no longer valid', hi: 'लाइसेंस, पंजीकरण या अन्य कागज़ झूठे या अमान्य', kn: 'ಪರವಾನಗಿ, ನೋಂದಣಿ ಅಥವಾ ಇತರ ದಾಖಲೆಗಳು ಸುಳ್ಳು ಅಥವಾ ಅಮಾನ್ಯ' } },
  REPEATED_MISCONDUCT: { immediate: false, text: { en: 'Repeated complaints of misconduct, upheld after review', hi: 'दुर्व्यवहार की बार-बार शिकायतें, जांच के बाद सही पाई गईं', kn: 'ಪರಿಶೀಲನೆಯ ನಂತರ ದೃಢಪಟ್ಟ ಪುನರಾವರ್ತಿತ ದುರ್ವರ್ತನೆ ದೂರುಗಳು' } },
  LEGAL_ORDER: { immediate: false, text: { en: 'An order of a court or authority', hi: 'किसी न्यायालय या प्राधिकरण का आदेश', kn: 'ನ್ಯಾಯಾಲಯ ಅಥವಾ ಪ್ರಾಧಿಕಾರದ ಆದೇಶ' } },
} as const satisfies Record<string, { immediate: boolean; text: Record<Language, string> }>;
export type DeactivationGround = keyof typeof DEACTIVATION_GROUNDS;
export const DEACTIVATION_GROUND_CODES = Object.keys(DEACTIVATION_GROUNDS) as DeactivationGround[];

/** When a deactivation takes effect: at once for harm to people, otherwise after the notice period. */
export function deactivationEffectiveAt(ground: DeactivationGround, noticeAt: Date, noticeDays: number): Date {
  return DEACTIVATION_GROUNDS[ground].immediate ? noticeAt : new Date(noticeAt.getTime() + noticeDays * DAY);
}

/**
 * The day a notice names to a driver (terms starting, a deactivation taking effect): the India date of the moment.
 * The UTC date is the day before for anything from midnight to 05:30 India time, which is when terms start.
 */
export const noticeDay = (at: Date): string => localDate(at);

/**
 * One cell of a CSV file for a spreadsheet: quoted, and text starting with a formula character neutralised so the
 * spreadsheet shows it instead of running it. Numbers (a negative net payable) are left as they are.
 */
export function csvCell(v: unknown): string {
  const s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  const safe = typeof v === 'string' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** s.15: a payout not made within `payoutDays` of the trip's delivery is late. */
export function payoutLate(deliveredAt: Date, paidAt: Date | null, now: Date, payoutDays: number): boolean {
  return !paidAt && now.getTime() - deliveredAt.getTime() > payoutDays * DAY;
}

/** The line each deduction carries on a driver's statement: what it is and why (s.15). */
export function deductionLine(c: { kind: string; amountPaise: number; note: string | null }): { kind: string; amountPaise: number; reason: string } {
  return { kind: c.kind, amountPaise: c.amountPaise, reason: c.note?.trim() || DEDUCTION_DEFAULT_REASONS[c.kind] || 'Deduction' };
}

/** A deduction of a kind with no standard reason must say why. */
export function deductionNeedsNote(kind: string, note: string | null | undefined): boolean {
  return !note?.trim() && !DEDUCTION_DEFAULT_REASONS[kind];
}

const DEDUCTION_DEFAULT_REASONS: Record<string, string> = {
  SHORTAGE: 'Goods short at delivery',
  DAMAGE: 'Goods damaged in transit',
  LATE_DELIVERY: 'Delivered after the agreed time',
  DAMAGE_RECOVERY: 'Part of a customer damage claim',
  EXPENSE_CLAIM: 'Expense claim adjusted',
};

/** Kinds of grievance a driver raises with the dispute committee (s.22). */
export const DRIVER_GRIEVANCE_CATEGORIES = ['PAYMENT', 'DEACTIVATION', 'ALLOCATION', 'CONDUCT', 'SAFETY', 'OTHER'] as const;
export type DriverGrievanceCategory = (typeof DRIVER_GRIEVANCE_CATEGORIES)[number];

export const EXPLAINER_VERSION = 'v1';

export interface ExplainerFacts {
  radiusStepsKm: number[];
  offerTimeoutSec: number;
  payoutDays: number;
  /** The earning rules in force, by vehicle type, as the driver sees them. */
  earnings: { vehicleType: string; kind: 'SHARE' | 'FIXED_PLUS_KM'; shareBps: number | null; fixedPaise: number | null; perKmPaise: number | null }[];
}

const rs = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const pct = (bps: number) => `${(bps / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;

function earningText(e: ExplainerFacts['earnings'][number], lang: Language): string {
  const share = pct(e.shareBps ?? 0);
  const fixed = rs(e.fixedPaise ?? 0);
  const km = rs(e.perKmPaise ?? 0);
  const t = {
    en: { SHARE: `${share} of the fare`, FIXED_PLUS_KM: `${fixed} a trip plus ${km} a km` },
    hi: { SHARE: `किराये का ${share}`, FIXED_PLUS_KM: `${fixed} प्रति ट्रिप और ${km} प्रति किमी` },
    kn: { SHARE: `ದರದ ${share}`, FIXED_PLUS_KM: `ಪ್ರತಿ ಟ್ರಿಪ್‌ಗೆ ${fixed} ಮತ್ತು ಪ್ರತಿ ಕಿ.ಮೀ.ಗೆ ${km}` },
  };
  return `${e.vehicleType}: ${t[lang][e.kind]}`;
}

/**
 * s.13: how the automated systems decide, in the driver's language, from the install's own settings so it stays true
 * when they change. ⚠ Placeholder wording for the client's lawyer; Hindi and Kannada to be checked by a native speaker.
 */
export function automatedDecisions(f: ExplainerFacts, lang: Language): { version: string; sections: { topic: 'DISPATCH' | 'REFUSING' | 'FARES' | 'EARNINGS' | 'RATINGS' | 'PAYOUTS'; text: string }[] } {
  const km = f.radiusStepsKm.map((k) => k.toLocaleString('en-IN', { maximumFractionDigits: 1 })).join(', ');
  const earnings = f.earnings.length ? f.earnings.map((e) => earningText(e, lang)).join('; ') : null;
  const T = {
    en: {
      DISPATCH: `An order is offered to the nearest online driver with the right vehicle and valid papers, searching ${km} km from the pickup in turn. One driver is asked at a time and has ${f.offerTimeoutSec} seconds to answer. Nothing else about you (rating, past declines, earnings) changes the order in which drivers are asked. One exception: for a cash booking, a driver already holding more cash than the deposit limit is not asked until they deposit it.`,
      REFUSING: 'You may refuse any order. Declining or letting an offer pass does not lower your chances of later offers and is never a reason for deactivation.',
      FARES: "The customer's fare comes from the published rate card for the vehicle: a base fare, a rate per km and per minute, and waiting charges after the free minutes. It does not change with demand.",
      EARNINGS: earnings ? `Your earning for a trip: ${earnings}. Charges you pay for the customer (parking, tolls) are paid back in full.` : 'Your earning for each trip is shown in the offer before you accept it.',
      RATINGS: 'There are no driver ratings. Complaints about a trip are looked at by a person, who hears your side before deciding anything.',
      PAYOUTS: `You are paid for each trip within ${f.payoutDays} days of delivery. Every deduction is listed with its reason on your statement.`,
    },
    hi: {
      DISPATCH: `ऑर्डर सबसे पास के ऑनलाइन ड्राइवर को दिया जाता है जिसके पास सही वाहन और वैध कागज़ हों; पिकअप से बारी-बारी ${km} किमी तक खोजा जाता है। एक बार में एक ड्राइवर से पूछा जाता है और उसके पास जवाब देने के लिए ${f.offerTimeoutSec} सेकंड होते हैं। आपके बारे में और कुछ (रेटिंग, पहले मना किए ऑर्डर, कमाई) ड्राइवरों से पूछने का क्रम नहीं बदलता। एक अपवाद: नकद बुकिंग के लिए, जिस ड्राइवर के पास जमा सीमा से अधिक नकद है, उसे जमा करने तक नहीं पूछा जाता।`,
      REFUSING: 'आप कोई भी ऑर्डर मना कर सकते हैं। मना करने या ऑफ़र छोड़ देने से आगे के ऑफ़र मिलने की संभावना कम नहीं होती, और यह कभी भी निष्क्रिय करने का कारण नहीं है।',
      FARES: 'ग्राहक का किराया वाहन के प्रकाशित रेट कार्ड से आता है: मूल किराया, प्रति किमी और प्रति मिनट की दर, और मुफ़्त मिनटों के बाद प्रतीक्षा शुल्क। यह मांग के साथ नहीं बदलता।',
      EARNINGS: earnings ? `एक ट्रिप पर आपकी कमाई: ${earnings}। ग्राहक के लिए आपके दिए शुल्क (पार्किंग, टोल) पूरे वापस मिलते हैं।` : 'हर ट्रिप की कमाई स्वीकार करने से पहले ऑफ़र में दिखाई जाती है।',
      RATINGS: 'ड्राइवरों की कोई रेटिंग नहीं है। ट्रिप की शिकायत एक व्यक्ति देखता है, जो कुछ भी तय करने से पहले आपकी बात सुनता है।',
      PAYOUTS: `हर ट्रिप का भुगतान डिलीवरी के ${f.payoutDays} दिन के भीतर होता है। हर कटौती उसके कारण के साथ आपके विवरण में लिखी होती है।`,
    },
    kn: {
      DISPATCH: `ಸರಿಯಾದ ವಾಹನ ಮತ್ತು ಮಾನ್ಯ ದಾಖಲೆಗಳಿರುವ ಹತ್ತಿರದ ಆನ್‌ಲೈನ್ ಚಾಲಕರಿಗೆ ಆರ್ಡರ್ ನೀಡಲಾಗುತ್ತದೆ; ಪಿಕಪ್‌ನಿಂದ ಕ್ರಮವಾಗಿ ${km} ಕಿ.ಮೀ. ವರೆಗೆ ಹುಡುಕಲಾಗುತ್ತದೆ. ಒಂದು ಬಾರಿಗೆ ಒಬ್ಬ ಚಾಲಕರನ್ನು ಕೇಳಲಾಗುತ್ತದೆ ಮತ್ತು ಉತ್ತರಿಸಲು ${f.offerTimeoutSec} ಸೆಕೆಂಡುಗಳಿರುತ್ತವೆ. ನಿಮ್ಮ ಬಗ್ಗೆ ಬೇರೆ ಯಾವುದೂ (ರೇಟಿಂಗ್, ಹಿಂದೆ ನಿರಾಕರಿಸಿದ ಆರ್ಡರ್‌ಗಳು, ಗಳಿಕೆ) ಚಾಲಕರನ್ನು ಕೇಳುವ ಕ್ರಮವನ್ನು ಬದಲಾಯಿಸುವುದಿಲ್ಲ. ಒಂದು ವಿನಾಯಿತಿ: ನಗದು ಬುಕಿಂಗ್‌ಗೆ, ಠೇವಣಿ ಮಿತಿಗಿಂತ ಹೆಚ್ಚು ನಗದು ಹೊಂದಿರುವ ಚಾಲಕರನ್ನು ಅದನ್ನು ಜಮಾ ಮಾಡುವವರೆಗೆ ಕೇಳಲಾಗುವುದಿಲ್ಲ.`,
      REFUSING: 'ನೀವು ಯಾವುದೇ ಆರ್ಡರ್ ನಿರಾಕರಿಸಬಹುದು. ನಿರಾಕರಿಸುವುದು ಅಥವಾ ಆಫರ್ ಬಿಟ್ಟುಬಿಡುವುದು ಮುಂದಿನ ಆಫರ್‌ಗಳ ಅವಕಾಶವನ್ನು ಕಡಿಮೆ ಮಾಡುವುದಿಲ್ಲ ಮತ್ತು ಎಂದಿಗೂ ನಿಷ್ಕ್ರಿಯಗೊಳಿಸುವ ಕಾರಣವಲ್ಲ.',
      FARES: 'ಗ್ರಾಹಕರ ದರ ವಾಹನದ ಪ್ರಕಟಿತ ದರ ಪಟ್ಟಿಯಿಂದ ಬರುತ್ತದೆ: ಮೂಲ ದರ, ಪ್ರತಿ ಕಿ.ಮೀ. ಮತ್ತು ಪ್ರತಿ ನಿಮಿಷದ ದರ, ಮತ್ತು ಉಚಿತ ನಿಮಿಷಗಳ ನಂತರ ಕಾಯುವ ಶುಲ್ಕ. ಇದು ಬೇಡಿಕೆಯೊಂದಿಗೆ ಬದಲಾಗುವುದಿಲ್ಲ.',
      EARNINGS: earnings ? `ಒಂದು ಟ್ರಿಪ್‌ಗೆ ನಿಮ್ಮ ಗಳಿಕೆ: ${earnings}. ಗ್ರಾಹಕರಿಗಾಗಿ ನೀವು ಪಾವತಿಸಿದ ಶುಲ್ಕಗಳು (ಪಾರ್ಕಿಂಗ್, ಟೋಲ್) ಪೂರ್ತಿ ಹಿಂತಿರುಗುತ್ತವೆ.` : 'ಪ್ರತಿ ಟ್ರಿಪ್‌ನ ಗಳಿಕೆಯನ್ನು ಒಪ್ಪಿಕೊಳ್ಳುವ ಮೊದಲು ಆಫರ್‌ನಲ್ಲಿ ತೋರಿಸಲಾಗುತ್ತದೆ.',
      RATINGS: 'ಚಾಲಕರಿಗೆ ರೇಟಿಂಗ್ ಇಲ್ಲ. ಟ್ರಿಪ್ ಕುರಿತ ದೂರುಗಳನ್ನು ಒಬ್ಬ ವ್ಯಕ್ತಿ ನೋಡುತ್ತಾರೆ ಮತ್ತು ಏನನ್ನೂ ನಿರ್ಧರಿಸುವ ಮೊದಲು ನಿಮ್ಮ ಮಾತು ಕೇಳುತ್ತಾರೆ.',
      PAYOUTS: `ಪ್ರತಿ ಟ್ರಿಪ್‌ಗೆ ಡೆಲಿವರಿಯ ${f.payoutDays} ದಿನಗಳೊಳಗೆ ಪಾವತಿಸಲಾಗುತ್ತದೆ. ಪ್ರತಿ ಕಡಿತವನ್ನು ಅದರ ಕಾರಣದೊಂದಿಗೆ ನಿಮ್ಮ ವಿವರಪಟ್ಟಿಯಲ್ಲಿ ಬರೆಯಲಾಗುತ್ತದೆ.`,
    },
  }[lang];
  const topics = ['DISPATCH', 'REFUSING', 'FARES', 'EARNINGS', 'RATINGS', 'PAYOUTS'] as const;
  return { version: EXPLAINER_VERSION, sections: topics.map((topic) => ({ topic, text: T[topic] })) };
}
