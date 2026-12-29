import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useFamily, useSave, useSpace, type Account, type Category } from '@/lib/data';
import { rupees, today } from '@/lib/format';
import { AmountField, Button, Chips, DayPicker, Empty, ErrorNote, Field, Loaded, Screen } from '@/ui/kit';

export default function Add() {
  const { space } = useLocalSearchParams<{ space: string }>();
  const { family } = useFamily();
  const accounts = useSpace<Account[]>(space, 'accounts');
  const categories = useSpace<Category[]>(space, 'categories');
  const [kind, setKind] = useState<'expense' | 'income' | 'transfer'>('expense');
  const [amount, setAmount] = useState('');
  const [accountId, setAccount] = useState<string>();
  const [toAccountId, setTo] = useState<string>();
  const [categoryId, setCategory] = useState<string>();
  const [description, setDescription] = useState('');
  const [on, setOn] = useState(today());
  const save = useSave<object>(`/spaces/${space}/transactions`, { onDone: () => router.back() });
  const live = accounts.data?.filter((a) => a.status === 'active') ?? [];
  const spend = live.filter((a) => (kind === 'transfer' ? true : !['owed_to_us', 'savings_used', 'committee'].includes(a.type)));
  const label = (a: Account) => ({ value: a.id, label: `${a.name} · ${rupees(a.balance)}` });
  const ready = Number(amount) > 0 && accountId && (kind === 'transfer' ? toAccountId && toAccountId !== accountId : categoryId);
  const fallback = kind === 'transfer' ? 'Transfer' : categories.data?.find((c) => c.id === categoryId)?.name;
  return (
    <Screen title="Add" subtitle={space === family?.spaceId ? `${family?.name}, visible to the family` : 'Personal, only you can see it'} back
      footer={live.length ? <><ErrorNote error={save.error} /><Button busy={save.isPending} disabled={!ready} onPress={() => save.mutate({ kind, amount: amount.replace(/\.$/, ''), accountId, on, description: description.trim() || fallback, ...(kind === 'transfer' ? { toAccountId } : { categoryId }) })}>Save</Button></> : undefined}>
      <Loaded query={accounts}>{() => live.length === 0 ? <Empty icon="wallet-outline" title="Add an account first" note="Such as cash or a bank account, so the app knows where the money moves." action={<Button onPress={() => router.replace({ pathname: '/account-new', params: { space } })}>Add account</Button>} /> : <>
        <Chips label="Type" value={kind} onChange={(k) => { setKind(k); setCategory(undefined); setAccount(undefined); setTo(undefined); }} options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Transfer' }]} />
        <AmountField autoFocus value={amount} onChange={setAmount} />
        {kind !== 'transfer' && <Chips label="Category" value={categoryId} onChange={setCategory} options={(categories.data ?? []).filter((c) => c.kind === kind).map((c) => ({ value: c.id, label: c.name }))} />}
        <Chips label={kind === 'income' ? 'Received in' : kind === 'expense' ? 'Paid from' : 'From'} value={accountId} onChange={setAccount} options={spend.map(label)} />
        {kind === 'transfer' && <Chips label="To (choose a card to pay its bill)" value={toAccountId} onChange={setTo} options={live.filter((a) => a.id !== accountId).map(label)} />}
        <Field label="Note" value={description} onChangeText={setDescription} placeholder={fallback ?? 'What was it for?'} />
        <DayPicker value={on} onChange={setOn} />
      </>}</Loaded>
    </Screen>
  );
}
