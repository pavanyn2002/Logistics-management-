import { useAuth, useUser } from '../auth';
import { LANGS, LANG_NAMES, useLang, type Key } from '../lib/i18n';
import { useChooseLanguage } from './language';

export function DriverAccount() {
  const user = useUser();
  const { signOut } = useAuth();
  const { t, lang } = useLang();
  const choose = useChooseLanguage();
  return (
    <div className="dstack">
      <h1 className="dh1">{t('navAccount')}</h1>
      <section className="dcard">
        <dl className="kv">
          <div>
            <dt>{t('signedInAs')}</dt>
            <dd>{user.name}</dd>
          </div>
          <div>
            <dt>{t('phone')}</dt>
            <dd>{user.phone ?? '—'}</dd>
          </div>
          <div>
            <dt>{t('status')}</dt>
            <dd>{t(`role_${user.role}` as Key)}</dd>
          </div>
        </dl>
      </section>
      <section className="dcard">
        <h2 className="dh2">{t('language')}</h2>
        <div className="lang-choice" role="group" aria-label={t('language')}>
          {LANGS.map((l) => (
            <button key={l} type="button" lang={l} className={lang === l ? 'btn btn-big btn-primary' : 'btn btn-big'} aria-pressed={lang === l} onClick={() => choose(l)} data-testid={`lang-${l}`}>
              {LANG_NAMES[l]}
            </button>
          ))}
        </div>
      </section>
      <button type="button" className="btn btn-big btn-block" onClick={() => void signOut()}>
        {t('logout')}
      </button>
    </div>
  );
}
