import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { fmtDateTime, label, toLocalInput } from '../lib/format';
import { EARNING_KINDS, type EarningRule, type EarningRuleForm, earningRuleBody, earningText, ruleState, validateEarningRule } from '../lib/fares';
import { Badge, Button, Card, ConfirmButton, ErrorBanner, ListCut, QueryView, SelectField, Table, TextField, options, useAction, useForm } from '../ui';
import { useVehicleTypes } from './Orders';

const STATE_BADGE = { CURRENT: 'ACTIVE', UPCOMING: 'PENDING', ENDED: 'CLOSED' } as const;
const STATE_TEXT = { CURRENT: 'In force', UPCOMING: 'Starts later', ENDED: 'Ended' } as const;

/** Whether a fare or earning rule is in force, still to start, or ended. */
export function RuleStateBadge({ rule }: { rule: { validFrom: string; validTo: string | null } }) {
  const s = ruleState(rule);
  return <Badge code={STATE_BADGE[s]} text={STATE_TEXT[s]} />;
}

const blank = (): EarningRuleForm => ({ vehicleType: '', kind: 'SHARE', share: '', fixed: '', perKm: '', validFrom: toLocalInput(new Date()), validTo: '' });

function AddEarningRule() {
  const types = useVehicleTypes();
  const form = useForm<EarningRuleForm>(blank(), validateEarningRule);
  const v = form.values;
  const add = useAction((f: EarningRuleForm) => api.post<EarningRule>('/earning-rules', earningRuleBody(f)), {
    success: 'Earning rule added',
    onSuccess: () => form.reset(blank()),
  });
  return (
    <form noValidate onSubmit={form.submit(add.run)} className="subform">
      <div className="form-grid form-grid-4">
        <SelectField label="Vehicle type" required placeholder={types.isPending ? 'Loading…' : 'Choose…'} options={(types.data ?? []).map((t) => ({ value: t.code, label: t.name }))} value={v.vehicleType} onChange={(e) => form.set('vehicleType', e.target.value)} error={form.errors.vehicleType} />
        <SelectField label="Driver is paid" required options={options(EARNING_KINDS)} value={v.kind} onChange={(e) => form.set('kind', e.target.value)} error={form.errors.kind} />
        {v.kind === 'SHARE' ? (
          <TextField label="Share of the fare (%)" required inputMode="decimal" value={v.share} onChange={(e) => form.set('share', e.target.value)} error={form.errors.share} hint="0.01 to 100; the operator keeps the rest" />
        ) : (
          <>
            <TextField label="Fixed per trip (₹)" inputMode="decimal" value={v.fixed} onChange={(e) => form.set('fixed', e.target.value)} error={form.errors.fixed} />
            <TextField label="Per km (₹)" inputMode="decimal" value={v.perKm} onChange={(e) => form.set('perKm', e.target.value)} error={form.errors.perKm} hint="Needs the order's distance" />
          </>
        )}
        <TextField label="Valid from" required type="datetime-local" value={v.validFrom} onChange={(e) => form.set('validFrom', e.target.value)} error={form.errors.validFrom} />
        <TextField label="Valid to" type="datetime-local" value={v.validTo} onChange={(e) => form.set('validTo', e.target.value)} error={form.errors.validTo} hint="Blank means open-ended" />
      </div>
      <p className="muted small">The share is worked out on the fare alone: carrier's risk, cancellation fees and credits are not the driver's.</p>
      <ErrorBanner error={add.error ?? types.error} />
      <Button type="submit" className="btn btn-primary" pending={add.pending}>
        Add earning rule
      </Button>
    </form>
  );
}

/** Driver earning rules: what the vehicle owner is paid per trip when staff leave the hire price empty, and what auto-dispatch offers. */
export function EarningRules({ canManage }: { canManage: boolean }) {
  const query = useQuery({ queryKey: ['earning-rules'], queryFn: () => api.list<EarningRule>('/earning-rules') });
  return (
    <Card title="Driver earning rules">
      {canManage && <AddEarningRule />}
      <ListCut cutAt={query.data?.cutAt} advice="Rules of the later vehicle types are not listed." />
      <QueryView query={query} empty="No earning rules. Auto-dispatch cannot offer an order without one for its vehicle type.">
        {({ items: rules }) => (
          <Table>
            <thead>
              <tr>
                <th>Vehicle type</th>
                <th>Kind</th>
                <th>Driver earns</th>
                <th>Valid</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => {
                const state = ruleState(r);
                return (
                  <tr key={r.id} className={state === 'ENDED' ? 'row-muted' : undefined}>
                    <td>{r.vehicleType}</td>
                    <td>{label(r.kind)}</td>
                    <td>{earningText(r)}</td>
                    <td>
                      <RuleStateBadge rule={r} />
                      <div className="muted small">
                        {fmtDateTime(r.validFrom)} – {r.validTo ? fmtDateTime(r.validTo) : 'open'}
                      </div>
                    </td>
                    <td>
                      {canManage && state !== 'ENDED' && (
                        <ConfirmButton
                          label={state === 'UPCOMING' ? 'Withdraw' : 'End now'}
                          title="End this earning rule?"
                          message={`${r.vehicleType}: ${earningText(r)}. Trips already priced keep it. Without a rule in force, auto-dispatch stops offering this vehicle type.`}
                          confirmLabel="End rule"
                          danger
                          action={() => api.post(`/earning-rules/${r.id}/end`, {})}
                          success="Earning rule ended"
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </QueryView>
    </Card>
  );
}
