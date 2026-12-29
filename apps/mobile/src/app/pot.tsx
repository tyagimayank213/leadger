import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useFamily, useSave, useSpace, type Savings } from '@/lib/data';
import { dayName } from '@/lib/format';
import { AmountField, Button, Card, Chips, ErrorNote, Field, Hero, Item, Loaded, Money, Screen, T } from '@/ui/kit';

const words = { opening: 'Starting amount', deposit: 'Added', withdrawal: 'Used', return: 'Put back', correction: 'Correction' } as const;
export default function PotScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { family, can } = useFamily();
  const savings = useSpace<Savings>(family?.spaceId, 'savings');
  const history = useSpace<{ id: string; kind: keyof typeof words; amount: string; reason: string | null; at: string }[]>(family?.spaceId, `savings/${id}/movements`);
  const pot = savings.data?.groups.flatMap((g) => g.pots).find((p) => p.id === id);
  const [kind, setKind] = useState<'deposit' | 'withdrawal' | 'return'>('deposit');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const save = useSave<object>(`/spaces/${family?.spaceId}/savings/${id}/move`, { onDone: () => { setAmount(''); setReason(''); } });
  const options = [{ value: 'deposit' as const, label: 'Add' }, ...(can('withdrawals.approve') ? [{ value: 'withdrawal' as const, label: 'Use' }] : []), { value: 'return' as const, label: 'Put back' }];
  return (
    <Screen title={pot?.name ?? 'Savings pot'} back>
      {pot && <Hero><T size="small" tone="soft">In this pot</T><Money value={pot.amount} size="hero" /></Hero>}
      {can('transactions.create') && <Card>
        <Chips label="What happened?" value={kind} onChange={setKind} options={options} />
        <AmountField value={amount} onChange={setAmount} />
        <Field label={kind === 'withdrawal' ? 'What is it for?' : 'Note (optional)'} value={reason} onChangeText={setReason} />
        <T size="small" tone="soft">This changes what the money is set aside for. It does not move money between accounts.</T>
        <ErrorNote error={save.error} />
        <Button busy={save.isPending} disabled={!Number(amount) || (kind === 'withdrawal' && !reason.trim())} onPress={() => save.mutate({ kind, amount: amount.replace(/\.$/, ''), reason: reason.trim() || undefined })}>Save</Button>
      </Card>}
      <Loaded query={history}>{(rows) => <Card>{rows.map((m) => <Item key={m.id} title={words[m.kind]} note={[m.reason, dayName(m.at.slice(0, 10))].filter(Boolean).join(' · ')} right={<Money value={m.amount} sign tone={m.amount.startsWith('-') ? 'warn' : 'good'} />} />)}</Card>}</Loaded>
      <Button kind="quiet" onPress={() => router.back()}>Done</Button>
    </Screen>
  );
}
