import { useAuth, useUser } from '../auth';
import { useLang, type Key } from '../lib/i18n';

export function DriverAccount() {
  const user = useUser();
  const { signOut } = useAuth();
  const { t, lang, setLang } = useLang();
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
          <button type="button" className={lang === 'en' ? 'btn btn-big btn-primary' : 'btn btn-big'} aria-pressed={lang === 'en'} onClick={() => setLang('en')}>
            English
          </button>
          <button type="button" className={lang === 'hi' ? 'btn btn-big btn-primary' : 'btn btn-big'} aria-pressed={lang === 'hi'} onClick={() => setLang('hi')}>
            हिन्दी
          </button>
        </div>
      </section>
      <button type="button" className="btn btn-big btn-block" onClick={() => void signOut()}>
        {t('logout')}
      </button>
    </div>
  );
}
