import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { type EmbedSettings, originsError, originsFrom, pickerSnippet } from '../lib/embed';
import { Button, ConfirmButton, CopyField, ErrorBanner, Notice, QueryView, TextAreaField, errs, useAction, useForm } from '../ui';

function SitesForm({ clientId, settings }: { clientId: string; settings: EmbedSettings }) {
  const blank = { sites: settings.embedOrigins.join('\n') };
  const form = useForm(blank, (v) => errs<typeof v>({ sites: originsError(v.sites) }));
  const save = useAction((v: typeof blank) => api.patch<EmbedSettings>(`/api-clients/${clientId}/embed`, { origins: originsFrom(v.sites) }), { success: 'Sites saved' });
  return (
    <form noValidate onSubmit={form.submit(save.run)} className="stack" data-testid="embed-sites">
      <TextAreaField label="Sites allowed to show the picker" rows={3} value={form.values.sites} onChange={(e) => form.set('sites', e.target.value)} error={form.errors.sites}
        hint="One per line, as the shopper sees it: https://shop.example.in. Pages on other sites cannot use the key." data-testid="embed-sites-input" />
      <ErrorBanner error={save.error} />
      <div><Button type="submit" className="btn" pending={save.pending} data-testid="embed-sites-save">Save sites</Button></div>
    </form>
  );
}

/**
 * The checkout slot picker a store embeds (PRD STF-3; task L34): the publishable key, the sites allowed to use it, and
 * the code to paste. The key is not secret: it can only list slots and hold one, from the listed sites.
 */
export function EmbedPickerSection({ clientId }: { clientId: string }) {
  const query = useQuery({ queryKey: ['embed', clientId], queryFn: () => api.get<EmbedSettings>(`/api-clients/${clientId}/embed`) });
  const issue = useAction(() => api.post<EmbedSettings>(`/api-clients/${clientId}/embed/key`, {}), { success: 'Picker key issued' });
  return (
    <div className="stack" data-testid="embed-picker">
      <h3>Checkout slot picker</h3>
      <QueryView query={query}>
        {(s) => (
          <>
            <SitesForm key={s.embedOrigins.join(',')} clientId={clientId} settings={s} />
            {s.embedKey ? (
              <>
                <CopyField label="Code for the store's checkout page" value={pickerSnippet(window.location.origin, s.embedKey)} testId="embed-snippet" />
                <p className="muted small">
                  The picker writes the hold, the slot and the slot's hub into <span className="mono">delivery_hold</span>, <span className="mono">delivery_slot</span> and <span className="mono">delivery_hub</span>; the store's server sends them as <span className="mono">slotHoldId</span>, <span className="mono">slotId</span> and <span className="mono">hubCode</span> with the order. Restyle it with CSS variables such as <span className="mono">--lms-accent</span>.
                </p>
                <CopyField label="Code for a Shopify cart page (with the store connector)" value={pickerSnippet(window.location.origin, s.embedKey, 'shopify')} testId="embed-snippet-shopify" />
                <div>
                  <ConfirmButton label="Replace the key" title="Replace the picker key?" message="Pages with the old key stop showing slots at once, until the store pastes the new code." confirmLabel="Replace" danger
                    action={() => api.post(`/api-clients/${clientId}/embed/key`, {})} success="Picker key replaced" />
                </div>
              </>
            ) : (
              <div>
                {s.embedOrigins.length === 0 && <Notice>List the store's site first: the key works only there.</Notice>}
                <ErrorBanner error={issue.error} />
                <Button type="button" className="btn btn-primary" pending={issue.pending} onClick={() => issue.run()} data-testid="embed-issue">Issue the picker key</Button>
              </div>
            )}
          </>
        )}
      </QueryView>
    </div>
  );
}
