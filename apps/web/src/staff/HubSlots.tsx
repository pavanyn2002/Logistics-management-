import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { WEEKDAYS, type Hub } from '../lib/hubs';
import {
  type HubSlot, type SlotTemplate, type TemplateForm, blankTemplate, cutoffText, feeText, slotDay, templateBody, validateTemplate, weekdayName,
} from '../lib/slots';
import { Badge, Button, Card, ConfirmButton, ErrorBanner, QueryView, SelectField, Table, TextField, useAction, useForm } from '../ui';

const STATE_TEXT: Record<HubSlot['state'], string> = { OPEN: 'Open', FULL: 'Full', CLOSED: 'Closed' };
/** Days of slots shown to staff. */
const DAYS_SHOWN = 7;

function AddTemplate({ hubId }: { hubId: string }) {
  const [saved, setSaved] = useState(0);
  const create = useAction((body: Record<string, unknown>) => api.post<SlotTemplate>(`/hubs/${hubId}/slot-templates`, body), {
    success: (t) => `${weekdayName(t.weekday)} ${t.from}–${t.to} added`,
    onSuccess: () => setSaved((n) => n + 1),
  });
  return <TemplateFields key={saved} onSubmit={create.run} pending={create.pending} error={create.error} />;
}

function TemplateFields({ onSubmit, pending, error }: { onSubmit: (body: Record<string, unknown>) => void; pending: boolean; error: unknown }) {
  const form = useForm<TemplateForm>(blankTemplate(), validateTemplate);
  const v = form.values;
  return (
    <form noValidate onSubmit={form.submit((values) => onSubmit(templateBody(values)))} className="stack">
      <div className="form-grid form-grid-3">
        <SelectField label="Weekday" options={WEEKDAYS.map((d) => ({ value: d, label: weekdayName(d) }))} value={v.weekday} onChange={(e) => form.set('weekday', e.target.value as TemplateForm['weekday'])} error={form.errors.weekday} />
        <TextField label="From" required value={v.from} onChange={(e) => form.set('from', e.target.value)} error={form.errors.from} placeholder="10:00" maxLength={5} />
        <TextField label="To" required value={v.to} onChange={(e) => form.set('to', e.target.value)} error={form.errors.to} placeholder="12:00" maxLength={5} hint="24-hour; 24:00 for midnight." />
        <TextField label="Orders it takes" required inputMode="numeric" value={v.capacity} onChange={(e) => form.set('capacity', e.target.value)} error={form.errors.capacity} />
        <TextField label="Cut-off (minutes before)" required inputMode="numeric" value={v.cutoffMinutes} onChange={(e) => form.set('cutoffMinutes', e.target.value)} error={form.errors.cutoffMinutes} hint="Storefronts stop offering and changing the slot this long before it starts." />
        <TextField label="Delivery fee (₹)" inputMode="decimal" value={v.fee} onChange={(e) => form.set('fee', e.target.value)} error={form.errors.fee} placeholder="Free" hint="Added to the order's fare as its own line; shown to the shopper with the slot." data-testid="slot-fee" />
      </div>
      <ErrorBanner error={error} />
      <div className="form-actions">
        <Button type="submit" className="btn btn-primary" pending={pending}>
          Add slot
        </Button>
      </div>
    </form>
  );
}

/** A hub's weekly slot templates and its slots over the coming week (PRD SLT-1, SLT-2). */
export function HubSlots({ hub, canEdit, onClose }: { hub: Hub; canEdit: boolean; onClose: () => void }) {
  const templates = useQuery({ queryKey: ['slot-templates', hub.id], queryFn: () => api.get<{ items: SlotTemplate[] }>(`/hubs/${hub.id}/slot-templates`) });
  const slots = useQuery({ queryKey: ['hub-slots', hub.id], queryFn: () => api.get<{ hubActive: boolean; items: HubSlot[] }>(`/hubs/${hub.id}/slots`, { days: DAYS_SHOWN }) });
  return (
    <Card
      title={`Delivery slots · ${hub.code} · ${hub.name}`}
      testId="hub-slots"
      actions={
        <button type="button" className="btn btn-small" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="stack">
        <p className="hint">Each slot repeats every week on its weekday. To change a slot's hours, end it and add another; changes to capacity and cut-off apply to every slot still ahead. A booked order keeps the fee it was priced with.</p>
        <QueryView query={templates} empty="No slots yet: storefronts cannot offer delivery slots for this hub until you add some.">
          {(data) => (
            <Table>
              <thead>
                <tr>
                  <th>Weekday</th>
                  <th>Window</th>
                  <th className="num">Orders</th>
                  <th>Cut-off</th>
                  <th className="num">Fee</th>
                  <th>Applies</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((t) => (
                  <tr key={t.id} className={t.current ? undefined : 'row-muted'}>
                    <td>{weekdayName(t.weekday)}</td>
                    <td className="mono">
                      {t.from}–{t.to}
                    </td>
                    <td className="num">{t.capacity.toLocaleString('en-IN')}</td>
                    <td>{cutoffText(t.cutoffMinutes)}</td>
                    <td className="num">{feeText(t.feePaise)}</td>
                    <td className="small">
                      From {fmtDateTime(t.validFrom)}
                      {t.validTo && <div>until {fmtDateTime(t.validTo)}</div>}
                    </td>
                    <td>
                      {canEdit && t.current && (
                        <ConfirmButton
                          label="End"
                          title={`End ${weekdayName(t.weekday)} ${t.from}–${t.to}?`}
                          message="It stops being offered now. Orders already booked in its slots keep their place."
                          confirmLabel="End slot"
                          danger
                          className="btn btn-small"
                          action={() => api.patch(`/slot-templates/${t.id}`, { validTo: new Date().toISOString() })}
                          success="Slot ended"
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </QueryView>
        {canEdit && <AddTemplate hubId={hub.id} />}
        <h3>The next {DAYS_SHOWN} days</h3>
        <QueryView query={slots} empty="No slots in the coming week.">
          {(data) => (
            <Table>
              <thead>
                <tr>
                  <th>Day</th>
                  <th>Window</th>
                  <th className="num">Booked</th>
                  <th className="num">Fee</th>
                  <th>Cut-off</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((s) => (
                  <tr key={s.slotId}>
                    <td>{slotDay(s.date)}</td>
                    <td className="mono">
                      {s.from}–{s.to}
                    </td>
                    <td className="num">
                      {s.taken} of {s.capacity}
                    </td>
                    <td className="num">{feeText(s.feePaise)}</td>
                    <td className="small">{fmtDateTime(s.cutoffAt)}</td>
                    <td>
                      <Badge code={s.state} text={STATE_TEXT[s.state]} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </QueryView>
      </div>
    </Card>
  );
}
