import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useSave } from '@/lib/data';
import { today } from '@/lib/format';
import { AmountField, Button, Chips, ErrorNote, Field, Screen, T } from '@/ui/kit';

const TYPES = [['cash', 'Cash'], ['savings', 'Bank account'], ['credit_card', 'Credit card'], ['wallet', 'Wallet'], ['investment', 'Investment'], ['owed_to_us', 'Money with someone']] as const;
export default function NewAccount() {
  const { space } = useLocalSearchParams<{ space: string }>();
  const [type, setType] = useState<(typeof TYPES)[number][0]>('cash');
  const [name, setName] = useState('');
  const [opening, setOpening] = useState('');
  const [limit, setLimit] = useState('');
  const [bill, setBill] = useState('');
  const save = useSave<object>(`/spaces/${space}/accounts`, { onDone: () => router.back() });
  const card = type === 'credit_card';
  const billDay = Number(bill);
  const ready = name.trim() && (!card || (Number(limit) > 0 && Number.isInteger(billDay) && billDay >= 1 && billDay <= 31));
  return (
    <Screen title="Add account" back footer={<><ErrorNote error={save.error} /><Button busy={save.isPending} disabled={!ready} onPress={() => save.mutate({ name: name.trim(), type, openedOn: today(), opening: Number(opening) > 0 ? opening.replace(/\.$/, '') : undefined, card: card ? { limit, statementDay: billDay } : undefined })}>Add account</Button></>}>
      <Chips label="Type" value={type} onChange={setType} options={TYPES.map(([value, label]) => ({ value, label }))} />
      <Field label="Name" value={name} onChangeText={setName} placeholder={card ? 'HDFC card' : type === 'cash' ? 'Cash at home' : 'HDFC savings'} hint="Never enter card numbers, CVV or PIN." />
      <T size="small" tone="soft" face="medium">{card ? 'Owed on it now' : 'In it now'}</T>
      <AmountField value={opening} onChange={setOpening} />
      {card && <><Field label="Credit limit" keyboardType="number-pad" value={limit} onChangeText={(v) => setLimit(v.replace(/\D/g, ''))} /><Field label="Bill is made on day" keyboardType="number-pad" value={bill} maxLength={2} onChangeText={(v) => setBill(v.replace(/\D/g, ''))} placeholder="12" /></>}
    </Screen>
  );
}
