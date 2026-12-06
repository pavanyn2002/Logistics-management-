import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { useUser } from '../auth';
import { api } from '../lib/api';
import { RE, STATE_OPTIONS, compact, fmtDateTime, intError, label, localInputToIso, phoneError, textError, toLocalInput } from '../lib/format';
import { formatPaise, parseRupees, rupeesError } from '../lib/money';
import type { Hub } from '../lib/hubs';
import { type HubSlot, feeText, slotLabel } from '../lib/slots';
import { can } from '../lib/perm';
import type { Order, OrderListItem, Page, Quote, VehicleType } from '../lib/types';
import {
  Badge, Button, Card, CheckField, ErrorBanner, Notice, PageHeader, Pagination, PartyPicker, QueryView, SearchInput, SelectField, Table, TextAreaField, TextField,
  errs, useAction, useDebounced, useForm, useListParams, type PickedParty,
} from '../ui';

const ORDER_STATUSES = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'DELIVERED', 'RETURNED', 'CANCELLED'];

export function useVehicleTypes() {
  return useQuery({ queryKey: ['vehicle-types'], queryFn: () => api.get<VehicleType[]>('/vehicle-types'), staleTime: 10 * 60_000 });
}

export function OrdersList() {
  const user = useUser();
  const p = useListParams();
  const status = p.get('status');
  const q = p.get('q');
  const query = useQuery({
    queryKey: ['orders', status, q, p.page],
    queryFn: () => api.get<Page<OrderListItem>>('/orders', { status, q, page: p.page, pageSize: p.pageSize }),
    placeholderData: (prev) => prev,
  });
  return (
    <>
      <PageHeader
        title="Orders"
        actions={
          can(user.role, 'order.create') && (
            <div className="row-actions">
              <Link to="/orders/upload" className="btn" data-testid="orders-upload">
                Upload a sheet
              </Link>
              <Link to="/orders/new" className="btn btn-primary">
                New order
              </Link>
            </div>
          )
        }
      />
      <div className="filters">
        <SearchInput label="Search orders" placeholder="Order no. or city" value={q} onChange={(v) => p.set('q', v)} />
        <select className="input" aria-label="Status" value={status} onChange={(e) => p.set('status', e.target.value)}>
          <option value="">All statuses</option>
          {ORDER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </select>
      </div>
      <QueryView query={query} empty={status || q ? 'No orders match these filters.' : 'No orders yet. Create the first one with “New order”.'}>
        {(data) => (
          <>
            <Table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>Route</th>
                  <th>Load</th>
                  <th>Vehicle type</th>
                  <th>Reporting</th>
                  <th className="num">Price</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((o) => (
                  <tr key={o.id}>
                    <td>
                      <Link to={`/orders/${o.id}`} className="mono">
                        {o.orderNo}
                      </Link>
                    </td>
                    <td>{o.customer.name}</td>
                    <td>
                      {o.pickupCity} → {o.dropCity}
                    </td>
                    <td>
                      {o.material}, {o.weightKg.toLocaleString('en-IN')} kg
                    </td>
                    <td>{o.vehicleType}</td>
                    <td>{fmtDateTime(o.reportingAt)}</td>
                    <td className="num">{formatPaise(o.pricePaise)}</td>
                    <td>
                      <Badge code={o.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pagination page={p.page} pageSize={p.pageSize} total={data.total} onPage={p.setPage} />
          </>
        )}
      </QueryView>
    </>
  );
}

interface OrderForm {
  customer: PickedParty | null;
  /** The customer's hub the order ships from; its pickup is then the hub's (PRD HUB-4). Empty: an address. */
  hubCode: string;
  /** A delivery slot of that hub (PRD SLT-3); empty: none. */
  slotId: string;
  /** Another of the customer's hubs the goods go to (a transfer, PRD HUB-5); its drop is then the hub's. Empty: an address. */
  transferTo: string;
  pickupName: string;
  pickupAddress: string;
  pickupCity: string;
  pickupState: string;
  dropName: string;
  dropAddress: string;
  dropCity: string;
  dropState: string;
  pickupLat: string;
  pickupLng: string;
  dropLat: string;
  dropLng: string;
  consigneePhone: string;
  material: string;
  weightKg: string;
  packages: string;
  volumeL: string;
  declaredValue: string;
  isHazmat: boolean;
  isOdc: boolean;
  vehicleType: string;
  reportingAt: string;
  expectedDeliveryAt: string;
  distanceKm: string;
  price: string;
  cod: string;
  receiverPays: boolean;
  notes: string;
}

function initialOrder(): OrderForm {
  const tomorrow = new Date(Date.now() + 24 * 3_600_000);
  tomorrow.setMinutes(0, 0, 0);
  return {
    customer: null, hubCode: '', slotId: '', transferTo: '', pickupName: '', pickupAddress: '', pickupCity: '', pickupState: '', dropName: '', dropAddress: '', dropCity: '', dropState: '',
    pickupLat: '', pickupLng: '', dropLat: '', dropLng: '',
    consigneePhone: '', material: '', weightKg: '', packages: '', volumeL: '', declaredValue: '', isHazmat: false, isOdc: false, vehicleType: '',
    reportingAt: toLocalInput(tomorrow), expectedDeliveryAt: '', distanceKm: '', price: '', cod: '', receiverPays: false, notes: '',
  };
}

/** Optional map coordinates: a decimal number within range, and never one of the pair without the other. */
function coordError(value: string, other: string, max: number): string | undefined {
  const v = value.trim();
  if (!v) return other.trim() ? 'Enter both latitude and longitude, or neither' : undefined;
  if (!/^-?\d{1,3}(\.\d+)?$/.test(v) || Math.abs(Number(v)) > max) return `Enter a number between -${max} and ${max}, e.g. ${max === 90 ? '18.7606' : '73.8636'}`;
  return undefined;
}

/** A hub's slots that can still be booked, for the order form. */
function useOpenSlots(hubId: string | undefined) {
  return useQuery({
    queryKey: ['hub-slots', hubId ?? '', 'open'],
    queryFn: () => api.get<{ items: HubSlot[] }>(`/hubs/${hubId}/slots`),
    enabled: !!hubId,
    select: (d) => d.items.filter((s) => s.state === 'OPEN'),
  });
}

/** A customer's open hubs, for shipping an order from one. */
function useCustomerHubs(customerId: string | undefined) {
  return useQuery({
    queryKey: ['hubs', customerId ?? '', 'open'],
    queryFn: () => api.get<Page<Hub>>('/hubs', { ownerId: customerId, active: true, pageSize: 100 }),
    enabled: !!customerId,
    staleTime: 60_000,
  });
}

export function OrderNew() {
  const navigate = useNavigate();
  const types = useVehicleTypes();
  const typeByCode = new Map((types.data ?? []).map((t) => [t.code, t]));

  const form = useForm<OrderForm>(initialOrder(), (v) => {
    const type = typeByCode.get(v.vehicleType);
    const weight = Number(v.weightKg);
    const reporting = localInputToIso(v.reportingAt);
    const expected = localInputToIso(v.expectedDeliveryAt);
    const fromAddress = !v.hubCode;
    const toAddress = !(v.hubCode && v.transferTo);
    return errs<OrderForm>({
      customer: !v.customer && 'Choose a customer',
      pickupName: fromAddress && textError(v.pickupName, 2, 160),
      pickupAddress: fromAddress && textError(v.pickupAddress, 2, 300),
      pickupCity: fromAddress && textError(v.pickupCity, 2, 80),
      pickupState: fromAddress && !RE.state.test(v.pickupState) && 'Choose the pickup state',
      dropName: toAddress && textError(v.dropName, 2, 160),
      dropAddress: toAddress && textError(v.dropAddress, 2, 300),
      dropCity: toAddress && textError(v.dropCity, 2, 80),
      dropState: toAddress && !RE.state.test(v.dropState) && 'Choose the drop state',
      pickupLat: fromAddress && coordError(v.pickupLat, v.pickupLng, 90),
      pickupLng: fromAddress && coordError(v.pickupLng, v.pickupLat, 180),
      dropLat: toAddress && coordError(v.dropLat, v.dropLng, 90),
      dropLng: toAddress && coordError(v.dropLng, v.dropLat, 180),
      consigneePhone: phoneError(v.consigneePhone, false),
      material: textError(v.material, 2, 160),
      weightKg: intError(v.weightKg, 1, 80000) ?? (type && weight > type.payloadKg ? `A ${type.name} carries at most ${type.payloadKg.toLocaleString('en-IN')} kg` : undefined),
      packages: intError(v.packages, 1, 100000, false),
      volumeL: intError(v.volumeL, 1, 200000, false),
      declaredValue: intError(v.declaredValue, 0, 2_000_000_000, false),
      vehicleType: !v.vehicleType && 'Choose a vehicle type',
      reportingAt: !reporting && 'Enter the reporting date and time',
      expectedDeliveryAt: v.expectedDeliveryAt && (!expected ? 'Enter a valid date and time' : reporting && expected <= reporting ? 'Must be after the reporting time' : undefined),
      distanceKm: intError(v.distanceKm, 1, 6000, false),
      price: rupeesError(v.price, { required: false }) ?? undefined,
      cod: (!toAddress && v.cod.trim() ? 'Nothing is taken at the receiving hub of a transfer' : undefined) ?? rupeesError(v.cod, { required: false }) ?? undefined,
      notes: textError(v.notes, 0, 500, false),
    });
  });
  const v = form.values;
  const hubs = useCustomerHubs(v.customer?.id);
  const hub = (hubs.data?.items ?? []).find((h) => h.code === v.hubCode) ?? null;
  const toHub = hub ? ((hubs.data?.items ?? []).find((h) => h.code === v.transferTo && h.code !== hub.code) ?? null) : null;
  const slots = useOpenSlots(hub?.id);
  // Only slots that end after the pickup: the API refuses the others.
  const reportingIso = localInputToIso(v.reportingAt);
  const slotChoices = (slots.data ?? []).filter((s) => !reportingIso || new Date(s.endsAt) > new Date(reportingIso));

  // Live price from the customer's rate card once the lane is known.
  const lane = useDebounced(
    { customerId: v.customer?.id ?? '', originCity: hub ? hub.city.name : v.pickupCity.trim(), destCity: toHub ? toHub.city.name : v.dropCity.trim(), vehicleType: v.vehicleType, weightKg: /^\d+$/.test(v.weightKg) ? Number(v.weightKg) : 0, distanceKm: /^\d+$/.test(v.distanceKm) ? Number(v.distanceKm) : 0 },
    400,
  );
  const laneReady = !!lane.customerId && lane.originCity.length >= 2 && lane.destCity.length >= 2 && !!lane.vehicleType && lane.weightKg >= 1;
  const quote = useQuery({
    queryKey: ['quote', lane],
    queryFn: () => api.get<Quote>('/lane-rates/quote', { customerId: lane.customerId, originCity: lane.originCity, destCity: lane.destCity, vehicleType: lane.vehicleType, weightKg: lane.weightKg, distanceKm: lane.distanceKm || undefined }),
    enabled: laneReady,
    staleTime: 30_000,
  });

  const create = useAction(
    (f: OrderForm) =>
      api.post<Order>(
        '/orders',
        compact({
          customerId: f.customer?.id,
          // From a hub the API takes the pickup from the hub and refuses an address sent with it.
          ...(f.hubCode
            ? toHub
              ? { hubCode: f.hubCode, transferToHubCode: toHub.code }
              : { hubCode: f.hubCode, slotId: slotChoices.some((s) => s.slotId === f.slotId) ? f.slotId : undefined }
            : {
                pickupName: f.pickupName.trim(), pickupAddress: f.pickupAddress.trim(), pickupCity: f.pickupCity.trim(), pickupState: f.pickupState,
                pickupLat: f.pickupLat.trim() ? Number(f.pickupLat) : undefined,
                pickupLng: f.pickupLng.trim() ? Number(f.pickupLng) : undefined,
              }),
          // A transfer's drop is the receiving hub: the API takes it from the hub and refuses an address sent with it.
          ...(toHub
            ? {}
            : {
                dropName: f.dropName.trim(), dropAddress: f.dropAddress.trim(), dropCity: f.dropCity.trim(), dropState: f.dropState,
                dropLat: f.dropLat.trim() ? Number(f.dropLat) : undefined,
                dropLng: f.dropLng.trim() ? Number(f.dropLng) : undefined,
              }),
          consigneePhone: f.consigneePhone.trim(),
          material: f.material.trim(),
          weightKg: Number(f.weightKg),
          packages: f.packages ? Number(f.packages) : undefined,
          volumeL: f.volumeL ? Number(f.volumeL) : undefined,
          declaredValueRupees: f.declaredValue ? Number(f.declaredValue) : undefined,
          isHazmat: f.isHazmat, isOdc: f.isOdc,
          vehicleType: f.vehicleType,
          reportingAt: localInputToIso(f.reportingAt),
          expectedDeliveryAt: localInputToIso(f.expectedDeliveryAt),
          distanceKm: f.distanceKm ? Number(f.distanceKm) : undefined,
          pricePaise: f.price.trim() ? (parseRupees(f.price) ?? undefined) : undefined,
          codPaise: f.cod.trim() ? (parseRupees(f.cod) ?? undefined) : undefined,
          fareAtDrop: (!toHub && f.receiverPays) || undefined,
          notes: f.notes.trim(),
        }),
      ),
    { success: (o) => `Order ${o.orderNo} created`, onSuccess: (o) => navigate(`/orders/${o.id}`) },
  );

  // Console orders are intercity full truck loads: only the types the catalogue offers for that and still takes orders for.
  const typeOptions = (types.data ?? []).filter((t) => t.active && t.serviceTypes.includes('INTERCITY_FTL')).map((t) => ({ value: t.code, label: `${t.name} · up to ${t.payloadKg.toLocaleString('en-IN')} kg` }));

  return (
    <>
      <PageHeader title="New order" sub={<Link to="/orders">← Orders</Link>} />
      <form onSubmit={form.submit(create.run)} noValidate className="stack">
        <Card title="Customer">
          <PartyPicker
            label="Customer" roles={['CUSTOMER']} activeOnly required value={v.customer} error={form.errors.customer} hint="Only active customers can be booked."
            onChange={(c) => {
              form.set('customer', c);
              form.set('hubCode', '');
              form.set('slotId', '');
            }}
          />
          {(hubs.data?.items.length ?? 0) > 0 && (
            <SelectField
              label="Ship from"
              options={(hubs.data?.items ?? []).map((h) => ({ value: h.code, label: `${h.name} (${h.code}), ${h.city.name}` }))}
              placeholder="An address, entered below"
              value={v.hubCode}
              onChange={(e) => {
                form.set('hubCode', e.target.value);
                form.set('slotId', '');
                form.set('transferTo', '');
              }}
              hint="Choose one of the customer's stores or warehouses: the pickup is taken from it."
            />
          )}
          {hub && (hubs.data?.items.length ?? 0) > 1 && (
            <SelectField
              label="Deliver to"
              options={(hubs.data?.items ?? []).filter((h) => h.code !== hub.code).map((h) => ({ value: h.code, label: `${h.name} (${h.code}), ${h.city.name}` }))}
              placeholder="An address, entered below"
              value={toHub ? v.transferTo : ''}
              onChange={(e) => {
                form.set('transferTo', e.target.value);
                form.set('slotId', '');
              }}
              hint="A transfer between the customer's hubs (stock replenishment): the drop is the other hub, and its contact phone gets the delivery code."
              data-testid="order-transfer-to"
            />
          )}
          <ErrorBanner error={hubs.error} />
        </Card>
        <div className="grid-2">
          <Card title="Pickup">
            {hub ? (
              <div className="form-grid">
                <div className="span-2">
                  <Notice tone="info">
                    From <strong>{hub.name}</strong> ({hub.code}): {hub.addressLine}, {hub.city.name} {hub.pincode}
                  </Notice>
                </div>
                <TextField label="Reporting time" required type="datetime-local" value={v.reportingAt} onChange={(e) => form.set('reportingAt', e.target.value)} error={form.errors.reportingAt} />
                {!toHub && slotChoices.length > 0 && (
                  <SelectField
                    label="Delivery slot"
                    options={slotChoices.map((s) => ({ value: s.slotId, label: `${slotLabel(s)} (${s.capacity - s.taken} free${s.feePaise > 0 ? `, fee ${feeText(s.feePaise)}` : ''})` }))}
                    placeholder="No slot"
                    value={slotChoices.some((s) => s.slotId === v.slotId) ? v.slotId : ''}
                    onChange={(e) => form.set('slotId', e.target.value)}
                    hint="The window the customer chose; the order is expected by its end, and a slot's fee is added to the price as its own line. Full slots and slots past their cut-off are not listed."
                  />
                )}
                <ErrorBanner error={slots.error} />
              </div>
            ) : (
            <div className="form-grid">
              <TextField label="Pickup name" required value={v.pickupName} onChange={(e) => form.set('pickupName', e.target.value)} error={form.errors.pickupName} maxLength={160} placeholder="Plant or warehouse" />
              <TextField label="Pickup city" required value={v.pickupCity} onChange={(e) => form.set('pickupCity', e.target.value)} error={form.errors.pickupCity} maxLength={80} />
              <div className="span-2">
                <TextField label="Pickup address" required value={v.pickupAddress} onChange={(e) => form.set('pickupAddress', e.target.value)} error={form.errors.pickupAddress} maxLength={300} />
              </div>
              <SelectField label="Pickup state" required options={STATE_OPTIONS} placeholder="Choose…" value={v.pickupState} onChange={(e) => form.set('pickupState', e.target.value)} error={form.errors.pickupState} />
              <TextField label="Reporting time" required type="datetime-local" value={v.reportingAt} onChange={(e) => form.set('reportingAt', e.target.value)} error={form.errors.reportingAt} />
              <TextField label="Pickup latitude" inputMode="decimal" value={v.pickupLat} onChange={(e) => form.set('pickupLat', e.target.value)} error={form.errors.pickupLat} hint="Optional. With coordinates, an arrival marked far from the site is flagged." />
              <TextField label="Pickup longitude" inputMode="decimal" value={v.pickupLng} onChange={(e) => form.set('pickupLng', e.target.value)} error={form.errors.pickupLng} />
            </div>
            )}
          </Card>
          <Card title="Drop">
            {toHub ? (
              <div className="form-grid">
                <div className="span-2">
                  <Notice tone="info">
                    Transfer to <strong>{toHub.name}</strong> ({toHub.code}): {toHub.addressLine}, {toHub.city.name} {toHub.pincode}
                  </Notice>
                </div>
                <TextField label="Expected delivery" type="datetime-local" value={v.expectedDeliveryAt} onChange={(e) => form.set('expectedDeliveryAt', e.target.value)} error={form.errors.expectedDeliveryAt} />
                <TextField label="Distance (km)" inputMode="numeric" value={v.distanceKm} onChange={(e) => form.set('distanceKm', e.target.value)} error={form.errors.distanceKm} hint="Estimated from the two hubs if left blank." />
              </div>
            ) : (
            <div className="form-grid">
              <TextField label="Drop name" required value={v.dropName} onChange={(e) => form.set('dropName', e.target.value)} error={form.errors.dropName} maxLength={160} placeholder="Consignee" />
              <TextField label="Drop city" required value={v.dropCity} onChange={(e) => form.set('dropCity', e.target.value)} error={form.errors.dropCity} maxLength={80} />
              <div className="span-2">
                <TextField label="Drop address" required value={v.dropAddress} onChange={(e) => form.set('dropAddress', e.target.value)} error={form.errors.dropAddress} maxLength={300} />
              </div>
              <SelectField label="Drop state" required options={STATE_OPTIONS} placeholder="Choose…" value={v.dropState} onChange={(e) => form.set('dropState', e.target.value)} error={form.errors.dropState} />
              <TextField label="Consignee mobile" type="tel" inputMode="numeric" value={v.consigneePhone} onChange={(e) => form.set('consigneePhone', e.target.value)} error={form.errors.consigneePhone} maxLength={15} hint="Receives the delivery code for proof of delivery." />
              <TextField label="Expected delivery" type="datetime-local" value={v.expectedDeliveryAt} onChange={(e) => form.set('expectedDeliveryAt', e.target.value)} error={form.errors.expectedDeliveryAt} />
              <TextField label="Distance (km)" inputMode="numeric" value={v.distanceKm} onChange={(e) => form.set('distanceKm', e.target.value)} error={form.errors.distanceKm} hint="Used for per-km rates and e-way bill validity. Estimated from the coordinates if left blank." />
              <TextField label="Drop latitude" inputMode="decimal" value={v.dropLat} onChange={(e) => form.set('dropLat', e.target.value)} error={form.errors.dropLat} />
              <TextField label="Drop longitude" inputMode="decimal" value={v.dropLng} onChange={(e) => form.set('dropLng', e.target.value)} error={form.errors.dropLng} />
            </div>
            )}
          </Card>
        </div>
        <Card title="Load">
          <div className="form-grid form-grid-3">
            <TextField label="Material" required value={v.material} onChange={(e) => form.set('material', e.target.value)} error={form.errors.material} maxLength={160} />
            <TextField label="Weight (kg)" required inputMode="numeric" value={v.weightKg} onChange={(e) => form.set('weightKg', e.target.value)} error={form.errors.weightKg} />
            <TextField label="Packages" inputMode="numeric" value={v.packages} onChange={(e) => form.set('packages', e.target.value)} error={form.errors.packages} />
            <TextField label="Volume (litres)" inputMode="numeric" value={v.volumeL} onChange={(e) => form.set('volumeL', e.target.value)} error={form.errors.volumeL} hint="The space the goods take; route planning fits it to each vehicle's load space. 1 m³ is 1,000 litres." />
            <SelectField label="Vehicle type" required options={typeOptions} placeholder={types.isPending ? 'Loading…' : 'Choose…'} value={v.vehicleType} onChange={(e) => form.set('vehicleType', e.target.value)} error={form.errors.vehicleType} />
            <TextField label="Declared value (₹)" inputMode="numeric" value={v.declaredValue} onChange={(e) => form.set('declaredValue', e.target.value)} error={form.errors.declaredValue} hint="Whole rupees. Decides whether an e-way bill is required." />
            <div className="checks">
              <CheckField label="Hazardous goods" checked={v.isHazmat} onChange={(e) => form.set('isHazmat', e.target.checked)} />
              <CheckField label="Over-dimensional cargo (ODC)" checked={v.isOdc} onChange={(e) => form.set('isOdc', e.target.checked)} />
            </div>
          </div>
          <ErrorBanner error={types.error} onRetry={() => void types.refetch()} />
        </Card>
        <Card title="Price">
          <div className="form-grid">
            <TextField label="Price (₹)" inputMode="decimal" value={v.price} onChange={(e) => form.set('price', e.target.value)} error={form.errors.price} placeholder="Leave blank to use the lane rate" />
            <div className="quote" data-testid="quote">
              {!laneReady && <span className="muted">Fill customer, cities, vehicle type and weight to see the lane rate.</span>}
              {laneReady && quote.isPending && <span className="muted">Checking the rate card…</span>}
              {laneReady && quote.isError && <ErrorBanner error={quote.error} />}
              {laneReady && quote.data && !quote.data.found && <Notice tone="warn">No lane rate for this customer, lane and vehicle type. Enter a price.</Notice>}
              {laneReady && quote.data?.found && quote.data.pricePaise == null && (
                <Notice tone="warn">
                  This lane is priced per km ({formatPaise(quote.data.rate.ratePaise)} / km). Enter the distance to get a price.
                </Notice>
              )}
              {laneReady && quote.data?.found && quote.data.pricePaise != null && (
                <Notice tone="success">
                  Lane rate: <strong>{formatPaise(quote.data.pricePaise)}</strong> ({label(quote.data.rate.basis).toLowerCase()} at {formatPaise(quote.data.rate.ratePaise)}). Used if the price is left blank.
                </Notice>
              )}
            </div>
            <TextField
              label="Cash on delivery (₹)" inputMode="decimal" value={v.cod} onChange={(e) => form.set('cod', e.target.value)} error={form.errors.cod}
              hint="The goods' value the driver takes at the drop and you pay on to the customer. Leave blank if the goods are paid for." data-testid="order-cod"
            />
            <CheckField
              label="The receiver pays the fare at the drop" checked={v.receiverPays} onChange={(e) => form.set('receiverPays', e.target.checked)}
              hint="A cash order: the driver takes the fare at the drop, before the proof of delivery." data-testid="order-receiver-pays"
            />
            <div className="span-2">
              <TextAreaField label="Notes" rows={2} value={v.notes} onChange={(e) => form.set('notes', e.target.value)} error={form.errors.notes} maxLength={500} />
            </div>
          </div>
        </Card>
        <ErrorBanner error={create.error} />
        <div className="form-actions">
          <Link to="/orders" className="btn">
            Cancel
          </Link>
          <Button type="submit" className="btn btn-primary" pending={create.pending}>
            Create order
          </Button>
        </div>
      </form>
    </>
  );
}

