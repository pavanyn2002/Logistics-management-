import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { LANGUAGE_LABELS, fmtDate, fmtDateTime, toDateInput } from '../lib/format';
import { type DriverTermsVersion, TERMS_NOTICE_DAYS, TERMS_VERSION, earliestTermsStart, lengthError, termsPhase, termsStartError } from '../lib/gig';
import { can } from '../lib/perm';
import type { AppSettings } from '../lib/types';
import { Badge, Button, Card, Notice, PageHeader, QueryView, Table, TextAreaField, TextField, errs, useAction, useForm } from '../ui';
import { ReviewDialog } from './ReviewDialog';

const LANGS = ['en', 'hi', 'kn'] as const;
const PHASE = { CURRENT: ['ACTIVE', 'In force'], UPCOMING: ['PENDING', 'Next'], SCHEDULED: ['PENDING', 'Later'], PAST: ['CLOSED', 'Past'] } as const;

interface TermsForm {
  version: string;
  effectiveFrom: string;
  changeSummary: string;
  en: string;
  hi: string;
  kn: string;
}

/** A date input value to local midnight of that day. */
const startOfDay = (value: string): Date | null => (value ? new Date(`${value}T00:00:00`) : null);

/** When the chosen day starts the terms: its midnight, or now for a first version starting today. */
function startFor(value: string, isFirst: boolean, now: Date): Date | null {
  return isFirst && value === toDateInput(now) ? now : startOfDay(value);
}

/** The first day whose midnight is late enough; a first version may start today. */
function earliestDay(now: Date, isFirst: boolean, noticeDays: number): string {
  if (isFirst) return toDateInput(now);
  const earliest = earliestTermsStart(now, isFirst, noticeDays);
  const day = new Date(earliest.getFullYear(), earliest.getMonth(), earliest.getDate());
  return toDateInput(day < earliest ? new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1) : day);
}

function PublishTerms({ published, noticeDays }: { published: DriverTermsVersion[]; noticeDays: number }) {
  const now = new Date();
  const isFirst = published.length === 0;
  const blank: TermsForm = { version: '', effectiveFrom: earliestDay(now, isFirst, noticeDays), changeSummary: '', en: '', hi: '', kn: '' };
  const [review, setReview] = useState<TermsForm | null>(null);
  const form = useForm<TermsForm>(blank, (v) =>
    errs<TermsForm>({
      version: !TERMS_VERSION.test(v.version.trim()) ? 'A version is like v2 or v2.1' : published.some((p) => p.version === v.version.trim()) && 'This version is already published',
      effectiveFrom: termsStartError(startFor(v.effectiveFrom, isFirst, new Date()), new Date(), published, noticeDays),
      changeSummary: lengthError(v.changeSummary, 5, 500, 'The summary'),
      en: lengthError(v.en, 50, 20_000, 'The English text'),
      hi: lengthError(v.hi, 50, 20_000, 'The Hindi text'),
      kn: lengthError(v.kn, 50, 20_000, 'The Kannada text'),
    }),
  );
  const publish = useAction(
    (v: TermsForm) =>
      api.post<DriverTermsVersion>('/driver-terms', {
        version: v.version.trim(), effectiveFrom: startFor(v.effectiveFrom, isFirst, new Date())?.toISOString(), changeSummary: v.changeSummary.trim(),
        text: { en: v.en.trim(), hi: v.hi.trim(), kn: v.kn.trim() },
      }),
    { success: (t) => `Terms ${t.version} published; every active driver is being told`, onSuccess: () => { setReview(null); form.reset(blank); } },
  );
  const v = form.values;
  return (
    <Card title="Publish a new version">
      <form noValidate onSubmit={form.submit((values) => { publish.reset(); setReview(values); })}>
        <Notice>
          {isFirst
            ? 'This is the first version: it may start today (at once) or on a later day.'
            : `A change takes effect at least ${noticeDays} days after it is published (the earliest date is ${fmtDate(startOfDay(earliestDay(now, false, noticeDays))?.toISOString())}), so every driver has notice. Drivers are told as soon as it is published.`}
        </Notice>
        <div className="form-grid form-grid-3">
          <TextField label="Version" required value={v.version} onChange={(e) => form.set('version', e.target.value)} error={form.errors.version} maxLength={8} hint="e.g. v2 or v2.1" />
          <TextField label="Takes effect on" required type="date" min={earliestDay(now, isFirst, noticeDays)} value={v.effectiveFrom} onChange={(e) => form.set('effectiveFrom', e.target.value)} error={form.errors.effectiveFrom} hint="From midnight, local time" />
          <TextField label="What changed" required value={v.changeSummary} onChange={(e) => form.set('changeSummary', e.target.value)} error={form.errors.changeSummary} maxLength={500} hint="Shown to drivers above the text" />
        </div>
        {LANGS.map((l) => (
          <TextAreaField key={l} label={`Terms text: ${LANGUAGE_LABELS[l]}`} required rows={6} maxLength={20_000} value={v[l]} onChange={(e) => form.set(l, e.target.value)} error={form.errors[l]} hint={`50 to 20,000 characters (${v[l].trim().length} so far)`} />
        ))}
        <Button type="submit" className="btn btn-primary">
          Review and publish…
        </Button>
      </form>
      {review && (
        <ReviewDialog
          title={`Publish driver terms ${review.version.trim()}?`}
          confirmLabel="Publish"
          pending={publish.pending}
          error={publish.error}
          onConfirm={() => publish.run(review)}
          onClose={() => setReview(null)}
        >
          <p>
            Takes effect on <strong>{fmtDate(startOfDay(review.effectiveFrom)?.toISOString())}</strong>. A published version cannot be changed or removed; every active driver is notified now and asked to accept it.
          </p>
          <p className="small">{review.changeSummary.trim()}</p>
        </ReviewDialog>
      )}
    </Card>
  );
}

function TermsTable({ versions }: { versions: DriverTermsVersion[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Table>
      <thead>
        <tr>
          <th>Version</th>
          <th>Takes effect</th>
          <th>What changed</th>
          <th className="num">Accepted by</th>
          <th>Published</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {versions.flatMap((t) => {
          const [code, text] = PHASE[termsPhase(t, versions)];
          const row = (
            <tr key={t.id}>
              <td>
                <strong>{t.version}</strong> <Badge code={code} text={text} />
              </td>
              <td>{fmtDateTime(t.effectiveFrom)}</td>
              <td>{t.changeSummary}</td>
              <td className="num">{t.acceptedBy.toLocaleString('en-IN')} driver{t.acceptedBy === 1 ? '' : 's'}</td>
              <td>{fmtDate(t.publishedAt)}</td>
              <td>
                <button type="button" className="btn btn-small" aria-expanded={open === t.id} onClick={() => setOpen(open === t.id ? null : t.id)}>
                  {open === t.id ? 'Hide text' : 'Read text'}
                </button>
              </td>
            </tr>
          );
          if (open !== t.id) return [row];
          return [
            row,
            <tr key={`${t.id}-text`}>
              <td colSpan={6}>
                {LANGS.map((l) => (
                  <details key={l} open={l === 'en'}>
                    <summary>{LANGUAGE_LABELS[l]}</summary>
                    <div className="consent-text">{t.text[l]}</div>
                  </details>
                ))}
              </td>
            </tr>,
          ];
        })}
      </tbody>
    </Table>
  );
}

export function DriverTerms() {
  const user = useUser();
  const query = useQuery({ queryKey: ['driver-terms'], queryFn: () => api.get<DriverTermsVersion[]>('/driver-terms') });
  // The notice period is a setting (`gig.termsNoticeDays`, L46); the API checks it again on publishing.
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<AppSettings>('/settings') });
  const noticeDays = typeof settings.data?.gig?.termsNoticeDays === 'number' ? settings.data.gig.termsNoticeDays : TERMS_NOTICE_DAYS;
  return (
    <>
      <PageHeader title="Driver terms" sub="The terms platform drivers work under, in each screen language, and how many drivers have accepted each version." />
      <div className="stack">
        <Card title="Versions">
          <QueryView query={query} empty="No terms published yet. Drivers are asked to accept the terms once the first version is published.">
            {(versions) => <TermsTable versions={versions} />}
          </QueryView>
        </Card>
        {can(user.role, 'driverTerms.publish') && query.isSuccess && !settings.isPending && <PublishTerms key={noticeDays} published={query.data} noticeDays={noticeDays} />}
      </div>
    </>
  );
}
