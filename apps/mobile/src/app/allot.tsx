import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useFamily, useSave, useSpace, type Account, type Member } from '@/lib/data';
import { rupees, today } from '@/lib/format';
import { AmountField, Button, Card, Chips, Empty, ErrorNote, Item, Loaded, Screen } from '@/ui/kit';

export default function Allot() {
  const { family } = useFamily();
  const members = useQuery({ queryKey: ['members', family?.id], queryFn: () => api<Member[]>(`/families/${family!.id}/members`), enabled: !!family });
  const accounts = useSpace<Account[]>(family?.spaceId, 'accounts');
  const [memberId, setMember] = useState<string>();
  const [accountId, setAccount] = useState<string>();
  const [amount, setAmount] = useState('');
  const save = useSave<object>(`/spaces/${family?.spaceId}/allotments`, { onDone: () => router.back() });
  const people = members.data?.filter((m) => m.status === 'active' && m.hasLogin) ?? [];
  const from = accounts.data?.filter((a) => a.status === 'active' && ['cash', 'savings', 'current', 'wallet'].includes(a.type)) ?? [];
  return (
    <Screen title="Give for personal use" back footer={<><ErrorNote error={save.error} /><Button busy={save.isPending} disabled={!memberId || !accountId || !(Number(amount) > 0)} onPress={() => save.mutate({ memberId, accountId, amount: amount.replace(/\.$/, ''), on: today() })}>Give money</Button></>}>
      <Card><Item icon="lock-closed-outline" title="Private once given" note="The family sees the amount given. How it is spent, and what is left, stays private to that person." /></Card>
      <Loaded query={members}>{() => people.length === 0 ? <Empty icon="person-add-outline" title="Nobody has joined yet" note="Invite someone from Members first." /> : <>
        <AmountField value={amount} onChange={setAmount} />
        <Chips label="To" value={memberId} onChange={setMember} options={people.map((m) => ({ value: m.id, label: m.isYou ? 'Me' : m.displayName }))} />
        <Chips label="From" value={accountId} onChange={setAccount} options={from.map((a) => ({ value: a.id, label: `${a.name} · ${rupees(a.balance)}` }))} />
      </>}</Loaded>
    </Screen>
  );
}
