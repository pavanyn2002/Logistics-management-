import { useQuery } from '@tanstack/react-query';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { fmtDate, label, textError, toDateInput } from '../lib/format';
import { formatPaise, parseRupees, rupeesError } from '../lib/money';
import { can } from '../lib/perm';
import type { LaneRate } from '../lib/types';
import { Button, Card, ConfirmButton, ErrorBanner, ListCut, PageHeader, PartyPicker, QueryView, SelectField, Table, TextField, errs, options, useAction, useForm, type PickedParty } from '../ui';
import { useVehicleTypes } from './Orders';

interface RateForm {
  customer: PickedParty | null;
  originCity: string;
  destCity: string;
  vehicleType: string;
  basis: string;
  rate: string;
  validFrom: string;
  validTo: string;
}

const blank = (): RateForm => ({ customer: null, originCity: '', destCity: '', vehicleType: '', basis: 'PER_TRIP', rate: '', validFrom: toDateInput(new Date()), validTo: '' });

function AddRate() {
  const types = useVehicleTypes();
  const form = useForm<RateForm>(blank(), (v) =>
    errs<RateForm>({
      customer: !v.customer && 'Choose a customer',
      originCity: textError(v.originCity, 2, 80),
      destCity: textError(v.destCity, 2, 80),
      vehicleType: !v.vehicleType && 'Choose a vehicle type',
      rate: rupeesError(v.rate),
      validFrom: !v.validFrom && 'Enter the start date',
      validTo: v.validTo && v.validFrom && v.validTo < v.validFrom && 'End date is before the start date',
    }),
  );
  const v = form.values;
  const add = useAction(
    (f: RateForm) =>
      api.post('/lane-rates', {
        customerId: f.customer?.id, originCity: f.originCity.trim(), destCity: f.destCity.trim(), vehicleType: f.vehicleType, basis: f.basis,
        ratePaise: parseRupees(f.rate), validFrom: f.validFrom, ...(f.validTo ? { validTo: f.validTo } : {}),
      }),
    { success: 'Lane rate added', onSuccess: () => form.reset({ ...blank(), customer: v.customer }) },
  );
  return (
    <Card title="Add lane rate">
      <form noValidate onSubmit={form.submit(add.run)}>
        <div className="form-grid form-grid-4">
          <div className="span-2">
            <PartyPicker label="Customer" roles={['CUSTOMER']} required value={v.customer} onChange={(c) => form.set('customer', c)} error={form.errors.customer} />
          </div>
          <TextField label="Origin city" required value={v.originCity} onChange={(e) => form.set('originCity', e.target.value)} error={form.errors.originCity} maxLength={80} />
          <TextField label="Destination city" required value={v.destCity} onChange={(e) => form.set('destCity', e.target.value)} error={form.errors.destCity} maxLength={80} />
          <SelectField label="Vehicle type" required placeholder={types.isPending ? 'Loading…' : 'Choose…'} options={(types.data ?? []).map((t) => ({ value: t.code, label: t.name }))} value={v.vehicleType} onChange={(e) => form.set('vehicleType', e.target.value)} error={form.errors.vehicleType} />
          <SelectField label="Basis" options={options(['PER_TRIP', 'PER_TONNE', 'PER_KM'])} value={v.basis} onChange={(e) => form.set('basis', e.target.value)} />
          <TextField label="Rate (₹)" required inputMode="decimal" value={v.rate} onChange={(e) => form.set('rate', e.target.value)} error={form.errors.rate} hint={v.basis === 'PER_TRIP' ? 'Per trip' : v.basis === 'PER_TONNE' ? 'Per tonne (1,000 kg)' : 'Per km'} />
          <TextField label="Valid from" required type="date" value={v.validFrom} onChange={(e) => form.set('validFrom', e.target.value)} error={form.errors.validFrom} />
          <TextField label="Valid to" type="date" value={v.validTo} onChange={(e) => form.set('validTo', e.target.value)} error={form.errors.validTo} hint="Blank means open-ended." />
        </div>
        <ErrorBanner error={add.error ?? types.error} />
        <Button type="submit" className="btn btn-primary" pending={add.pending}>
          Add rate
        </Button>
      </form>
    </Card>
  );
}

export function LaneRates() {
  const user = useUser();
  const query = useQuery({ queryKey: ['lane-rates'], queryFn: () => api.list<LaneRate>('/lane-rates') });
  const canDelete = can(user.role, 'laneRate.delete');
  return (
    <>
      <PageHeader title="Lane rates" sub="Contract prices by customer, lane and vehicle type. An order with no price typed in is priced from here." />
      <div className="stack">
        {can(user.role, 'laneRate.create') && <AddRate />}
        <Card title="Rate card">
          <ListCut cutAt={query.data?.cutAt} advice="These are the newest; older rates are not listed here." />
          <QueryView query={query} empty="No lane rates yet.">
            {({ items: rates }) => (
              <Table>
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Lane</th>
                    <th>Vehicle type</th>
                    <th>Basis</th>
                    <th className="num">Rate</th>
                    <th>Valid</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rates.map((r) => (
                    <tr key={r.id}>
                      <td>{r.customer?.name ?? '—'}</td>
                      <td>
                        {r.originCity} → {r.destCity}
                      </td>
                      <td>{r.vehicleType}</td>
                      <td>{label(r.basis)}</td>
                      <td className="num">{formatPaise(r.ratePaise)}</td>
                      <td>
                        {fmtDate(r.validFrom)} – {r.validTo ? fmtDate(r.validTo) : 'open'}
                      </td>
                      <td>
                        {canDelete && (
                          <ConfirmButton label="Delete" title="Delete this lane rate?" message={`${r.customer?.name ?? 'Customer'}: ${r.originCity} → ${r.destCity}, ${r.vehicleType}. Orders already created keep their price.`} confirmLabel="Delete rate" danger action={() => api.del(`/lane-rates/${r.id}`)} success="Lane rate deleted" />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </QueryView>
        </Card>
      </div>
    </>
  );
}
