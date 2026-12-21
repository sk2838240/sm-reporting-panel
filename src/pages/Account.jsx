import { useState } from 'react';
import { KeyRound, Mail, ShieldCheck } from 'lucide-react';
import supabase from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { Badge, Button, Card, Field, Input, useToast } from '../components/ui';
import { ROLE_COLOR, ROLE_LABEL } from '../lib/constants';
import { MIN_PASSWORD_LENGTH, validatePasswordChange } from '../lib/password';

// Self-service account page. Invite emails hand out a temporary password and
// tell the recipient to change it — before this page existed there was nowhere
// to do that outside the recovery flow, so temp passwords lived forever.
// updateUser({ password }) works against the active session; no current-password
// prompt is required by Supabase for a signed-in user.
export default function Account() {
  const { profile } = useAuth();
  const { push } = useToast();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    // Shared policy — the recovery page validates through the same helper.
    const invalid = validatePasswordChange(password, confirm);
    if (invalid) { push(invalid, 'error'); return; }
    setSaving(true);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) { push(error.message, 'error'); return; }
      push('Password updated', 'success');
      setPassword('');
      setConfirm('');
    } catch (err) {
      // Without this the button stays disabled reading "Updating..." forever.
      push(err?.message || 'Could not update your password. Please try again.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className='max-w-lg mx-auto'>
      <div className='mb-6'>
        <h1 className='text-2xl font-bold text-slate-900 dark:text-slate-100'>Account</h1>
        <p className='text-sm text-slate-500 dark:text-slate-400'>Your sign-in details and password.</p>
      </div>

      <Card className='p-5 mb-4'>
        <div className='flex items-center gap-3'>
          <div className='flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400'>
            <ShieldCheck className='w-5 h-5' />
          </div>
          <div className='min-w-0'>
            <div className='text-sm font-semibold text-slate-800 dark:text-slate-200 truncate'>{profile?.full_name || '—'}</div>
            <div className='text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 min-w-0'>
              <Mail className='w-3 h-3 shrink-0' /> <span className='truncate'>{profile?.email}</span>
            </div>
          </div>
          <Badge color={ROLE_COLOR[profile?.role] || 'slate'} className='ml-auto shrink-0'>
            {ROLE_LABEL[profile?.role] || profile?.role || 'Unknown'}
          </Badge>
        </div>
      </Card>

      <Card className='p-5'>
        <h2 className='text-[15px] font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-1'>
          <KeyRound className='w-4 h-4' /> Change password
        </h2>
        <p className='text-xs text-slate-500 dark:text-slate-400 mb-4'>Use at least {MIN_PASSWORD_LENGTH} characters. If you ever lose your password, the “Forgot password?” link on the sign-in page works too.</p>
        <form onSubmit={submit} className='space-y-4'>
          <Field label='New password'>
            <Input type='password' value={password} onChange={(e) => setPassword(e.target.value)} autoComplete='new-password' placeholder='New password' />
          </Field>
          <Field label='Confirm new password'>
            <Input type='password' value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete='new-password' placeholder='Confirm password' />
          </Field>
          <Button type='submit' disabled={saving} className='w-full'>{saving ? 'Updating...' : 'Update password'}</Button>
        </form>
      </Card>
    </div>
  );
}