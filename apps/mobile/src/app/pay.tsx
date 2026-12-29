import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { useFamily, useSave, useSpace, type Account, type Plan } from '@/lib/data';
import { monthName, rupees, today } from '@/lib/format';
import { AmountField, Button, Card, Chips, DayPicker, ErrorNote, Loaded, Screen, T } from '@/ui/kit';

export default function Pay() {
  const { id, month } = useLocalSearchParams<{ id: string; month: string }>();
  const { family } = useFamily();
  const plan = useSpace<Plan>(family?.spaceId, `plan?month=${month}`);
  const accounts = useSpace<Account[]>(family?.spaceId, 'accounts');
  const item = plan.data?.items.find((i) => i.id === id);
  const [amount, setAmount] = useState('');
  const [accountId, setAccount] = useState<string>();
  const [on, setOn] = useState(today());
  useEffect(() => { if (item) setAmount((Number(item.left) > 0 ? item.left : '').replace(/\.00$/, '')); }, [item?.id]);
  const save = useSave<object>(`/spaces/${family?.spaceId}/plan/${id}/pay`, { onDone: () => router.back() });
  const saving = item?.kind === 'saving';
  const income = item?.section === 'salary';
  const usable = accounts.data?.filter((a) => a.status === 'active' && !['owed_to_us', 'savings_used', 'committee'].includes(a.type) && (!income || !a.isDebt)) ?? [];
  return (
    <Screen title={item?.name ?? 'Pay'} subtitle={monthName(month)} back
      footer={<><ErrorNote error={save.error} /><Button busy={save.isPending} disabled={!item || !(Number(amount) > 0) || (!saving && !accountId)} onPress={() => save.mutate({ month, amount: amount.replace(/\.$/, ''), accountId: saving ? undefined : accountId, on })}>{saving ? 'Set aside' : income ? 'Mark as received' : 'Mark as paid'}</Button></>}>
      <Loaded query={plan}>{() => <>
        <AmountField value={amount} onChange={setAmount} />
        {item && <T size="small" tone="soft" style={{ textAlign: 'center' }}>Planned {rupees(item.planned)}{item.kind === 'running' ? `, used ${rupees(item.paid)}` : ''}</T>}
        {item?.isCommittee && <Card><T size="small" tone="soft">Enter what you actually paid. Anything below {rupees(item.planned)} is counted as your gain.</T></Card>}
        {saving ? <Card><T size="small" tone="soft">The money stays in your account. The app marks it as set aside.</T></Card> : <Chips label={income ? 'Received in' : 'Paid from'} value={accountId} onChange={setAccount} options={usable.map((a) => ({ value: a.id, label: `${a.name} · ${rupees(a.balance)}` }))} />}
        <DayPicker value={on} onChange={setOn} />
      </>}</Loaded>
    </Screen>
  );
}
