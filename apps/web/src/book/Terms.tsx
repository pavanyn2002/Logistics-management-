import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import type { ConsentText } from '../lib/format';
import { Modal } from '../ui';
import { useBookT } from './strings';
import type { BookingTerms } from './types';

/** The current terms and privacy notice in the customer's language (the consent text `BOOKING_TERMS`). */
export function useBookingTerms() {
  const { lang } = useBookT();
  return useQuery({
    queryKey: ['booking-consent-text', lang],
    queryFn: () => api.get<ConsentText>('/public/consent-texts/BOOKING_TERMS', { lang }),
    staleTime: 10 * 60_000,
  });
}

/** The fees, liability and goods list the customer sees before booking (PRD BKG-10 to BKG-12). */
export function useBookingRules() {
  const { lang } = useBookT();
  return useQuery({ queryKey: ['booking-terms', lang], queryFn: () => api.get<BookingTerms>('/public/booking-terms', { lang }), staleTime: 5 * 60_000 });
}

export function TermsModal({ onClose }: { onClose: () => void }) {
  const { t } = useBookT();
  const terms = useBookingTerms();
  return (
    <Modal title={terms.data?.title ?? t('termsLink')} onClose={onClose}>
      {terms.isPending && <p>{t('loading')}</p>}
      {terms.isError && <p className="text-error">{errorMessage(terms.error)}</p>}
      {terms.data && <div className="book-terms-text">{terms.data.text}</div>}
      <button type="button" className="btn btn-big btn-block" onClick={onClose}>
        {t('close')}
      </button>
    </Modal>
  );
}
