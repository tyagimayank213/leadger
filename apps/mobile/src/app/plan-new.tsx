import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useFamily, useSave } from '@/lib/data';
import { AmountField, Button, Chips, ErrorNote, Field, Screen } from '@/ui/kit';

export default function NewLine() {
  const { section = 'expense' } = useLocalSearchParams<{ section?: 'expense' | 'salary' }>();
  const { family } = useFamily();
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [kind, setKind] = useState<'bill' | 'running' | 'saving'>('bill');
  const [payMethod, setMethod] = useState<'cash' | 'online'>('online');
  const save = useSave<object>(`/spaces/${family?.spaceId}/plan`, { onDone: () => router.back() });
  const out = section === 'expense';
  return (
    <Screen title="Add to monthly plan" subtitle="Repeats every month" back footer={<><ErrorNote error={save.error} /><Button busy={save.isPending} disabled={!name.trim() || !(Number(amount) > 0)} onPress={() => save.mutate({ section, name: name.trim(), amount: amount.replace(/\.$/, ''), ...(out ? { kind, payMethod } : { kind: 'transfer' }) })}>Add</Button></>}>
      <AmountField value={amount} onChange={setAmount} />
      <Field label={out ? 'What is it?' : 'Who pays it in?'} value={name} onChangeText={setName} />
      {out && <><Chips label="How is it paid?" value={kind} onChange={setKind} options={[{ value: 'bill', label: 'Once a month' }, { value: 'running', label: 'Little by little' }, { value: 'saving', label: 'Set aside as savings' }]} /><Chips label="Paid by" value={payMethod} onChange={setMethod} options={[{ value: 'online', label: 'Online' }, { value: 'cash', label: 'Cash' }]} /></>}
    </Screen>
  );
}
