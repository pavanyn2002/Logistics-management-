import { useQuery } from '@tanstack/react-query';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { fmtDateTime, label, toLocalInput } from '../lib/format';
import { FARE_SERVICE_TYPES, type FareRule, type FareRuleForm, nightText, ruleState, validateFareRule, fareRuleBody } from '../lib/fares';
import { formatPaise } from '../lib/money';
import { can } from '../lib/perm';
import { Button, Card, CheckField, ConfirmButton, ErrorBanner, ListCut, PageHeader, QueryView, SelectField, Table, TextField, options, useAction, useForm, useListParams } from '../ui';
import { useCities } from './Cities';
import { EarningRules, RuleStateBadge } from './EarningRules';
import { useVehicleTypes } from './Orders';

const blank = (): FareRuleForm => ({
  cityId: '', vehicleType: '', serviceType: 'CITY_ON_DEMAND', baseFare: '', includedKm: '', perKm: '', perMin: '', minFare: '', helper: '',
  waitingFreeMin: '', waitingPerMin: '', nightStart: '', nightEnd: '', nightSurcharge: '', returnCharge: '', validFrom: toLocalInput(new Date()), validTo: '',
});

function AddFareRule() {
  const cities = useCities();
  const types = useVehicleTypes();
  const form = useForm<FareRuleForm>(blank(), validateFareRule);
  const v = form.values;
  const add = useAction((f: FareRuleForm) => api.post<FareRule>('/fare-rules', fareRuleBody(f)), {
    success: 'Fare rule added',
    onSuccess: () => form.reset({ ...blank(), cityId: v.cityId, serviceType: v.serviceType }),
  });
  // Only the vehicle types offered for the chosen service type (the API refuses the others: VEHICLE_NOT_OFFERED).
  const typeOptions = (types.data ?? []).filter((t) => t.serviceTypes.includes(v.serviceType as never)).map((t) => ({ value: t.code, label: t.name }));
  const field = (k: keyof FareRuleForm, text: string, extra: { hint?: string; required?: boolean; type?: string } = {}) => (
    <TextField label={text} required={extra.required} type={extra.type} inputMode={extra.type ? undefined : 'decimal'} value={String(v[k])} onChange={(e) => form.set(k, e.target.value)} error={form.errors[k]} hint={extra.hint} />
  );
  return (
    <Card title="Add fare rule">
      <form noValidate onSubmit={form.submit(add.run)}>
        <div className="form-grid form-grid-4">
          <SelectField label="City" required placeholder={cities.isPending ? 'Loading…' : 'Choose…'} options={(cities.data ?? []).map((c) => ({ value: c.id, label: c.active ? c.name : `${c.name} (inactive)` }))} value={v.cityId} onChange={(e) => form.set('cityId', e.target.value)} error={form.errors.cityId} />
          <SelectField label="Service type" required options={options(FARE_SERVICE_TYPES)} value={v.serviceType} onChange={(e) => form.setValues((x) => ({ ...x, serviceType: e.target.value, vehicleType: '' }))} error={form.errors.serviceType} />
          <SelectField label="Vehicle type" required placeholder={types.isPending ? 'Loading…' : 'Choose…'} options={typeOptions} value={v.vehicleType} onChange={(e) => form.set('vehicleType', e.target.value)} error={form.errors.vehicleType} />
          {field('baseFare', 'Base fare (₹)', { required: true })}
          {field('includedKm', 'Km included in base', { hint: '0 to 500' })}
          {field('perKm', 'Per km (₹)', { required: true, hint: 'After the included km' })}
          {field('perMin', 'Per minute (₹)')}
          {field('minFare', 'Minimum fare (₹)')}
          {field('helper', 'Per helper (₹)')}
          {field('waitingFreeMin', 'Free waiting (minutes)', { hint: '0 to 1440' })}
          {field('waitingPerMin', 'Waiting per minute (₹)', { hint: 'After the free minutes' })}
          {field('returnCharge', 'Return charge (% of fare)', { hint: 'Taking a failed delivery back' })}
          {field('nightStart', 'Night starts', { type: 'time', hint: 'HH:MM, local time' })}
          {field('nightEnd', 'Night ends', { type: 'time', hint: 'May be after midnight' })}
          {field('nightSurcharge', 'Night surcharge (%)', { hint: 'Needs a night window' })}
          <span />
          {field('validFrom', 'Valid from', { required: true, type: 'datetime-local' })}
          {field('validTo', 'Valid to', { type: 'datetime-local', hint: 'Blank means open-ended' })}
        </div>
        <ErrorBanner error={add.error ?? cities.error ?? types.error} />
        <Button type="submit" className="btn btn-primary" pending={add.pending}>
          Add fare rule
        </Button>
      </form>
    </Card>
  );
}

function FareRulesTable({ rules, canEnd }: { rules: FareRule[]; canEnd: boolean }) {
  return (
    <Table>
      <thead>
        <tr>
          <th>City</th>
          <th>Vehicle</th>
          <th>Service</th>
          <th className="num">Base</th>
          <th className="num">Per km</th>
          <th className="num">Per min</th>
          <th className="num">Minimum</th>
          <th className="num">Helper</th>
          <th>Waiting</th>
          <th>Night</th>
          <th>Return</th>
          <th>Valid</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {rules.map((r) => {
          const state = ruleState(r);
          return (
            <tr key={r.id} className={state === 'ENDED' ? 'row-muted' : undefined}>
              <td>{r.city.name}</td>
              <td>{r.vehicleType}</td>
              <td>{label(r.serviceType)}</td>
              <td className="num">
                {formatPaise(r.baseFarePaise)}
                {r.includedKm > 0 && <div className="muted small">incl. {r.includedKm} km</div>}
              </td>
              <td className="num">{formatPaise(r.perKmPaise)}</td>
              <td className="num">{formatPaise(r.perMinPaise)}</td>
              <td className="num">{formatPaise(r.minFarePaise)}</td>
              <td className="num">{formatPaise(r.helperPaise)}</td>
              <td>{r.waitingPerMinPaise > 0 ? `${r.waitingFreeMin} min free, then ${formatPaise(r.waitingPerMinPaise)}/min` : '—'}</td>
              <td>{nightText(r)}</td>
              <td>{r.returnChargeBps ? `${r.returnChargeBps / 100}%` : '—'}</td>
              <td>
                <RuleStateBadge rule={r} />
                <div className="muted small">
                  {fmtDateTime(r.validFrom)} – {r.validTo ? fmtDateTime(r.validTo) : 'open'}
                </div>
              </td>
              <td>
                {canEnd && state !== 'ENDED' && (
                  <ConfirmButton
                    label={state === 'UPCOMING' ? 'Withdraw' : 'End now'}
                    title={state === 'UPCOMING' ? 'Withdraw this fare rule?' : 'End this fare rule now?'}
                    message={`${r.city.name}, ${r.vehicleType}, ${label(r.serviceType)}. Rules are never edited: quotes and orders already priced keep this rule. Add a new rule to change the price.`}
                    confirmLabel={state === 'UPCOMING' ? 'Withdraw rule' : 'End rule'}
                    danger
                    action={() => api.post(`/fare-rules/${r.id}/end`, {})}
                    success="Fare rule ended"
                  />
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

export function Fares() {
  const user = useUser();
  const p = useListParams();
  const cities = useCities();
  const types = useVehicleTypes();
  const filters = { cityId: p.get('cityId'), vehicleType: p.get('vehicleType'), serviceType: p.get('serviceType'), current: p.get('current') };
  const query = useQuery({ queryKey: ['fare-rules', filters], queryFn: () => api.list<FareRule>('/fare-rules', filters), placeholderData: (prev) => prev });
  const canManage = can(user.role, 'fareRule.manage');
  return (
    <>
      <PageHeader title="Fares" sub="Same-city prices by city, vehicle type and service type, and what drivers earn per trip. Rules are never edited, only ended and replaced." />
      <div className="stack">
        {canManage && <AddFareRule />}
        <Card title="Fare rules">
          <div className="filters">
            <select className="input" aria-label="City" value={filters.cityId} onChange={(e) => p.set('cityId', e.target.value)}>
              <option value="">All cities</option>
              {(cities.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select className="input" aria-label="Vehicle type" value={filters.vehicleType} onChange={(e) => p.set('vehicleType', e.target.value)}>
              <option value="">All vehicle types</option>
              {(types.data ?? []).map((t) => (
                <option key={t.code} value={t.code}>
                  {t.name}
                </option>
              ))}
            </select>
            <select className="input" aria-label="Service type" value={filters.serviceType} onChange={(e) => p.set('serviceType', e.target.value)}>
              <option value="">All service types</option>
              {FARE_SERVICE_TYPES.map((s) => (
                <option key={s} value={s}>
                  {label(s)}
                </option>
              ))}
            </select>
            <CheckField label="Only rules in force now" checked={filters.current === 'true'} onChange={(e) => p.set('current', e.target.checked ? 'true' : '')} />
          </div>
          <ListCut cutAt={query.data?.cutAt} advice="Choose a city or vehicle type to see the rest." />
          <QueryView query={query} empty="No fare rules match. Same-city orders without a fare rule are priced from the rate card, or by hand.">
            {({ items }) => <FareRulesTable rules={items} canEnd={canManage} />}
          </QueryView>
        </Card>
        {can(user.role, 'earningRule.list') && <EarningRules canManage={canManage} />}
      </div>
    </>
  );
}
