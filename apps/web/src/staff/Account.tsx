import { useAuth, useUser } from '../auth';
import { api } from '../lib/api';
import { label } from '../lib/format';
import { Button, Card, ErrorBanner, Info, PageHeader, TextField, errs, useAction, useForm } from '../ui';

export function Account() {
  const user = useUser();
  const { signOut } = useAuth();
  const form = useForm({ current: '', next: '', confirm: '' }, (v) =>
    errs<typeof v>({
      current: !v.current && 'Enter your current password',
      next: v.next.length < 12 ? 'New password must be at least 12 characters' : v.next.length > 200 ? 'Password is too long' : v.next === v.current && 'Choose a password different from the current one',
      confirm: v.confirm !== v.next && 'The two new passwords do not match',
    }),
  );
  // Changing the password ends every session, including this one, so go back to the login page.
  const change = useAction((v: typeof form.values) => api.post('/auth/change-password', { currentPassword: v.current, newPassword: v.next }), {
    onSuccess: () => void signOut('Password changed. Sign in with your new password.'),
  });
  return (
    <>
      <PageHeader title="Account" />
      <div className="stack narrow">
        <Card title="Signed in as">
          <dl className="info-grid">
            <Info label="Name">{user.name}</Info>
            <Info label="Login">{user.email ?? user.phone ?? '—'}</Info>
            <Info label="Role">{label(user.role)}</Info>
          </dl>
          <button type="button" className="btn" onClick={() => void signOut()}>
            Log out
          </button>
        </Card>
        {user.email && (
          <Card title="Change password">
            <form noValidate className="stack-tight" onSubmit={form.submit(change.run)}>
              <TextField label="Current password" required type="password" autoComplete="current-password" value={form.values.current} onChange={(e) => form.set('current', e.target.value)} error={form.errors.current} maxLength={200} />
              <TextField label="New password" required type="password" autoComplete="new-password" value={form.values.next} onChange={(e) => form.set('next', e.target.value)} error={form.errors.next} maxLength={200} hint="At least 12 characters." />
              <TextField label="Repeat new password" required type="password" autoComplete="new-password" value={form.values.confirm} onChange={(e) => form.set('confirm', e.target.value)} error={form.errors.confirm} maxLength={200} />
              <ErrorBanner error={change.error} />
              <Button type="submit" className="btn btn-primary" pending={change.pending}>
                Change password
              </Button>
              <p className="muted small">You will be signed out everywhere and asked to sign in again.</p>
            </form>
          </Card>
        )}
      </div>
    </>
  );
}
