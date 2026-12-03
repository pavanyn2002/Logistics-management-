/**
 * What a person agrees to, per purpose, in each language (PRD CMP-7, CTL-7; task L20). A consent record names the
 * purpose, the text version and the language it was shown in, so the exact words can be shown again later. Changing a
 * text means a new version: people are asked again.
 *
 * ⚠ Draft wording for the client's lawyer to confirm (DPDP Act 2023 notice requirements: what is collected, why, how
 * to withdraw, how to complain); Hindi and Kannada to be checked by a native speaker.
 */
import type { Language } from './languages';

export const CONSENT_PURPOSES = ['ONBOARDING', 'TRIP_TRACKING', 'PAYMENTS', 'MARKETING', 'BOOKING_TERMS'] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

export interface ConsentText {
  version: string;
  title: Record<Language, string>;
  text: Record<Language, string>;
}

export const CONSENT_TEXTS: Record<ConsentPurpose, ConsentText> = {
  ONBOARDING: {
    version: 'v1',
    title: { en: 'Your details as a partner', hi: 'पार्टनर के रूप में आपकी जानकारी', kn: 'ಪಾಲುದಾರರಾಗಿ ನಿಮ್ಮ ವಿವರಗಳು' },
    text: {
      en: 'We collect your name, phone number, photo, driving licence, vehicle papers, PAN and bank details to verify you as a partner, assign trips and pay you. We keep them while you work with us and afterwards for as long as the law requires. You can ask to see, correct or delete your data, or complain to our grievance officer, from the app or by calling us.',
      hi: 'हम आपको पार्टनर के रूप में सत्यापित करने, ट्रिप देने और भुगतान करने के लिए आपका नाम, फ़ोन नंबर, फ़ोटो, ड्राइविंग लाइसेंस, वाहन के कागज़, पैन और बैंक विवरण लेते हैं। जब तक आप हमारे साथ काम करते हैं, और उसके बाद कानून के अनुसार जितने समय तक ज़रूरी हो, हम इन्हें रखते हैं। आप ऐप से या हमें फ़ोन करके अपना डेटा देखने, सुधारने या हटाने के लिए कह सकते हैं, या हमारे शिकायत अधिकारी से शिकायत कर सकते हैं।',
      kn: 'ನಿಮ್ಮನ್ನು ಪಾಲುದಾರರಾಗಿ ಪರಿಶೀಲಿಸಲು, ಟ್ರಿಪ್‌ಗಳನ್ನು ನೀಡಲು ಮತ್ತು ಪಾವತಿಸಲು ನಾವು ನಿಮ್ಮ ಹೆಸರು, ಫೋನ್ ಸಂಖ್ಯೆ, ಫೋಟೋ, ಚಾಲನಾ ಪರವಾನಗಿ, ವಾಹನದ ದಾಖಲೆಗಳು, ಪ್ಯಾನ್ ಮತ್ತು ಬ್ಯಾಂಕ್ ವಿವರಗಳನ್ನು ಸಂಗ್ರಹಿಸುತ್ತೇವೆ. ನೀವು ನಮ್ಮೊಂದಿಗೆ ಕೆಲಸ ಮಾಡುವವರೆಗೆ ಮತ್ತು ನಂತರ ಕಾನೂನು ಅಗತ್ಯಪಡಿಸುವಷ್ಟು ಕಾಲ ಇವುಗಳನ್ನು ಇಟ್ಟುಕೊಳ್ಳುತ್ತೇವೆ. ಆ್ಯಪ್ ಮೂಲಕ ಅಥವಾ ನಮಗೆ ಕರೆ ಮಾಡಿ ನಿಮ್ಮ ಡೇಟಾವನ್ನು ನೋಡಲು, ಸರಿಪಡಿಸಲು ಅಥವಾ ಅಳಿಸಲು ಕೇಳಬಹುದು, ಅಥವಾ ನಮ್ಮ ಕುಂದುಕೊರತೆ ಅಧಿಕಾರಿಗೆ ದೂರು ನೀಡಬಹುದು.',
    },
  },
  TRIP_TRACKING: {
    version: 'v1',
    title: { en: 'Sharing your location', hi: 'आपकी लोकेशन साझा करना', kn: 'ನಿಮ್ಮ ಸ್ಥಳವನ್ನು ಹಂಚಿಕೊಳ್ಳುವುದು' },
    text: {
      en: "While you are online or on a trip, the app shares your phone's location so that orders near you can be offered to you and customers can track their goods. It stops when you go offline and your trips end. Location history is kept for one year.",
      hi: 'जब आप ऑनलाइन हों या ट्रिप पर हों, तब ऐप आपके फ़ोन की लोकेशन साझा करता है, ताकि आपके पास के ऑर्डर आपको दिए जा सकें और ग्राहक अपना सामान ट्रैक कर सकें। ऑफ़लाइन होने और ट्रिप खत्म होने पर यह बंद हो जाता है। लोकेशन का इतिहास एक साल तक रखा जाता है।',
      kn: 'ನೀವು ಆನ್‌ಲೈನ್‌ನಲ್ಲಿರುವಾಗ ಅಥವಾ ಟ್ರಿಪ್‌ನಲ್ಲಿರುವಾಗ, ಹತ್ತಿರದ ಆರ್ಡರ್‌ಗಳನ್ನು ನಿಮಗೆ ನೀಡಲು ಮತ್ತು ಗ್ರಾಹಕರು ತಮ್ಮ ಸರಕನ್ನು ಟ್ರ್ಯಾಕ್ ಮಾಡಲು ಆ್ಯಪ್ ನಿಮ್ಮ ಫೋನ್‌ನ ಸ್ಥಳವನ್ನು ಹಂಚಿಕೊಳ್ಳುತ್ತದೆ. ನೀವು ಆಫ್‌ಲೈನ್ ಆದಾಗ ಮತ್ತು ಟ್ರಿಪ್‌ಗಳು ಮುಗಿದಾಗ ಇದು ನಿಲ್ಲುತ್ತದೆ. ಸ್ಥಳದ ಇತಿಹಾಸವನ್ನು ಒಂದು ವರ್ಷ ಇಡಲಾಗುತ್ತದೆ.',
    },
  },
  PAYMENTS: {
    version: 'v1',
    title: { en: 'Paying you', hi: 'आपको भुगतान', kn: 'ನಿಮಗೆ ಪಾವತಿ' },
    text: {
      en: 'We use your bank account or UPI ID to pay you for trips, and keep payment records for as long as tax law requires.',
      hi: 'हम ट्रिप का भुगतान करने के लिए आपके बैंक खाते या UPI आईडी का उपयोग करते हैं, और टैक्स कानून के अनुसार जितने समय तक ज़रूरी हो, भुगतान का रिकॉर्ड रखते हैं।',
      kn: 'ಟ್ರಿಪ್‌ಗಳಿಗೆ ಪಾವತಿಸಲು ನಾವು ನಿಮ್ಮ ಬ್ಯಾಂಕ್ ಖಾತೆ ಅಥವಾ UPI ಐಡಿಯನ್ನು ಬಳಸುತ್ತೇವೆ ಮತ್ತು ತೆರಿಗೆ ಕಾನೂನು ಅಗತ್ಯಪಡಿಸುವಷ್ಟು ಕಾಲ ಪಾವತಿ ದಾಖಲೆಗಳನ್ನು ಇಡುತ್ತೇವೆ.',
    },
  },
  MARKETING: {
    version: 'v1',
    title: { en: 'Offers and news', hi: 'ऑफ़र और जानकारी', kn: 'ಕೊಡುಗೆಗಳು ಮತ್ತು ಸುದ್ದಿ' },
    text: {
      en: 'We may send you offers and news about the service by SMS or WhatsApp. You can stop them at any time.',
      hi: 'हम आपको SMS या WhatsApp पर सेवा के ऑफ़र और जानकारी भेज सकते हैं। आप इन्हें कभी भी बंद कर सकते हैं।',
      kn: 'ಸೇವೆಯ ಕೊಡುಗೆಗಳು ಮತ್ತು ಸುದ್ದಿಗಳನ್ನು ನಾವು SMS ಅಥವಾ WhatsApp ಮೂಲಕ ಕಳುಹಿಸಬಹುದು. ನೀವು ಯಾವಾಗ ಬೇಕಾದರೂ ಅವುಗಳನ್ನು ನಿಲ್ಲಿಸಬಹುದು.',
    },
  },
  BOOKING_TERMS: {
    version: 'v1',
    title: { en: 'Booking terms and privacy', hi: 'बुकिंग की शर्तें और गोपनीयता', kn: 'ಬುಕಿಂಗ್ ನಿಯಮಗಳು ಮತ್ತು ಗೌಪ್ಯತೆ' },
    text: {
      en: 'I agree to the booking terms and privacy notice: my name, phone number and the addresses I give are used to arrange and track my bookings, to share pickup and drop details with the driver, and to send me updates. My data is kept as the law requires; I can ask to see, correct or delete it.',
      hi: 'मैं बुकिंग की शर्तों और गोपनीयता सूचना से सहमत हूं: मेरा नाम, फ़ोन नंबर और मेरे दिए पते मेरी बुकिंग की व्यवस्था और ट्रैकिंग, ड्राइवर को पिकअप और ड्रॉप की जानकारी देने और मुझे अपडेट भेजने के लिए उपयोग होंगे। मेरा डेटा कानून के अनुसार रखा जाएगा; मैं इसे देखने, सुधारने या हटाने के लिए कह सकता/सकती हूं।',
      kn: 'ನಾನು ಬುಕಿಂಗ್ ನಿಯಮಗಳು ಮತ್ತು ಗೌಪ್ಯತಾ ಸೂಚನೆಗೆ ಒಪ್ಪುತ್ತೇನೆ: ನನ್ನ ಬುಕಿಂಗ್‌ಗಳನ್ನು ವ್ಯವಸ್ಥೆ ಮಾಡಲು ಮತ್ತು ಟ್ರ್ಯಾಕ್ ಮಾಡಲು, ಪಿಕಪ್ ಮತ್ತು ಡ್ರಾಪ್ ವಿವರಗಳನ್ನು ಚಾಲಕರೊಂದಿಗೆ ಹಂಚಿಕೊಳ್ಳಲು ಮತ್ತು ನನಗೆ ಅಪ್‌ಡೇಟ್‌ಗಳನ್ನು ಕಳುಹಿಸಲು ನನ್ನ ಹೆಸರು, ಫೋನ್ ಸಂಖ್ಯೆ ಮತ್ತು ನಾನು ನೀಡುವ ವಿಳಾಸಗಳನ್ನು ಬಳಸಲಾಗುತ್ತದೆ. ನನ್ನ ಡೇಟಾವನ್ನು ಕಾನೂನಿನ ಪ್ರಕಾರ ಇಡಲಾಗುತ್ತದೆ; ಅದನ್ನು ನೋಡಲು, ಸರಿಪಡಿಸಲು ಅಥವಾ ಅಳಿಸಲು ನಾನು ಕೇಳಬಹುದು.',
    },
  },
};

/** Why a consent record cannot be accepted, or null: the purpose must be known and the version the current one. */
export function consentProblem(purpose: string, version: string): string | null {
  if (!Object.hasOwn(CONSENT_TEXTS, purpose)) return `Unknown consent purpose ${purpose}`;
  const t = CONSENT_TEXTS[purpose as ConsentPurpose];
  if (version !== t.version) return `The current ${purpose} text is version ${t.version}; ask the person to agree to that one`;
  return null;
}
