/**
 * Preset messages between the driver and the customer or consignee on a live trip (PRD TRP-13; task L21). Only
 * presets: no free text, so no phone number or address is ever exchanged. Each reader sees them in their language.
 * ⚠ The Hindi and Kannada wording needs a native speaker's check.
 */
import type { Language } from './languages';

export type MessageSide = 'DRIVER' | 'CUSTOMER' | 'CONSIGNEE';
export const MESSAGE_SIDES: readonly MessageSide[] = ['DRIVER', 'CUSTOMER', 'CONSIGNEE'];

const DRIVER_PRESETS = ['ON_THE_WAY', 'OUTSIDE', 'AT_GATE', 'RUNNING_LATE', 'CANT_FIND', 'LOADING', 'UNLOADING'] as const;
const PERSON_PRESETS = ['COMING', 'WAIT_FEW_MIN', 'USE_MAIN_GATE', 'USE_SIDE_GATE', 'CALL_IN_APP', 'READY'] as const;
export type Preset = (typeof DRIVER_PRESETS)[number] | (typeof PERSON_PRESETS)[number];

/** The presets each side may send. The sender and the consignee share one list. */
export const PRESETS: Record<MessageSide, readonly Preset[]> = { DRIVER: DRIVER_PRESETS, CUSTOMER: PERSON_PRESETS, CONSIGNEE: PERSON_PRESETS };

export const PRESET_TEXTS: Record<Language, Record<Preset, string>> = {
  en: {
    ON_THE_WAY: "I'm on my way.",
    OUTSIDE: "I'm outside.",
    AT_GATE: "I'm at the gate.",
    RUNNING_LATE: "I'm running about 10 minutes late.",
    CANT_FIND: "I can't find the address. Please call me through the app.",
    LOADING: 'Loading has started.',
    UNLOADING: 'Unloading has started.',
    COMING: "We're coming.",
    WAIT_FEW_MIN: 'Please wait a few minutes.',
    USE_MAIN_GATE: 'Please come to the main gate.',
    USE_SIDE_GATE: 'Please come to the side gate.',
    CALL_IN_APP: 'Please call me through the app.',
    READY: 'The goods are ready.',
  },
  hi: {
    ON_THE_WAY: 'मैं रास्ते में हूँ।',
    OUTSIDE: 'मैं बाहर हूँ।',
    AT_GATE: 'मैं गेट पर हूँ।',
    RUNNING_LATE: 'लगभग 10 मिनट की देरी हो रही है।',
    CANT_FIND: 'पता नहीं मिल रहा है। कृपया ऐप से कॉल करें।',
    LOADING: 'लोडिंग शुरू हो गई है।',
    UNLOADING: 'अनलोडिंग शुरू हो गई है।',
    COMING: 'हम आ रहे हैं।',
    WAIT_FEW_MIN: 'कृपया कुछ मिनट रुकिए।',
    USE_MAIN_GATE: 'कृपया मुख्य गेट पर आइए।',
    USE_SIDE_GATE: 'कृपया साइड गेट पर आइए।',
    CALL_IN_APP: 'कृपया ऐप से कॉल करें।',
    READY: 'सामान तैयार है।',
  },
  kn: {
    ON_THE_WAY: 'ನಾನು ದಾರಿಯಲ್ಲಿದ್ದೇನೆ.',
    OUTSIDE: 'ನಾನು ಹೊರಗೆ ಇದ್ದೇನೆ.',
    AT_GATE: 'ನಾನು ಗೇಟ್ ಬಳಿ ಇದ್ದೇನೆ.',
    RUNNING_LATE: 'ಸುಮಾರು 10 ನಿಮಿಷ ತಡವಾಗುತ್ತಿದೆ.',
    CANT_FIND: 'ವಿಳಾಸ ಸಿಗುತ್ತಿಲ್ಲ. ದಯವಿಟ್ಟು ಆ್ಯಪ್ ಮೂಲಕ ಕರೆ ಮಾಡಿ.',
    LOADING: 'ಲೋಡಿಂಗ್ ಪ್ರಾರಂಭವಾಗಿದೆ.',
    UNLOADING: 'ಅನ್‌ಲೋಡಿಂಗ್ ಪ್ರಾರಂಭವಾಗಿದೆ.',
    COMING: 'ನಾವು ಬರುತ್ತಿದ್ದೇವೆ.',
    WAIT_FEW_MIN: 'ದಯವಿಟ್ಟು ಕೆಲವು ನಿಮಿಷ ಕಾಯಿರಿ.',
    USE_MAIN_GATE: 'ದಯವಿಟ್ಟು ಮುಖ್ಯ ಗೇಟ್‌ಗೆ ಬನ್ನಿ.',
    USE_SIDE_GATE: 'ದಯವಿಟ್ಟು ಪಕ್ಕದ ಗೇಟ್‌ಗೆ ಬನ್ನಿ.',
    CALL_IN_APP: 'ದಯವಿಟ್ಟು ಆ್ಯಪ್ ಮೂಲಕ ಕರೆ ಮಾಡಿ.',
    READY: 'ಸರಕು ಸಿದ್ಧವಾಗಿದೆ.',
  },
};

/** Who a message is from, as the reader sees it. */
export const SIDE_NAMES: Record<Language, Record<MessageSide, string>> = {
  en: { DRIVER: 'Your driver', CUSTOMER: 'The sender', CONSIGNEE: 'The receiver' },
  hi: { DRIVER: 'आपका ड्राइवर', CUSTOMER: 'भेजने वाले', CONSIGNEE: 'प्राप्तकर्ता' },
  kn: { DRIVER: 'ನಿಮ್ಮ ಚಾಲಕ', CUSTOMER: 'ಕಳುಹಿಸುವವರು', CONSIGNEE: 'ಸ್ವೀಕರಿಸುವವರು' },
};

export const canSend = (side: MessageSide, preset: string): preset is Preset => (PRESETS[side] as readonly string[]).includes(preset);

/**
 * Messages flow from assignment until the goods are unloaded or handed back; the consignee joins once the goods are
 * on board (before that the trip is the sender's business).
 */
const LIVE = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'HELD', 'RETURNING'];
// Held goods (PRD TRP-14) are when the next delivery is arranged, so the receiver stays in the thread.
const CONSIGNEE_LIVE = ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'HELD'];
export const messagingOpen = (side: MessageSide, tripStatus: string): boolean => (side === 'CONSIGNEE' ? CONSIGNEE_LIVE : LIVE).includes(tripStatus);

/** The person a driver's message is for: the consignee once the goods are on board and there is one, before that the sender. */
export const driverAudience = (tripStatus: string, hasConsignee: boolean): 'CUSTOMER' | 'CONSIGNEE' =>
  CONSIGNEE_LIVE.includes(tripStatus) && hasConsignee ? 'CONSIGNEE' : 'CUSTOMER';
