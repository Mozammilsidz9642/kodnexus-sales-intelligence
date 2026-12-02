import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { useState, type FormEvent } from 'react';

export function InvitationSignIn({ client, onSession, onBack }: {
  client: SupabaseClient; onSession: (session: Session) => void; onBack: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email')).trim().toLowerCase();
    const token = String(form.get('token')).trim();
    const resend = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'resend';
    setPending(true);
    setError('');
    setNotice('');
    try {
      if (resend) {
        if (!event.currentTarget.querySelector<HTMLInputElement>('[name="email"]')?.reportValidity()) return;
        await client.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
        setNotice('If this address can receive a code, check your inbox. Ask your workspace admin to resend the invitation if needed.');
        return;
      }
      const response = await fetch('/api/v1/workspaces/invitations/verify', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, token }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result?.error?.message ?? 'Could not verify this code.');
        return;
      }
      const { data, error: sessionError } = await client.auth.setSession({
        access_token: result.access_token, refresh_token: result.refresh_token,
      });
      if (sessionError || !data.session) throw new Error('Could not start session');
      onSession(data.session);
    } catch {
      setError('Could not sign in with this code. Try again with a fresh code.');
    } finally {
      setPending(false);
    }
  }

  return <>
    <p>Enter the email address and one-time code from your workspace invitation.</p>
    <form className="auth-form" onSubmit={submit}>
      <label>Email<input name="email" type="email" autoComplete="email" required /></label>
      <label>Email code<input name="token" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,10}" required /></label>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <button type="submit" className="button button-primary" disabled={pending}>Verify email code</button>
      <button type="submit" value="resend" formNoValidate className="button button-quiet" disabled={pending}>Send a fresh code</button>
    </form>
    <button type="button" className="button button-quiet" onClick={onBack} disabled={pending}>Back to sign in</button>
  </>;
}
