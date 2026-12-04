import { useCallback, useEffect, useState } from 'react';
import { ScrollView, Text } from 'react-native';
import { ApiClient, errorMessage } from '../lib/api';
import { rupees, useApp } from '../state';
import { Button, Card, Field, Note, s, Screen } from '../ui';

/**
 * The driver's rights under the Karnataka gig-worker Act (task L24) in the app (task L12): payouts with every
 * deduction's reason, grievances to the dispute committee, the terms and how automated decisions are made, and
 * deactivation notices with the appeal.
 */
type Line = { kind: string; amountPaise: number; reason: string };
interface Payout { tripNo: string; dueBy: string; late: boolean; hirePaise: number; additions: Line[]; deductions: Line[]; tdsPaise: number | null; netPayablePaise: number | null; status: string; paidAt: string | null }
interface Contact { support: { name: string; phone: string | null; email: string | null } | null; disputeCommittee: string | null; board: string | null }
interface Grievance { id: string; ticketNo: string; category: string; subject: string; status: string; resolveDueAt: string }
interface TermsVersion { version: string; effectiveFrom: string; changeSummary: string; text: string; accepted: boolean }
interface Notice { id: string; groundText: string; reasons: string; status: string; effectiveAt: string; canAppeal: boolean; appealDecision: string | null; appealNote: string | null }

const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN');

function useLoad<T>(fn: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    fn().then((d) => { setData(d); setError(null); }).catch((e: unknown) => setError(errorMessage(e)));
  }, [fn]);
  useEffect(reload, [reload]);
  return { data, error, reload };
}

function ContactCard({ contact }: { contact: Contact | undefined }) {
  const { t } = useApp();
  if (!contact) return null;
  return (
    <Card>
      <Text style={s.strong}>{t('help.contact')}</Text>
      {contact.support ? <Text style={s.text}>{[contact.support.name, contact.support.phone, contact.support.email].filter(Boolean).join(' · ')}</Text> : null}
      {contact.disputeCommittee ? <Text style={s.muted}>{contact.disputeCommittee}</Text> : null}
      {contact.board ? <Text style={s.muted}>{contact.board}</Text> : null}
    </Card>
  );
}

export function PayoutsScreen({ api }: { api: ApiClient }) {
  const { t, back } = useApp();
  const fetchPayouts = useCallback(() => api.get<{ items: Payout[] }>('/partner/payouts'), [api]);
  const { data, error } = useLoad(fetchPayouts);
  return (
    <Screen title={t('pay.title')} onBack={back}>
      <ScrollView contentContainerStyle={{ gap: 12, paddingBottom: 32 }}>
        <Note text={error} kind="error" />
        {data?.items.map((p) => (
          <Card key={p.tripNo}>
            <Text style={s.strong}>{p.tripNo} · {p.paidAt ? t('pay.paid') : t('pay.pending')}</Text>
            <Text style={[s.muted, p.late && { color: '#c62828' }]}>{p.paidAt ? day(p.paidAt) : day(p.dueBy)}</Text>
            <Text style={s.text}>{rupees(p.hirePaise)}</Text>
            {p.additions.map((l, i) => <Text key={`a${i}`} style={s.text}>+ {rupees(l.amountPaise)} · {l.reason}</Text>)}
            {p.deductions.map((l, i) => <Text key={`d${i}`} style={s.text}>− {rupees(l.amountPaise)} · {l.reason}</Text>)}
            {p.tdsPaise ? <Text style={s.text}>− {rupees(p.tdsPaise)} · TDS</Text> : null}
            {p.netPayablePaise !== null ? <Text style={s.strong}>= {rupees(p.netPayablePaise)}</Text> : null}
          </Card>
        ))}
      </ScrollView>
    </Screen>
  );
}

const CATEGORIES = ['PAYMENT', 'DEACTIVATION', 'ALLOCATION', 'CONDUCT', 'SAFETY', 'OTHER'] as const;

export function HelpScreen({ api }: { api: ApiClient }) {
  const { t, back } = useApp();
  const fetchTickets = useCallback(() => api.get<{ items: Grievance[]; contact: Contact }>('/partner/tickets'), [api]);
  const { data, error, reload } = useLoad(fetchTickets);
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('PAYMENT');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function handleSend() {
    setBusy(true);
    setNote(null);
    try {
      await api.post('/partner/tickets', { category, description: text.trim() });
      setText('');
      reload();
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen title={t('help.title')} onBack={back}>
      <ScrollView contentContainerStyle={{ gap: 12, paddingBottom: 32 }}>
        <Note text={error ?? note} kind="error" />
        <Card>
          <Text style={s.strong}>{t('help.new')}</Text>
          {CATEGORIES.map((c) => <Button key={c} kind={c === category ? 'primary' : 'secondary'} label={t(`cat.${c}`)} onPress={() => setCategory(c)} />)}
          <Field label={t('help.new')} multiline value={text} onChangeText={setText} />
          <Button label={t('pod.submit')} onPress={handleSend} busy={busy} disabled={text.trim().length < 10} />
        </Card>
        {data?.items.map((g) => (
          <Card key={g.id}>
            <Text style={s.strong}>{g.ticketNo} · {g.status}</Text>
            <Text style={s.text}>{g.subject}</Text>
            <Text style={s.muted}>{day(g.resolveDueAt)}</Text>
          </Card>
        ))}
        <ContactCard contact={data?.contact} />
      </ScrollView>
    </Screen>
  );
}

export function TermsScreen({ api }: { api: ApiClient }) {
  const { t, back, lang } = useApp();
  const fetchAll = useCallback(async () => {
    const [terms, notices, explainer] = await Promise.all([
      api.get<{ current: TermsVersion | null; upcoming: TermsVersion | null }>('/partner/terms', { lang }),
      api.get<{ items: Notice[]; contact: Contact }>('/partner/deactivations', { lang }),
      api.get<{ sections: { topic: string; text: string }[] }>('/public/partner-explainer', { lang }),
    ]);
    return { terms, notices, explainer };
  }, [api, lang]);
  const { data, error, reload } = useLoad(fetchAll);
  const [appeal, setAppeal] = useState('');
  const [note, setNote] = useState<string | null>(null);

  async function act(fn: () => Promise<unknown>) {
    setNote(null);
    try {
      await fn();
      reload();
    } catch (e) {
      setNote(errorMessage(e));
    }
  }

  const version = (v: TermsVersion | null, upcoming: boolean) => v && (
    <Card key={v.version}>
      <Text style={s.strong}>{upcoming ? t('terms.upcoming', { date: day(v.effectiveFrom) }) : `${t('terms.title')} (${v.version})`}</Text>
      {upcoming ? <Text style={s.muted}>{v.changeSummary}</Text> : null}
      <Text style={s.text}>{v.text}</Text>
      {!v.accepted ? <Button label={t('terms.accept')} onPress={() => act(() => api.post('/partner/terms/accept', { version: v.version, language: lang }))} /> : <Text style={s.muted}>✓</Text>}
    </Card>
  );

  return (
    <Screen title={t('terms.title')} onBack={back}>
      <ScrollView contentContainerStyle={{ gap: 12, paddingBottom: 32 }}>
        <Note text={error ?? note} kind="error" />
        {data?.notices.items.filter((n) => n.status === 'NOTICE' || n.status === 'IN_EFFECT').map((n) => (
          <Card key={n.id}>
            <Text style={[s.strong, { color: '#c62828' }]}>{t(n.status === 'IN_EFFECT' ? 'deactivation.inEffect' : 'deactivation.notice', { date: day(n.effectiveAt) })}</Text>
            <Text style={s.text}>{n.groundText}</Text>
            <Text style={s.muted}>{n.reasons}</Text>
            {n.appealDecision ? <Text style={s.text}>{n.appealDecision}: {n.appealNote}</Text> : null}
            {n.canAppeal ? (
              <>
                <Field label={t('deactivation.appeal')} multiline value={appeal} onChangeText={setAppeal} />
                <Button label={t('deactivation.appeal')} disabled={appeal.trim().length < 10} onPress={() => act(async () => { await api.post(`/partner/deactivations/${n.id}/appeal`, { text: appeal.trim() }); setAppeal(''); })} />
              </>
            ) : null}
          </Card>
        ))}
        {version(data?.terms.current ?? null, false)}
        {version(data?.terms.upcoming ?? null, true)}
        <Card>
          <Text style={s.strong}>{t('terms.explainer')}</Text>
          {data?.explainer.sections.map((x) => <Text key={x.topic} style={s.text}>{x.text}</Text>)}
        </Card>
        <ContactCard contact={data?.notices.contact} />
      </ScrollView>
    </Screen>
  );
}
