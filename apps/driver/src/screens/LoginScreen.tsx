import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { LANGUAGES, Language } from '../i18n/strings';
import { ApiClient, errorMessage, User } from '../lib/api';
import { Button, Field, Note, s, Screen } from '../ui';
import { useApp } from '../state';

/** Roles that drive: an owner-driver signs in with the supplier role, an agency's driver with the driver role. */
export const DRIVING_ROLES = ['DRIVER', 'SUPPLIER'];
const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', hi: 'हिन्दी', kn: 'ಕನ್ನಡ' };

export function LoginScreen({ api, onSignedIn }: { api: ApiClient; onSignedIn: (u: User) => void }) {
  const { t, lang, setLang } = useApp();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);

  const digits = phone.replace(/\D/g, '');
  const validPhone = digits.length === 10;

  async function handleSend() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.requestOtp(digits, lang);
      setSent(true);
      setDevCode(r.devCode ?? null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify() {
    setBusy(true);
    setError(null);
    try {
      const user = await api.verifyOtp(digits, code.trim());
      if (!DRIVING_ROLES.includes(user.role)) {
        await api.logout();
        setError(t('login.notDriver'));
        return;
      }
      onSignedIn(user);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen title={t('login.title')}>
      <View style={s.row}>
        {LANGUAGES.map((l) => (
          <Pressable key={l} accessibilityRole="button" accessibilityState={{ selected: l === lang }} onPress={() => setLang(l)} style={{ padding: 8 }}>
            <Text style={[s.text, l === lang && { fontWeight: '700', textDecorationLine: 'underline' }]}>{LANGUAGE_NAMES[l]}</Text>
          </Pressable>
        ))}
      </View>
      {!sent ? (
        <>
          <Field label={t('login.phone')} keyboardType="phone-pad" autoComplete="tel" value={phone} onChangeText={setPhone} maxLength={14} />
          <Button label={t('login.sendCode')} onPress={handleSend} busy={busy} disabled={!validPhone} />
        </>
      ) : (
        <>
          <Field label={t('login.code')} keyboardType="number-pad" autoComplete="one-time-code" value={code} onChangeText={setCode} maxLength={6} />
          {devCode ? <Note text={`Code (test install): ${devCode}`} /> : null}
          <Button label={t('login.verify')} onPress={handleVerify} busy={busy} disabled={!/^\d{6}$/.test(code.trim())} />
          <Button kind="secondary" label={t('login.change')} onPress={() => { setSent(false); setCode(''); }} />
        </>
      )}
      <Note text={error} kind="error" />
    </Screen>
  );
}
