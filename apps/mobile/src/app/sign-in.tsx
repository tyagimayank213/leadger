import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { View } from 'react-native';
import { z } from 'zod';
import { signIn, signUp } from '@/lib/api';
import { Button, ErrorNote, Field, IconBadge, Screen, T } from '@/ui/kit';

const email = z.email('Enter a valid email address');
const In = z.object({ fullName: z.string(), email, password: z.string().min(1, 'Enter your password') });
const Up = z.object({ fullName: z.string().trim().min(1, 'Enter your name'), email, password: z.string().min(10, 'Use at least 10 characters') });

export default function SignIn() {
  const [isNew, setNew] = useState(false);
  const [error, setError] = useState<unknown>();
  const { control, handleSubmit, formState, clearErrors } = useForm({ defaultValues: { fullName: '', email: '', password: '' }, resolver: (v, c, o) => zodResolver(isNew ? Up : In)(v, c, o) });
  const submit = handleSubmit(async (v) => {
    setError(undefined);
    const login = { email: v.email.trim(), password: v.password };
    try { await (isNew ? signUp({ ...login, fullName: v.fullName.trim() }) : signIn(login)); } catch (e) { setError(e); }
  });
  return (
    <Screen title="">
      <View style={{ gap: 12, marginTop: 20, marginBottom: 14 }}>
        <IconBadge icon="git-merge-outline" />
        <T size="hero">FamilyFlow</T>
        <T tone="soft">See where your family's money is, what it is for, and where it goes. What's yours stays private.</T>
      </View>
      {isNew && <Controller control={control} name="fullName" render={({ field, fieldState }) => <Field label="Your name" autoComplete="name" value={field.value} onChangeText={field.onChange} error={fieldState.error?.message} />} />}
      <Controller control={control} name="email" render={({ field, fieldState }) => <Field label="Email" autoCapitalize="none" autoComplete="email" keyboardType="email-address" value={field.value} onChangeText={field.onChange} error={fieldState.error?.message} />} />
      <Controller control={control} name="password" render={({ field, fieldState }) => <Field label="Password" secureTextEntry autoComplete={isNew ? 'new-password' : 'current-password'} value={field.value} onChangeText={field.onChange} onSubmitEditing={() => void submit()} error={fieldState.error?.message} hint={isNew ? 'At least 10 characters' : undefined} />} />
      <ErrorNote error={error} />
      <Button busy={formState.isSubmitting} onPress={() => void submit()}>{isNew ? 'Create account' : 'Sign in'}</Button>
      <Button kind="quiet" onPress={() => { setNew(!isNew); setError(undefined); clearErrors(); }}>{isNew ? 'I already have an account' : 'Create a new account'}</Button>
    </Screen>
  );
}
