import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { mapsUrl } from '../lib/format';
import { formatLatLng, inIndia, isShortMapLink, parseLocation, type LatLng } from './location';
import { PLACE_SEARCH_PAUSE_MS, REVERSE_PAUSE_MS, type Place, placeLine, placeQuery } from './places';
import { useBookT } from './strings';

const GPS_TIMEOUT_MS = 15_000;

/** Whether the operator has a maps provider switched on, so addresses can be searched (task L17). */
function usePlaceSearch() {
  const q = useQuery({ queryKey: ['booking-places-available'], queryFn: () => api.get<{ search: boolean }>('/booking/places/available'), staleTime: 5 * 60_000, retry: false });
  return q.data?.search ?? false;
}

/** The address at a point, or null when the provider has none or cannot be reached (the customer types it). */
async function addressAt(p: LatLng): Promise<Place | null> {
  try {
    return await api.get<Place | null>('/booking/places/reverse', { lat: String(p.lat), lng: String(p.lng) });
  } catch {
    return null;
  }
}

/**
 * One end of the trip (task L10, L17): an address searched with the operator's maps provider, the phone's position, or
 * a pasted map link or coordinates. `onPlace` receives the address and PIN code found, for the fields that need them,
 * and null whenever the point changes without one (what was found for the old point no longer holds).
 */
export function LocationField({
  label, value, onChange, onPlace, near, error, testId,
}: { label: string; value: LatLng | null; onChange: (p: LatLng | null) => void; onPlace?: (p: Place | null) => void; near?: LatLng | null; error?: string; testId: string }) {
  const { t } = useBookT();
  const searchable = usePlaceSearch();
  const [text, setText] = useState('');
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<Place[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  // Counts point changes: an address that comes back for an older point is dropped.
  const lookup = useRef(0);
  const lookupTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onPlaceRef = useRef(onPlace);
  useEffect(() => {
    onPlaceRef.current = onPlace;
  }, [onPlace]);
  useEffect(
    () => () => {
      lookup.current += 1;
      if (lookupTimer.current) clearTimeout(lookupTimer.current);
    },
    [],
  );

  useEffect(() => {
    const params = searchable ? placeQuery(typed, near ?? value) : null;
    if (!params) {
      setFound(null);
      setSearching(false);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      setSearching(true);
      api
        .get<Place[]>('/booking/places', params)
        .then((rows) => live && setFound(rows))
        .catch(() => live && (setFound(null), setNote(t('placesUnavailable'))))
        .finally(() => live && setSearching(false));
    }, PLACE_SEARCH_PAUSE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
      setSearching(false);
    };
    // `value` and `near` only order the answers: a new point must not search again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed, searchable]);

  /** A new point (or none): what was found for the old one is let go, and the address here is looked up after a pause. */
  function pointSet(p: LatLng | null, pauseMs: number) {
    const n = ++lookup.current;
    if (lookupTimer.current) clearTimeout(lookupTimer.current);
    onChange(p);
    onPlace?.(null);
    if (!p || !searchable || !onPlace) return;
    lookupTimer.current = setTimeout(() => {
      void addressAt(p).then((place) => {
        if (place && n === lookup.current) onPlaceRef.current?.(place);
      });
    }, pauseMs);
  }

  function choose(p: Place) {
    lookup.current += 1;
    if (lookupTimer.current) clearTimeout(lookupTimer.current);
    setTyped('');
    setFound(null);
    setText(formatLatLng(p));
    onChange({ lat: p.lat, lng: p.lng });
    onPlace?.(p);
  }

  function paste(raw: string) {
    setText(raw);
    const p = parseLocation(raw);
    if (p) pointSet(p, REVERSE_PAUSE_MS);
    else if (value) pointSet(null, 0);
    setNote(!p && raw.trim() && isShortMapLink(raw) ? t('shortLinkHint') : null);
  }

  function locate() {
    if (!('geolocation' in navigator)) return setNote(t('locationDenied'));
    setLocating(true);
    setNote(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const p = { lat: Math.round(pos.coords.latitude * 1e6) / 1e6, lng: Math.round(pos.coords.longitude * 1e6) / 1e6 };
        if (!inIndia(p)) return setNote(t('err_NOT_SERVICEABLE'));
        setText(formatLatLng(p));
        pointSet(p, 0);
      },
      () => {
        setLocating(false);
        setNote(t('locationDenied'));
      },
      { enableHighAccuracy: true, timeout: GPS_TIMEOUT_MS, maximumAge: 60_000 },
    );
  }

  return (
    <fieldset className={error ? 'fieldset field-invalid' : 'fieldset'} data-testid={testId}>
      <legend>{label}</legend>
      {searchable && (
        <div className="field">
          <label className="field-label" htmlFor={`${testId}-search`}>
            {t('searchAddress')}
          </label>
          <input
            id={`${testId}-search`}
            className="input"
            type="search"
            autoComplete="off"
            value={typed}
            maxLength={120}
            onChange={(e) => {
              setTyped(e.target.value);
              setNote(null);
            }}
            placeholder={t('searchAddressHint')}
            data-testid={`${testId}-search`}
          />
          {searching && <span className="hint">{t('searching')}</span>}
          {found && (
            <ul className="book-places" data-testid={`${testId}-places`}>
              {found.length === 0 && <li className="muted">{t('noPlaces')}</li>}
              {found.map((p) => {
                const line = placeLine(p);
                return (
                  <li key={`${p.lat},${p.lng},${p.name}`}>
                    <button type="button" className="book-place" onClick={() => choose(p)}>
                      <strong>{line.title}</strong>
                      {line.detail && <span className="muted small">{line.detail}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      <button type="button" className="btn btn-block" onClick={locate} disabled={locating}>
        {locating ? t('locating') : t('useMyLocation')}
      </button>
      <label className="field">
        <span className="field-label">{t('pasteLocation')}</span>
        <input className="input" value={text} onChange={(e) => paste(e.target.value)} placeholder="12.9716, 77.5946" data-testid={`${testId}-input`} />
        <span className="hint">{t('pasteHint')}</span>
      </label>
      {value && (
        <p className="book-point" data-testid={`${testId}-set`}>
          ✓ {t('pointSet')}: <span className="mono">{formatLatLng(value)}</span> ·{' '}
          <a href={mapsUrl(value.lat, value.lng)} target="_blank" rel="noopener noreferrer">
            {t('openMap')}
          </a>
        </p>
      )}
      {note && <p className="muted">{note}</p>}
      {error && <p className="field-error">{error}</p>}
    </fieldset>
  );
}
