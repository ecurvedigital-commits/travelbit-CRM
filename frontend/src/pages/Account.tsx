import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { useAuth } from '../contexts/AuthContext';
import { api } from '../services/api';
import { Card, Field, Input, PageHeader, useToast } from '../components/ui';

const schema = z
  .object({
    currentPassword: z.string().min(1, 'Required'),
    newPassword: z.string().min(10, 'Use at least 10 characters').regex(/[A-Za-z]/, 'Include a letter').regex(/\d/, 'Include a number'),
    confirm: z.string(),
  })
  .refine((v) => v.newPassword === v.confirm, { message: 'Passwords do not match', path: ['confirm'] });
type Form = z.infer<typeof schema>;

export default function Account() {
  const { user, logout } = useAuth();
  const toast = useToast();
  const { register, handleSubmit, formState, reset } = useForm<Form>({ resolver: zodResolver(schema) });
  const submit = handleSubmit(async (v) => {
    try {
      await api.post('/auth/change-password', { currentPassword: v.currentPassword, newPassword: v.newPassword });
      reset();
      toast.success('Password changed. Please sign in again.');
      await logout();
    } catch (e) {
      toast.error(e);
    }
  });
  return (
    <div className="max-w-2xl">
      <PageHeader eyebrow="Account" title={user?.name} subtitle={`${user?.email} · ${user?.roleLabel}`} />
      <Card title="Change password">
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
          <Field label="Current password" error={formState.errors.currentPassword?.message} className="sm:col-span-2">
            <Input type="password" autoComplete="current-password" {...register('currentPassword')} />
          </Field>
          <Field label="New password" error={formState.errors.newPassword?.message}>
            <Input type="password" autoComplete="new-password" {...register('newPassword')} />
          </Field>
          <Field label="Confirm new password" error={formState.errors.confirm?.message}>
            <Input type="password" autoComplete="new-password" {...register('confirm')} />
          </Field>
          <div className="sm:col-span-2">
            <button className="btn-forest" disabled={formState.isSubmitting}>
              Update password
            </button>
          </div>
        </form>
      </Card>
    </div>
  );
}
