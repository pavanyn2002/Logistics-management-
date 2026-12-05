import { ApiError } from '../lib/api';
import { useLang, type Key } from '../lib/i18n';
import { en } from '../lib/i18n/en';
import { ErrorBanner } from '../ui';

/** The driver's own words for a refusal the server explains in English (L21); null for anything else. */
export function useDriverError() {
  const { t } = useLang();
  return (err: unknown): string | null => {
    if (!(err instanceof ApiError)) return null;
    const key = `err_${err.code}`;
    if (!Object.hasOwn(en, key)) return null;
    const d = err.details as { attemptsLeft?: number; orderNo?: string; missing?: string[] } | undefined;
    const left = typeof d?.attemptsLeft === 'number' ? ` ${t('attemptsLeft').replace('{n}', String(d.attemptsLeft))}` : '';
    // Which order a wrong parcel is for (on this route), and which parcels are not scanned (L31).
    const which = d?.orderNo ? ` (${d.orderNo})` : d?.missing?.length ? ` ${d.missing.join(', ')}` : '';
    return `${t(key as Key)}${left}${which}`;
  };
}

export function DriverError({ error }: { error: unknown }) {
  const own = useDriverError()(error);
  if (!error) return null;
  if (!own) return <ErrorBanner error={error} />;
  return (
    <div className="banner banner-error" role="alert" data-testid="driver-error">
      <div>{own}</div>
    </div>
  );
}

