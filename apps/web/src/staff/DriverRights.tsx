import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { DEACTIVATION_GROUNDS, DEACTIVATION_GROUND_CODES, type Deactivation, eshramError, groundText, isImmediate, reasonsError, stateWorkerIdError } from '../lib/gig';
import { can } from '../lib/perm';
import type { Page, Party } from '../lib/types';
import { Button, Card, ErrorBanner, Info, Notice, QueryView, SelectField, TextAreaField, TextField, errs, useAction, useForm } from '../ui';
import { DeactivationsTable } from './Deactivations';
import { ReviewDialog } from './ReviewDialog';

interface NoticeForm {
  ground: string;
  reasons: string;
}

function IssueNotice({ party }: { party: Party }) {
  const blank: NoticeForm = { ground: '', reasons: '' };
  const [review, setReview] = useState<NoticeForm | null>(null);
  const form = useForm<NoticeForm>(blank, (v) => errs<NoticeForm>({ ground: !v.ground && 'Choose a ground', reasons: reasonsError(v.reasons) }));
  const issue = useAction((v: NoticeForm) => api.post<Deactivation>(`/parties/${party.id}/deactivations`, { ground: v.ground, reasons: v.reasons.trim() }), {
    success: (d) => (d.immediate ? `${party.name} is suspended and has been told` : `Notice given to ${party.name}`),
    onSuccess: () => {
      setReview(null);
      form.reset(blank);
    },
  });
  const immediate = isImmediate(form.values.ground);
  return (
    <form noValidate onSubmit={form.submit((v) => { issue.reset(); setReview(v); })} className="subform">
      <h3>Issue a deactivation notice</h3>
      <SelectField
        label="Ground"
        required
        placeholder="Choose a listed ground…"
        options={DEACTIVATION_GROUND_CODES.map((g) => ({ value: g, label: DEACTIVATION_GROUNDS[g].text }))}
        value={form.values.ground}
        onChange={(e) => form.set('ground', e.target.value)}
        error={form.errors.ground}
      />
      {form.values.ground &&
        (immediate ? (
          <Notice tone="error">
            <strong>Suspends the driver at once.</strong> Harm to people is the only ground that takes effect immediately: they are logged out and cannot be given work until the notice is withdrawn or reversed on appeal.
          </Notice>
        ) : (
          <Notice>The driver keeps working through the notice period (the gig notice setting, 14 days by default as the Act requires) and may appeal; the deactivation takes effect only after that.</Notice>
        ))}
      <TextAreaField
        label="Written reasons (sent to the driver)"
        required
        rows={4}
        maxLength={3000}
        value={form.values.reasons}
        onChange={(e) => form.set('reasons', e.target.value)}
        error={form.errors.reasons}
        hint={`What happened, when, and what it was checked against. 20 to 3000 characters (${form.values.reasons.trim().length} so far).`}
      />
      <Button type="submit" className={immediate ? 'btn btn-danger' : 'btn btn-primary'}>
        Review notice…
      </Button>
      {review && (
        <ReviewDialog
          title={isImmediate(review.ground) ? `Suspend ${party.name} now?` : `Give ${party.name} notice?`}
          confirmLabel={isImmediate(review.ground) ? 'Suspend now' : 'Issue notice'}
          danger
          pending={issue.pending}
          error={issue.error}
          onConfirm={() => issue.run(review)}
          onClose={() => setReview(null)}
        >
          <p>
            <strong>{groundText(review.ground)}</strong>
          </p>
          <p className="small">{review.reasons.trim()}</p>
          <p>{isImmediate(review.ground) ? 'The driver is suspended at once and told by SMS and in the app.' : 'The driver is told by SMS and in the app, with the date it takes effect.'}</p>
        </ReviewDialog>
      )}
    </form>
  );
}

/** Notices for a driver, and issuing one (PRD GIG-2, s.14). Shown on a driver's party page. */
export function DriverDeactivations({ party }: { party: Party }) {
  const user = useUser();
  const canManage = can(user.role, 'deactivation.manage');
  const query = useQuery({
    queryKey: ['deactivations', 'party', party.id],
    queryFn: () => api.get<Page<Deactivation>>('/deactivations', { partyId: party.id, pageSize: 50 }),
  });
  const open = (query.data?.items ?? []).some((d) => d.status === 'NOTICE' || d.status === 'IN_EFFECT');
  return (
    <Card title="Deactivation notices">
      <QueryView query={query} empty="No deactivation notices.">
        {(data) => <DeactivationsTable items={data.items} showDriver={false} canAct={canManage} />}
      </QueryView>
      {canManage && query.isSuccess && !open && party.status === 'ACTIVE' && <IssueNotice party={party} />}
      {canManage && query.isSuccess && !open && party.status !== 'ACTIVE' && <p className="muted small">Only an active driver can be given a deactivation notice.</p>}
    </Card>
  );
}

interface IdsForm {
  eshramUan: string;
  stateWorkerId: string;
}

/** The driver's e-Shram UAN and State worker ID (PRD GIG-1), as reported to the State. */
export function WorkerIds({ party }: { party: Party }) {
  const user = useUser();
  const [editing, setEditing] = useState(false);
  const initial: IdsForm = { eshramUan: party.eshramUan ?? '', stateWorkerId: party.stateWorkerId ?? '' };
  const form = useForm<IdsForm>(initial, (v) => errs<IdsForm>({ eshramUan: eshramError(v.eshramUan), stateWorkerId: stateWorkerIdError(v.stateWorkerId) }));
  const save = useAction(
    (v: IdsForm) => {
      // The API takes a value or leaves the field as it is; a blank field is not sent (it cannot clear a stored ID).
      const body: Record<string, string> = {};
      const uan = v.eshramUan.replace(/\s/g, '');
      if (uan) body.eshramUan = uan;
      if (v.stateWorkerId.trim()) body.stateWorkerId = v.stateWorkerId.trim();
      if (!Object.keys(body).length) return Promise.reject(new Error('Enter an ID to save; a saved ID cannot be cleared here'));
      return api.patch<Party>(`/parties/${party.id}`, body);
    },
    { success: 'Worker IDs saved', onSuccess: () => setEditing(false) },
  );
  const canEdit = can(user.role, 'party.update');
  return (
    <Card
      title="Platform worker IDs"
      actions={
        canEdit && !editing && (
          <button type="button" className="btn btn-small" onClick={() => { form.reset(initial); setEditing(true); }}>
            Edit
          </button>
        )
      }
    >
      {editing ? (
        <form noValidate onSubmit={form.submit(save.run)}>
          <div className="form-grid">
            <TextField label="e-Shram UAN" inputMode="numeric" value={form.values.eshramUan} onChange={(e) => form.set('eshramUan', e.target.value)} error={form.errors.eshramUan} maxLength={14} hint="12 digits" />
            <TextField label="State worker ID" value={form.values.stateWorkerId} onChange={(e) => form.set('stateWorkerId', e.target.value)} error={form.errors.stateWorkerId} maxLength={40} hint="From the Board's registration: 3 to 40 letters, digits, / or -" />
          </div>
          <p className="muted small">A blank field keeps the value already stored; an ID cannot be removed here.</p>
          <ErrorBanner error={save.error} />
          <div className="form-actions">
            <Button type="submit" className="btn btn-primary" pending={save.pending}>
              Save IDs
            </Button>
            <button type="button" className="btn" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <dl className="info-grid">
          <Info label="e-Shram UAN">
            <span className="mono">{party.eshramUan ?? '—'}</span>
          </Info>
          <Info label="State worker ID">
            <span className="mono">{party.stateWorkerId ?? '—'}</span>
          </Info>
        </dl>
      )}
      {!editing && (!party.eshramUan || !party.stateWorkerId) && <Notice tone="warn">Missing IDs are flagged on the State transaction report.</Notice>}
    </Card>
  );
}
