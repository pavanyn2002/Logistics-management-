/**
 * Hindi and Kannada wording of the messages (task L20). English lives with each kind in `templates.ts`. Each text is
 * what the client registers on DLT (SMS in Hindi or Kannada goes as Unicode: 70 characters a part instead of 160) and
 * with Meta (WhatsApp). ⚠ Draft translations: to be checked by a native speaker before they are registered.
 * Place names, vehicle numbers, times and document names stay as they are.
 */
import type { TranslatedKind } from './templates';

type P = Record<string, string>;
export interface LocalText {
  title: string;
  render(p: P): string;
}

const hi: Record<TranslatedKind, LocalText> = {
  LOGIN_CODE: { title: 'लॉगिन कोड', render: (p) => `${p.code} आपका लॉगिन कोड है। यह 5 मिनट तक मान्य है। इसे किसी के साथ साझा न करें।` },
  BOOKING_CODE: { title: 'बुकिंग कोड', render: (p) => `${p.code} आपका बुकिंग कोड है। यह 5 मिनट तक मान्य है। इसे किसी के साथ साझा न करें।` },
  DELIVERY_CODE: { title: 'डिलीवरी कोड', render: (p) => `${p.tripNo} का डिलीवरी कोड: ${p.code}। सामान मिलने के बाद ही इसे ड्राइवर को बताएं।` },
  PARTNER_NUMBER: { title: 'साइन इन नहीं हुआ', render: () => 'यह नंबर पार्टनर लॉगिन से जुड़ा है, इसलिए इससे बुकिंग के लिए साइन इन नहीं हो सकता। कोई दूसरा नंबर इस्तेमाल करें।' },
  TRIP_ASSIGNED: { title: 'नई ट्रिप', render: (p) => `ट्रिप ${p.tripNo}: ${p.from} से ${p.to}, वाहन ${p.vehicle}। ${p.reportBy} तक ${p.pickupName} पहुंचें।` },
  ROUTE_ASSIGNED: { title: 'नया रूट', render: (p) => `रूट ${p.routeNo}: ${p.hub} से ${p.stops} डिलीवरी, वाहन ${p.vehicle}। ${p.reportBy} तक ${p.hub} पहुंचें।` },
  IN_TRANSIT: {
    title: 'रास्ते में',
    render: (p) => `कंसाइनमेंट ${p.consignment} ${p.from} से वाहन ${p.vehicle} में रवाना हो गया है। ${p.expectedBy} तक पहुंचने की उम्मीद है।${p.trackUrl ? ` ट्रैक करें: ${p.trackUrl}` : ''}`,
  },
  DELIVERED: { title: 'डिलीवर हो गया', render: (p) => `डिलीवर हो गया: ऑर्डर ${p.orderNo} (${p.from} से ${p.to}), कंसाइनमेंट ${p.consignment}। डिलीवरी का प्रमाण आपके खाते में उपलब्ध है।` },
  DOCUMENT_EXPIRING: {
    title: 'दस्तावेज़ की अवधि खत्म होने वाली है',
    render: (p) => `अनुस्मारक: ${p.subject} का ${p.document} ${p.days} दिन में खत्म हो रहा है। कृपया इसे नवीनीकृत करके नई कॉपी भेजें, नहीं तो ट्रिप असाइन नहीं हो सकेंगी।`,
  },
  DOCUMENT_EXPIRED: {
    title: 'दस्तावेज़ की अवधि खत्म',
    render: (p) => `अनुस्मारक: ${p.subject} का ${p.document} खत्म हो गया है। कृपया इसे नवीनीकृत करके नई कॉपी भेजें, नहीं तो ट्रिप असाइन नहीं हो सकेंगी।`,
  },
  NEW_OFFER: { title: 'नया ऑर्डर', render: (p) => `नया ऑर्डर: ${p.from} से ${p.to}, आपकी कमाई ${p.earning}। स्वीकार करने के लिए ऐप खोलें।` },
  PICKUP_CODE: { title: 'पिकअप कोड', render: (p) => `ट्रिप ${p.tripNo} का पिकअप कोड: ${p.code}। यह कोड ${p.vehicle} के ड्राइवर को तभी दें जब आप सामान सौंपें।` },
  TRIP_MESSAGE: { title: 'आपकी ट्रिप के बारे में संदेश', render: (p) => `${p.from} (ट्रिप ${p.tripNo}): ${p.text}` },
  DELIVERY_RETURNING: { title: 'डिलीवरी नहीं हो सकी', render: (p) => `ऑर्डर ${p.orderNo} की डिलीवरी नहीं हो सकी: प्राप्तकर्ता उपलब्ध नहीं था। सामान ${p.pickupName} को वापस भेजा जा रहा है।${p.charge ? ` वापसी शुल्क: ${p.charge}।` : ''}` },
  DELIVERY_HELD: { title: 'डिलीवरी नहीं हो सकी', render: (p) => `ऑर्डर ${p.orderNo} की डिलीवरी नहीं हो सकी: प्राप्तकर्ता उपलब्ध नहीं था। सामान हमारे पास सुरक्षित है; डिलीवरी तय करने के लिए हम आपको कॉल करेंगे।` },
  TRIP_CANCELLED: { title: 'ट्रिप रद्द', render: (p) => `ट्रिप ${p.tripNo} ग्राहक ने रद्द कर दी है। पिकअप पर न जाएं।` },
  DROP_CHANGED: { title: 'ड्रॉप बदला गया', render: (p) => `ट्रिप ${p.tripNo}: ड्रॉप बदलकर ${p.dropName}, ${p.dropAddress} हो गया है। नया रास्ता देखने के लिए ऐप खोलें।` },
  TICKET_RECEIVED: { title: 'शिकायत मिली', render: (p) => `आपकी शिकायत ${p.ticketNo} हमें मिल गई है। हम ${p.hours} घंटे में जवाब देंगे और ${p.days} दिन में इसका समाधान करेंगे।` },
  TICKET_ACKNOWLEDGED: { title: 'शिकायत पर काम शुरू', render: (p) => `आपकी शिकायत ${p.ticketNo} पर काम हो रहा है।` },
  TICKET_REPLY: { title: 'आपकी शिकायत का जवाब', render: (p) => `आपकी शिकायत ${p.ticketNo} का जवाब आया है। पढ़ने के लिए ऐप खोलें।` },
  TICKET_RESOLVED: { title: 'शिकायत का समाधान', render: (p) => `आपकी शिकायत ${p.ticketNo} का समाधान हो गया है। क्या किया गया, ऐप में देखें; संतुष्ट न हों तो वहीं इसे फिर से खोलें।` },
  TERMS_CHANGED: { title: 'आपकी शर्तें बदल रही हैं', render: (p) => `आपकी पार्टनर शर्तें ${p.date} को बदलेंगी (संस्करण ${p.version})। क्या बदल रहा है, पढ़ने के लिए ऐप खोलें।` },
  DEACTIVATION_NOTICE: { title: 'आपके खाते के बारे में सूचना', render: (p) => `आपके पार्टनर खाते के बारे में एक सूचना है, जो ${p.date} से लागू होगी। कारण पढ़ने और अपील करने के लिए ऐप खोलें${p.contact ? `; साइन इन न हो पाए तो ${p.contact} पर कॉल करें` : ''}।` },
  APPEAL_DECIDED: { title: 'आपकी अपील पर फ़ैसला', render: () => 'आपकी अपील पर फ़ैसला हो गया है। फ़ैसला पढ़ने के लिए ऐप खोलें।' },
  DELIVERY_WINDOW: { title: 'आज डिलीवरी', render: (p) => `${p.store} से आपका ऑर्डर ${p.orderNo} आज ${p.window} के बीच पहुंचेगा। ड्राइवर के लिए निर्देश छोड़ें या स्लॉट बदलें: ${p.trackUrl}` },
  DELIVERY_NEXT: { title: 'अगला नंबर आपका है', render: (p) => `अगला नंबर आपका है: ऑर्डर ${p.orderNo} लेकर ड्राइवर लगभग ${p.minutes} मिनट में पहुंचेगा। ट्रैक करें: ${p.trackUrl}` },
  DELIVERY_WINDOW_CHANGED: { title: 'डिलीवरी का समय बदला', render: (p) => `${p.store} से आपके ऑर्डर ${p.orderNo} की डिलीवरी का नया समय: आज ${p.window} के बीच। ट्रैक करें या ड्राइवर के लिए निर्देश छोड़ें: ${p.trackUrl}` },
  PICKUP_WINDOW: { title: 'आज पिकअप', render: (p) => `${p.store} के लिए ऑर्डर ${p.orderNo} हम आज ${p.window} के बीच आपसे लेंगे। सामान तैयार रखें; ड्राइवर के लिए निर्देश छोड़ें: ${p.trackUrl}` },
  PICKUP_WINDOW_CHANGED: { title: 'पिकअप का समय बदला', render: (p) => `${p.store} के लिए ऑर्डर ${p.orderNo} के पिकअप का नया समय: आज ${p.window} के बीच। ट्रैक करें या ड्राइवर के लिए निर्देश छोड़ें: ${p.trackUrl}` },
  PICKUP_NEXT: { title: 'अगला नंबर आपका है', render: (p) => `अगला नंबर आपका है: ऑर्डर ${p.orderNo} लेने ड्राइवर लगभग ${p.minutes} मिनट में पहुंचेगा। ट्रैक करें: ${p.trackUrl}` },
  DELIVERY_MISSED: { title: 'हम आप तक नहीं पहुंच सके', render: (p) => `आज ऑर्डर ${p.orderNo} की डिलीवरी नहीं हो सकी। सामान हमारे पास सुरक्षित है: यहां डिलीवरी का दूसरा स्लॉट चुनें: ${p.trackUrl}` },
};

const kn: Record<TranslatedKind, LocalText> = {
  LOGIN_CODE: { title: 'ಲಾಗಿನ್ ಕೋಡ್', render: (p) => `${p.code} ನಿಮ್ಮ ಲಾಗಿನ್ ಕೋಡ್. ಇದು 5 ನಿಮಿಷಗಳವರೆಗೆ ಮಾನ್ಯವಾಗಿರುತ್ತದೆ. ಯಾರೊಂದಿಗೂ ಹಂಚಿಕೊಳ್ಳಬೇಡಿ.` },
  BOOKING_CODE: { title: 'ಬುಕಿಂಗ್ ಕೋಡ್', render: (p) => `${p.code} ನಿಮ್ಮ ಬುಕಿಂಗ್ ಕೋಡ್. ಇದು 5 ನಿಮಿಷಗಳವರೆಗೆ ಮಾನ್ಯವಾಗಿರುತ್ತದೆ. ಯಾರೊಂದಿಗೂ ಹಂಚಿಕೊಳ್ಳಬೇಡಿ.` },
  DELIVERY_CODE: { title: 'ಡೆಲಿವರಿ ಕೋಡ್', render: (p) => `${p.tripNo} ಡೆಲಿವರಿ ಕೋಡ್: ${p.code}. ಸರಕು ಕೈಸೇರಿದ ನಂತರವೇ ಇದನ್ನು ಚಾಲಕರಿಗೆ ತಿಳಿಸಿ.` },
  PARTNER_NUMBER: { title: 'ಸೈನ್ ಇನ್ ಆಗಲಿಲ್ಲ', render: () => 'ಈ ಸಂಖ್ಯೆಗೆ ಪಾಲುದಾರ ಲಾಗಿನ್ ಇದೆ, ಆದ್ದರಿಂದ ಬುಕಿಂಗ್‌ಗಾಗಿ ಸೈನ್ ಇನ್ ಮಾಡಲು ಸಾಧ್ಯವಿಲ್ಲ. ಬೇರೆ ಸಂಖ್ಯೆಯನ್ನು ಬಳಸಿ.' },
  TRIP_ASSIGNED: { title: 'ಹೊಸ ಟ್ರಿಪ್', render: (p) => `ಟ್ರಿಪ್ ${p.tripNo}: ${p.from} ರಿಂದ ${p.to}, ವಾಹನ ${p.vehicle}. ${p.reportBy} ರೊಳಗೆ ${p.pickupName} ತಲುಪಿ.` },
  ROUTE_ASSIGNED: { title: 'ಹೊಸ ರೂಟ್', render: (p) => `ರೂಟ್ ${p.routeNo}: ${p.hub} ನಿಂದ ${p.stops} ಡೆಲಿವರಿಗಳು, ವಾಹನ ${p.vehicle}. ${p.reportBy} ರೊಳಗೆ ${p.hub} ತಲುಪಿ.` },
  IN_TRANSIT: {
    title: 'ದಾರಿಯಲ್ಲಿದೆ',
    render: (p) => `ಕನ್ಸೈನ್‌ಮೆಂಟ್ ${p.consignment} ${p.from} ರಿಂದ ವಾಹನ ${p.vehicle} ನಲ್ಲಿ ಹೊರಟಿದೆ. ${p.expectedBy} ರೊಳಗೆ ತಲುಪುವ ನಿರೀಕ್ಷೆ ಇದೆ.${p.trackUrl ? ` ಟ್ರ್ಯಾಕ್ ಮಾಡಿ: ${p.trackUrl}` : ''}`,
  },
  DELIVERED: { title: 'ಡೆಲಿವರಿ ಆಗಿದೆ', render: (p) => `ಡೆಲಿವರಿ ಆಗಿದೆ: ಆರ್ಡರ್ ${p.orderNo} (${p.from} ರಿಂದ ${p.to}), ಕನ್ಸೈನ್‌ಮೆಂಟ್ ${p.consignment}. ಡೆಲಿವರಿ ಪುರಾವೆ ನಿಮ್ಮ ಖಾತೆಯಲ್ಲಿ ಲಭ್ಯವಿದೆ.` },
  DOCUMENT_EXPIRING: {
    title: 'ದಾಖಲೆಯ ಅವಧಿ ಮುಗಿಯುತ್ತಿದೆ',
    render: (p) => `ಜ್ಞಾಪನೆ: ${p.subject} ಅವರ ${p.document} ${p.days} ದಿನಗಳಲ್ಲಿ ಅವಧಿ ಮುಗಿಯುತ್ತದೆ. ದಯವಿಟ್ಟು ನವೀಕರಿಸಿ ಹೊಸ ಪ್ರತಿಯನ್ನು ಕಳುಹಿಸಿ, ಇಲ್ಲದಿದ್ದರೆ ಟ್ರಿಪ್‌ಗಳನ್ನು ನೀಡಲಾಗುವುದಿಲ್ಲ.`,
  },
  DOCUMENT_EXPIRED: {
    title: 'ದಾಖಲೆಯ ಅವಧಿ ಮುಗಿದಿದೆ',
    render: (p) => `ಜ್ಞಾಪನೆ: ${p.subject} ಅವರ ${p.document} ಅವಧಿ ಮುಗಿದಿದೆ. ದಯವಿಟ್ಟು ನವೀಕರಿಸಿ ಹೊಸ ಪ್ರತಿಯನ್ನು ಕಳುಹಿಸಿ, ಇಲ್ಲದಿದ್ದರೆ ಟ್ರಿಪ್‌ಗಳನ್ನು ನೀಡಲಾಗುವುದಿಲ್ಲ.`,
  },
  NEW_OFFER: { title: 'ಹೊಸ ಆರ್ಡರ್', render: (p) => `ಹೊಸ ಆರ್ಡರ್: ${p.from} ರಿಂದ ${p.to}, ನಿಮ್ಮ ಗಳಿಕೆ ${p.earning}. ಸ್ವೀಕರಿಸಲು ಆ್ಯಪ್ ತೆರೆಯಿರಿ.` },
  PICKUP_CODE: { title: 'ಪಿಕಪ್ ಕೋಡ್', render: (p) => `ಟ್ರಿಪ್ ${p.tripNo} ಪಿಕಪ್ ಕೋಡ್: ${p.code}. ಸರಕನ್ನು ಹಸ್ತಾಂತರಿಸುವಾಗ ಮಾತ್ರ ಈ ಕೋಡ್ ಅನ್ನು ${p.vehicle} ಚಾಲಕರಿಗೆ ನೀಡಿ.` },
  TRIP_MESSAGE: { title: 'ನಿಮ್ಮ ಟ್ರಿಪ್ ಕುರಿತು ಸಂದೇಶ', render: (p) => `${p.from} (ಟ್ರಿಪ್ ${p.tripNo}): ${p.text}` },
  DELIVERY_RETURNING: { title: 'ಡೆಲಿವರಿ ಆಗಲಿಲ್ಲ', render: (p) => `ಆರ್ಡರ್ ${p.orderNo} ಡೆಲಿವರಿ ಆಗಲಿಲ್ಲ: ಸ್ವೀಕರಿಸುವವರು ಲಭ್ಯವಿರಲಿಲ್ಲ. ಸರಕನ್ನು ${p.pickupName} ಗೆ ಹಿಂತಿರುಗಿಸಲಾಗುತ್ತಿದೆ.${p.charge ? ` ಹಿಂತಿರುಗಿಸುವ ಶುಲ್ಕ: ${p.charge}.` : ''}` },
  DELIVERY_HELD: { title: 'ಡೆಲಿವರಿ ಆಗಲಿಲ್ಲ', render: (p) => `ಆರ್ಡರ್ ${p.orderNo} ಡೆಲಿವರಿ ಆಗಲಿಲ್ಲ: ಸ್ವೀಕರಿಸುವವರು ಲಭ್ಯವಿರಲಿಲ್ಲ. ಸರಕು ನಮ್ಮ ಬಳಿ ಸುರಕ್ಷಿತವಾಗಿದೆ; ಡೆಲಿವರಿ ಏರ್ಪಡಿಸಲು ನಾವು ನಿಮಗೆ ಕರೆ ಮಾಡುತ್ತೇವೆ.` },
  TRIP_CANCELLED: { title: 'ಟ್ರಿಪ್ ರದ್ದಾಗಿದೆ', render: (p) => `ಟ್ರಿಪ್ ${p.tripNo} ಅನ್ನು ಗ್ರಾಹಕರು ರದ್ದು ಮಾಡಿದ್ದಾರೆ. ಪಿಕಪ್‌ಗೆ ಹೋಗಬೇಡಿ.` },
  DROP_CHANGED: { title: 'ಡ್ರಾಪ್ ಬದಲಾಗಿದೆ', render: (p) => `ಟ್ರಿಪ್ ${p.tripNo}: ಡ್ರಾಪ್ ಅನ್ನು ${p.dropName}, ${p.dropAddress} ಗೆ ಬದಲಾಯಿಸಲಾಗಿದೆ. ಹೊಸ ಮಾರ್ಗಕ್ಕಾಗಿ ಆ್ಯಪ್ ತೆರೆಯಿರಿ.` },
  TICKET_RECEIVED: { title: 'ದೂರು ಸ್ವೀಕರಿಸಲಾಗಿದೆ', render: (p) => `ನಿಮ್ಮ ದೂರು ${p.ticketNo} ನಮಗೆ ತಲುಪಿದೆ. ${p.hours} ಗಂಟೆಗಳಲ್ಲಿ ಉತ್ತರಿಸುತ್ತೇವೆ ಮತ್ತು ${p.days} ದಿನಗಳಲ್ಲಿ ಪರಿಹರಿಸುತ್ತೇವೆ.` },
  TICKET_ACKNOWLEDGED: { title: 'ದೂರು ಪರಿಶೀಲನೆಯಲ್ಲಿದೆ', render: (p) => `ನಿಮ್ಮ ದೂರು ${p.ticketNo} ಅನ್ನು ಪರಿಶೀಲಿಸಲಾಗುತ್ತಿದೆ.` },
  TICKET_REPLY: { title: 'ನಿಮ್ಮ ದೂರಿಗೆ ಉತ್ತರ', render: (p) => `ನಿಮ್ಮ ದೂರು ${p.ticketNo} ಗೆ ಉತ್ತರ ಬಂದಿದೆ. ಓದಲು ಆ್ಯಪ್ ತೆರೆಯಿರಿ.` },
  TICKET_RESOLVED: { title: 'ದೂರು ಪರಿಹರಿಸಲಾಗಿದೆ', render: (p) => `ನಿಮ್ಮ ದೂರು ${p.ticketNo} ಪರಿಹರಿಸಲಾಗಿದೆ. ಏನು ಮಾಡಲಾಯಿತು ಎಂದು ಆ್ಯಪ್‌ನಲ್ಲಿ ನೋಡಿ; ತೃಪ್ತಿ ಇಲ್ಲದಿದ್ದರೆ ಅಲ್ಲೇ ಮತ್ತೆ ತೆರೆಯಿರಿ.` },
  TERMS_CHANGED: { title: 'ನಿಮ್ಮ ನಿಯಮಗಳು ಬದಲಾಗುತ್ತಿವೆ', render: (p) => `ನಿಮ್ಮ ಪಾಲುದಾರ ನಿಯಮಗಳು ${p.date} ರಂದು ಬದಲಾಗುತ್ತವೆ (ಆವೃತ್ತಿ ${p.version}). ಏನು ಬದಲಾಗುತ್ತದೆ ಎಂದು ಓದಲು ಆ್ಯಪ್ ತೆರೆಯಿರಿ.` },
  DEACTIVATION_NOTICE: { title: 'ನಿಮ್ಮ ಖಾತೆಯ ಕುರಿತು ಸೂಚನೆ', render: (p) => `ನಿಮ್ಮ ಪಾಲುದಾರ ಖಾತೆಯ ಕುರಿತು ಒಂದು ಸೂಚನೆ ಇದೆ, ${p.date} ರಿಂದ ಜಾರಿಗೆ ಬರುತ್ತದೆ. ಕಾರಣಗಳನ್ನು ಓದಲು ಮತ್ತು ಮೇಲ್ಮನವಿ ಸಲ್ಲಿಸಲು ಆ್ಯಪ್ ತೆರೆಯಿರಿ${p.contact ? `; ಸೈನ್ ಇನ್ ಆಗದಿದ್ದರೆ ${p.contact} ಗೆ ಕರೆ ಮಾಡಿ` : ''}.` },
  APPEAL_DECIDED: { title: 'ನಿಮ್ಮ ಮೇಲ್ಮನವಿ ನಿರ್ಧಾರವಾಗಿದೆ', render: () => 'ನಿಮ್ಮ ಮೇಲ್ಮನವಿಯ ಕುರಿತು ನಿರ್ಧಾರವಾಗಿದೆ. ನಿರ್ಧಾರ ಓದಲು ಆ್ಯಪ್ ತೆರೆಯಿರಿ.' },
  DELIVERY_WINDOW: { title: 'ಇಂದು ಡೆಲಿವರಿ', render: (p) => `${p.store} ನಿಂದ ನಿಮ್ಮ ಆರ್ಡರ್ ${p.orderNo} ಇಂದು ${p.window} ನಡುವೆ ತಲುಪುತ್ತದೆ. ಚಾಲಕರಿಗೆ ಸೂಚನೆ ನೀಡಿ ಅಥವಾ ಸ್ಲಾಟ್ ಬದಲಾಯಿಸಿ: ${p.trackUrl}` },
  DELIVERY_NEXT: { title: 'ಮುಂದಿನ ಸರದಿ ನಿಮ್ಮದು', render: (p) => `ಮುಂದಿನ ಸರದಿ ನಿಮ್ಮದು: ಆರ್ಡರ್ ${p.orderNo} ಹೊತ್ತ ಚಾಲಕರು ಸುಮಾರು ${p.minutes} ನಿಮಿಷಗಳಲ್ಲಿ ತಲುಪುತ್ತಾರೆ. ಟ್ರ್ಯಾಕ್ ಮಾಡಿ: ${p.trackUrl}` },
  DELIVERY_WINDOW_CHANGED: { title: 'ಡೆಲಿವರಿ ಸಮಯ ಬದಲಾಗಿದೆ', render: (p) => `${p.store} ನಿಂದ ನಿಮ್ಮ ಆರ್ಡರ್ ${p.orderNo} ಡೆಲಿವರಿಗೆ ಹೊಸ ಸಮಯ: ಇಂದು ${p.window} ನಡುವೆ. ಟ್ರ್ಯಾಕ್ ಮಾಡಿ ಅಥವಾ ಚಾಲಕರಿಗೆ ಸೂಚನೆ ನೀಡಿ: ${p.trackUrl}` },
  PICKUP_WINDOW: { title: 'ಇಂದು ಪಿಕಪ್', render: (p) => `${p.store} ಗಾಗಿ ಆರ್ಡರ್ ${p.orderNo} ಅನ್ನು ಇಂದು ${p.window} ನಡುವೆ ನಿಮ್ಮಿಂದ ಪಡೆಯುತ್ತೇವೆ. ಸಿದ್ಧವಾಗಿಡಿ; ಚಾಲಕರಿಗೆ ಸೂಚನೆ ನೀಡಿ: ${p.trackUrl}` },
  PICKUP_WINDOW_CHANGED: { title: 'ಪಿಕಪ್ ಸಮಯ ಬದಲಾಗಿದೆ', render: (p) => `${p.store} ಗಾಗಿ ಆರ್ಡರ್ ${p.orderNo} ಪಿಕಪ್‌ಗೆ ಹೊಸ ಸಮಯ: ಇಂದು ${p.window} ನಡುವೆ. ಟ್ರ್ಯಾಕ್ ಮಾಡಿ ಅಥವಾ ಚಾಲಕರಿಗೆ ಸೂಚನೆ ನೀಡಿ: ${p.trackUrl}` },
  PICKUP_NEXT: { title: 'ಮುಂದಿನ ಸರದಿ ನಿಮ್ಮದು', render: (p) => `ಮುಂದಿನ ಸರದಿ ನಿಮ್ಮದು: ಆರ್ಡರ್ ${p.orderNo} ಪಡೆಯಲು ಚಾಲಕರು ಸುಮಾರು ${p.minutes} ನಿಮಿಷಗಳಲ್ಲಿ ತಲುಪುತ್ತಾರೆ. ಟ್ರ್ಯಾಕ್ ಮಾಡಿ: ${p.trackUrl}` },
  DELIVERY_MISSED: { title: 'ನಿಮ್ಮನ್ನು ತಲುಪಲಾಗಲಿಲ್ಲ', render: (p) => `ಇಂದು ಆರ್ಡರ್ ${p.orderNo} ಡೆಲಿವರಿ ಆಗಲಿಲ್ಲ. ಸರಕು ನಮ್ಮ ಬಳಿ ಸುರಕ್ಷಿತವಾಗಿದೆ: ಡೆಲಿವರಿಗೆ ಬೇರೆ ಸ್ಲಾಟ್ ಇಲ್ಲಿ ಆಯ್ಕೆಮಾಡಿ: ${p.trackUrl}` },
};

export const LOCALES = { hi, kn } as const;

/** Document types (the `DocType` codes) as reminders name them, per language. */
export const DOCUMENT_NAMES: Record<'en' | 'hi' | 'kn', Record<string, string>> = {
  en: {
    RC: 'registration certificate', FITNESS: 'fitness certificate', PERMIT: 'permit', INSURANCE: 'insurance', PUC: 'PUC certificate',
    ROAD_TAX: 'road tax', DRIVING_LICENCE: 'driving licence', PAN: 'PAN card', AADHAAR: 'Aadhaar', GST_CERTIFICATE: 'GST certificate',
    AGREEMENT: 'agreement', TDS_DECLARATION: 'TDS declaration', OTHER: 'document',
  },
  hi: {
    RC: 'आरसी', FITNESS: 'फ़िटनेस सर्टिफ़िकेट', PERMIT: 'परमिट', INSURANCE: 'बीमा', PUC: 'पीयूसी सर्टिफ़िकेट',
    ROAD_TAX: 'रोड टैक्स', DRIVING_LICENCE: 'ड्राइविंग लाइसेंस', PAN: 'पैन कार्ड', AADHAAR: 'आधार', GST_CERTIFICATE: 'जीएसटी सर्टिफ़िकेट',
    AGREEMENT: 'अनुबंध', TDS_DECLARATION: 'टीडीएस घोषणा', OTHER: 'दस्तावेज़',
  },
  kn: {
    RC: 'ಆರ್‌ಸಿ', FITNESS: 'ಫಿಟ್‌ನೆಸ್ ಪ್ರಮಾಣಪತ್ರ', PERMIT: 'ಪರ್ಮಿಟ್', INSURANCE: 'ವಿಮೆ', PUC: 'ಪಿಯುಸಿ ಪ್ರಮಾಣಪತ್ರ',
    ROAD_TAX: 'ರಸ್ತೆ ತೆರಿಗೆ', DRIVING_LICENCE: 'ಚಾಲನಾ ಪರವಾನಗಿ', PAN: 'ಪ್ಯಾನ್ ಕಾರ್ಡ್', AADHAAR: 'ಆಧಾರ್', GST_CERTIFICATE: 'ಜಿಎಸ್‌ಟಿ ಪ್ರಮಾಣಪತ್ರ',
    AGREEMENT: 'ಒಪ್ಪಂದ', TDS_DECLARATION: 'ಟಿಡಿಎಸ್ ಘೋಷಣೆ', OTHER: 'ದಾಖಲೆ',
  },
};
