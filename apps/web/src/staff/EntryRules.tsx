import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useUser } from '../auth';
import { api } from '../lib/api';
import {
  WEEKDAYS, bindsText, blankEntryRule, entryRuleBody, inForce, timeOfMinute, validateEntryRule, weekdaysText, type EntryRule, type EntryRuleForm,
} from '../lib/entry-rules';
import { toDateInput } from '../lib/format';
import { can } from '../lib/perm';
import type { Zone } from '../lib/zones';
import { ActionButton, Badge, Button, Card, CheckField, ConfirmButton, ErrorBanner, QueryView, SelectField, Table, TextField, useAction, useForm } from '../ui';

const today = () => toDateInput(new Date());

function AddEntryRule({ cityId, zones, onDone }: { cityId: string; zones: Zone[]; onDone: () => void }) {
  const form = useForm<EntryRuleForm>(blankEntryRule(today()), validateEntryRule);
  const v = form.values;
  const create = useAction((body: Record<string, unknown>) => api.post<EntryRule>(`/cities/${cityId}/entry-rules`, body), {
    success: (r) => `${r.name} added`,
    onSuccess: () => { form.reset(blankEntryRule(today())); onDone(); },
  });
  const toggleDay = (d: number, on: boolean) => form.set('weekdays', on ? [...v.weekdays, d] : v.weekdays.filter((x) => x !== d));
  return (
    <form noValidate onSubmit={form.submit((values) => create.run(entryRuleBody(values)))} data-testid="entry-rule-form">
      <div className="form-grid form-grid-4">
        <TextField label="Name" required value={v.name} onChange={(e) => form.set('name', e.target.value)} error={form.errors.name} maxLength={120} hint="e.g. Heavy goods vehicles, morning" />
        <SelectField
          label="Where" placeholder="The whole city" value={v.zoneId} onChange={(e) => form.set('zoneId', e.target.value)}
          options={zones.map((z) => ({ value: z.id, label: z.name }))}
        />
        <TextField label="Gross weight from (kg)" inputMode="numeric" value={v.minGvwKg} onChange={(e) => form.set('minGvwKg', e.target.value)} error={form.errors.minGvwKg} hint="Empty: every goods vehicle. Heavy is above 12,000 kg." />
        <TextField label="From the date" type="date" required value={v.validFrom} onChange={(e) => form.set('validFrom', e.target.value)} error={form.errors.validFrom} />
        <TextField label="Banned from" required value={v.from} onChange={(e) => form.set('from', e.target.value)} error={form.errors.from} maxLength={5} />
        <TextField label="until" required value={v.to} onChange={(e) => form.set('to', e.target.value)} error={form.errors.to} maxLength={5} hint="24:00 for midnight" />
        <TextField label="Source" value={v.source} onChange={(e) => form.set('source', e.target.value)} error={form.errors.source} maxLength={300} hint="The notification or order it comes from" />
        <CheckField label="To verify (from news or a draft)" checked={v.verify} onChange={(e) => form.set('verify', e.target.checked)} />
      </div>
      <fieldset className="fieldset">
        <legend>On</legend>
        <div className="checks">
          {WEEKDAYS.map((d) => (
            <CheckField key={d.value} label={d.label} checked={v.weekdays.includes(d.value)} onChange={(e) => toggleDay(d.value, e.target.checked)} />
          ))}
        </div>
        {form.errors.weekdays && <p className="field-error">{form.errors.weekdays}</p>}
      </fieldset>
      <ErrorBanner error={create.error} />
      <div className="form-actions">
        <Button type="submit" className="btn btn-primary" pending={create.pending}>
          Add the rule
        </Button>
      </div>
    </form>
  );
}

/**
 * A city's goods-vehicle entry rules (PRD CTY-1): route planning keeps vehicles out of these bans by their gross weight,
 * and an assigned route warns at a stop in one. Staff read them; admins and compliance add and end them.
 */
export function EntryRulesCard({ cityId, zones }: { cityId: string; zones: Zone[] }) {
  const user = useUser();
  const canEdit = can(user.role, 'compliance.edit');
  const [adding, setAdding] = useState(false);
  const rules = useQuery({ queryKey: ['entry-rules', cityId], queryFn: () => api.get<{ items: EntryRule[] }>(`/cities/${cityId}/entry-rules`) });
  const now = today();
  return (
    <Card
      title="Goods-vehicle entry rules" testId="entry-rules"
      actions={canEdit ? (
        <div className="row-actions">
          <ActionButton action={() => api.post(`/cities/${cityId}/entry-rules/bengaluru-pack`)} success="Bengaluru's heavy-vehicle ban added, each rule to verify" testId="entry-rules-pack">
            Add Bengaluru's heavy-vehicle ban
          </ActionButton>
          <button type="button" className="btn btn-small" onClick={() => setAdding((a) => !a)}>
            {adding ? 'Close' : 'Add a rule'}
          </button>
        </div>
      ) : null}
    >
      <p className="hint">
        Times when goods vehicles may not be at a stop in the city or one of its zones. Plans keep each vehicle out by its gross weight (a vehicle whose weight is not entered is kept out by every
        rule); an assigned route shows a warning at a stop planned inside a ban. Bans on single roads or flyovers are left to truck routing. Check each rule marked "to verify" against the police
        notification.
      </p>
      {canEdit && adding && <AddEntryRule cityId={cityId} zones={zones} onDone={() => setAdding(false)} />}
      <QueryView query={rules} empty="No entry rules: vehicles of any weight may reach every stop at any time.">
        {(data) => (
          <Table>
            <thead>
              <tr>
                <th>Rule</th>
                <th>Vehicles</th>
                <th>Where</th>
                <th>When</th>
                <th>In force</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.id} className={inForce(r, now) ? undefined : 'row-muted'} data-testid="entry-rule">
                  <td>
                    {r.name}
                    {r.verify && <> <span className="badge badge-amber">to verify</span></>}
                    {r.source && <div className="muted small">{r.source}</div>}
                  </td>
                  <td className="small">{bindsText(r)}</td>
                  <td>{r.zone?.name ?? 'Whole city'}</td>
                  <td className="small">
                    {weekdaysText(r.weekdays)}, {timeOfMinute(r.fromMinute)}–{timeOfMinute(r.toMinute)}
                  </td>
                  <td className="small">
                    {inForce(r, now) ? <Badge code="ACTIVE" text="In force" /> : null} from {r.validFrom}
                    {r.validTo ? `, until ${r.validTo}` : ''}
                  </td>
                  <td>
                    {canEdit && !r.validTo && (
                      <ConfirmButton
                        label="End" title={`End ${r.name}?`} confirmLabel="End the rule" className="btn btn-small"
                        message="A rule is never changed, only ended, so past plans can still be explained. Give the first day it no longer applies."
                        reason={{ label: 'First day it no longer applies (YYYY-MM-DD)', min: 10, max: 10 }}
                        action={(validTo) => api.post(`/entry-rules/${r.id}/end`, { validTo: validTo.trim() })}
                        success="Rule ended"
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </QueryView>
    </Card>
  );
}
