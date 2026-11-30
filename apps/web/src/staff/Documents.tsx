import { useState } from 'react';
import { useUser } from '../auth';
import { FileOpenButton, fileError, shrinkImage } from '../files';
import { api } from '../lib/api';
import { LICENCE_CLASSES, PARTY_DOC_TYPES, RE, STATES, VEHICLE_DOC_TYPES, daysUntil, fmtDate, label, textError } from '../lib/format';
import { can } from '../lib/perm';
import type { Doc, DocType } from '../lib/types';
import { ActionButton, Badge, Button, Card, CheckField, ConfirmButton, Empty, ErrorBanner, SelectField, Table, TextField, errs, options, useAction, useForm } from '../ui';

function metaSummary(doc: Doc): string {
  const m = doc.meta ?? {};
  const parts: string[] = [];
  if (Array.isArray(m.classes) && m.classes.length) parts.push(`Classes: ${m.classes.map(String).join(', ')}`);
  if (m.hazmatEndorsement === true) parts.push('Hazardous-goods endorsement');
  if (m.national === true) parts.push('National permit');
  if (Array.isArray(m.states) && m.states.length) parts.push(`States: ${m.states.map(String).join(', ')}`);
  return parts.join(' · ');
}

function Expiry({ value }: { value: string | null }) {
  if (!value) return <>—</>;
  const days = daysUntil(value);
  return (
    <>
      {fmtDate(value)}
      {days != null && days <= 0 && (
        <div>
          <Badge code="REJECTED" text="Expired" />
        </div>
      )}
      {days != null && days > 0 && days <= 30 && (
        <div>
          <Badge code="WARN" text={`${days} day${days === 1 ? '' : 's'} left`} />
        </div>
      )}
    </>
  );
}

interface DocForm {
  type: DocType;
  number: string;
  issuedOn: string;
  expiresOn: string;
  classes: string[];
  hazmat: boolean;
  national: boolean;
  states: string;
  file: File | null;
}

const emptyDoc = (type: DocType): DocForm => ({ type, number: '', issuedOn: '', expiresOn: '', classes: [], hazmat: false, national: true, states: '', file: null });

const parseStates = (raw: string): string[] => raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);

function AddDocument({ subject, types }: { subject: { partyId: string } | { vehicleId: string }; types: DocType[] }) {
  const first = types[0] ?? 'OTHER';
  const [fileKey, setFileKey] = useState(0);
  const form = useForm<DocForm>(emptyDoc(first), (v) => {
    const states = parseStates(v.states);
    return errs<DocForm>({
      number: v.type === 'AADHAAR' && v.number && !RE.last4.test(v.number) ? 'Enter only the last 4 digits of the Aadhaar number' : textError(v.number, 0, 60, false),
      expiresOn: v.issuedOn && v.expiresOn && v.expiresOn < v.issuedOn && 'Expiry date is before the issue date',
      classes: v.type === 'DRIVING_LICENCE' && v.classes.length === 0 && 'Tick at least one licence class',
      states: v.type === 'PERMIT' && !v.national && (states.length === 0 ? 'Enter the state codes the permit covers, or tick National permit' : states.some((s) => !STATES[s]) ? 'Use 2-digit GST state codes, e.g. 27, 29' : undefined),
      file: v.file ? (fileError(v.file) ?? undefined) : undefined,
    });
  });
  const v = form.values;
  const add = useAction(
    async (f: DocForm) => {
      let fileId: string | undefined;
      if (f.file) fileId = (await api.upload(await shrinkImage(f.file), f.file.name)).id;
      const meta = f.type === 'DRIVING_LICENCE' ? { classes: f.classes, hazmatEndorsement: f.hazmat } : f.type === 'PERMIT' ? (f.national ? { national: true } : { national: false, states: parseStates(f.states) }) : undefined;
      return api.post<Doc>('/documents', {
        ...subject,
        type: f.type,
        ...(f.number.trim() ? { number: f.number.trim() } : {}),
        ...(f.issuedOn ? { issuedOn: f.issuedOn } : {}),
        ...(f.expiresOn ? { expiresOn: f.expiresOn } : {}),
        ...(meta ? { meta } : {}),
        ...(fileId ? { fileId } : {}),
      });
    },
    {
      success: (d) => `${label(d.type)} added`,
      onSuccess: () => {
        form.reset(emptyDoc(v.type));
        setFileKey((k) => k + 1);
      },
    },
  );
  const toggleClass = (c: string, on: boolean) => form.set('classes', on ? [...v.classes, c] : v.classes.filter((x) => x !== c));
  return (
    <form className="subform" noValidate onSubmit={form.submit(add.run)} data-testid="add-document">
      <h3>Add document</h3>
      <div className="form-grid form-grid-4">
        <SelectField label="Document type" options={options(types)} value={v.type} onChange={(e) => form.set('type', e.target.value as DocType)} />
        <TextField label="Document number" value={v.number} onChange={(e) => form.set('number', e.target.value)} error={form.errors.number} maxLength={v.type === 'AADHAAR' ? 4 : 60} hint={v.type === 'AADHAAR' ? 'Last 4 digits only. Never store the full number.' : undefined} />
        <TextField label="Issued on" type="date" value={v.issuedOn} onChange={(e) => form.set('issuedOn', e.target.value)} />
        <TextField label="Expires on" type="date" value={v.expiresOn} onChange={(e) => form.set('expiresOn', e.target.value)} error={form.errors.expiresOn} />
      </div>
      {v.type === 'DRIVING_LICENCE' && (
        <fieldset className="fieldset">
          <legend>Licence classes</legend>
          <div className="checks checks-row">
            {LICENCE_CLASSES.map((c) => (
              <CheckField key={c} label={c} checked={v.classes.includes(c)} onChange={(e) => toggleClass(c, e.target.checked)} />
            ))}
            <CheckField label="Hazardous-goods endorsement" checked={v.hazmat} onChange={(e) => form.set('hazmat', e.target.checked)} />
          </div>
          {form.errors.classes && <div className="field-error">{form.errors.classes}</div>}
        </fieldset>
      )}
      {v.type === 'PERMIT' && (
        <fieldset className="fieldset">
          <legend>Permit coverage</legend>
          <CheckField label="National permit" checked={v.national} onChange={(e) => form.set('national', e.target.checked)} />
          {!v.national && <TextField label="State codes covered" value={v.states} onChange={(e) => form.set('states', e.target.value)} error={form.errors.states} placeholder="e.g. 27, 29, 24" hint="2-digit GST state codes, separated by commas." />}
        </fieldset>
      )}
      <div className="field">
        <label htmlFor={`doc-file-${fileKey}`}>Scan or photo (optional)</label>
        <input id={`doc-file-${fileKey}`} key={fileKey} className="input" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => form.set('file', e.target.files?.[0] ?? null)} />
        <div className="hint">JPEG, PNG, WebP or PDF, up to 8 MB.</div>
        {form.errors.file && <div className="field-error">{form.errors.file}</div>}
      </div>
      <ErrorBanner error={add.error} />
      <Button type="submit" className="btn btn-primary" pending={add.pending}>
        Add document
      </Button>
    </form>
  );
}

/** Document list with add / verify / reject, shared by party and vehicle pages. */
export function DocumentsPanel({ documents, subject, isDriver = true }: { documents: Doc[]; subject: { partyId: string } | { vehicleId: string }; isDriver?: boolean }) {
  const user = useUser();
  const canVerify = can(user.role, 'document.verify');
  // A licence is only offered for people who drive.
  const types = 'vehicleId' in subject ? VEHICLE_DOC_TYPES : isDriver ? PARTY_DOC_TYPES : PARTY_DOC_TYPES.filter((t) => t !== 'DRIVING_LICENCE');
  return (
    <Card title="Documents" testId="documents">
      {documents.length === 0 ? (
        <Empty>No documents recorded yet.</Empty>
      ) : (
        <Table>
          <thead>
            <tr>
              <th>Type</th>
              <th>Number</th>
              <th>Issued</th>
              <th>Expires</th>
              <th>Status</th>
              <th>File</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {documents.map((d) => (
              <tr key={d.id} data-testid={`doc-${d.type}`}>
                <td>
                  {label(d.type)}
                  {metaSummary(d) && <div className="muted small">{metaSummary(d)}</div>}
                </td>
                <td className="mono">{d.number ?? '—'}</td>
                <td>{fmtDate(d.issuedOn)}</td>
                <td>
                  <Expiry value={d.expiresOn} />
                </td>
                <td>
                  <Badge code={d.status} />
                  {d.status === 'REJECTED' && d.rejectedReason && <div className="muted small">{d.rejectedReason}</div>}
                </td>
                <td>{d.fileId ? <FileOpenButton fileId={d.fileId} /> : '—'}</td>
                <td>
                  {canVerify && (
                    <div className="row-actions">
                      {d.status !== 'VERIFIED' && (
                        <ActionButton action={() => api.post(`/documents/${d.id}/verify`, { approve: true })} success={`${label(d.type)} verified`}>
                          Verify
                        </ActionButton>
                      )}
                      {d.status !== 'REJECTED' && (
                        <ConfirmButton label="Reject" title={`Reject this ${label(d.type).toLowerCase()}?`} confirmLabel="Reject document" danger reason={{ label: 'Reason for rejecting', min: 2, max: 300 }} action={(reason) => api.post(`/documents/${d.id}/verify`, { approve: false, reason })} success="Document rejected" />
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {can(user.role, 'document.create') && <AddDocument subject={subject} types={types} />}
    </Card>
  );
}
