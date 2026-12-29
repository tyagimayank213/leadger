import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useFamily, useSave, useSpace, type Account } from '@/lib/data';
import { rupees } from '@/lib/format';
import { Button, Chips, Empty, ErrorNote, Hero, Loaded, Money, Screen, T } from '@/ui/kit';

export default function Receive() {
  const { id, amount } = useLocalSearchParams<{ id: string; amount: string }>();
  const space = useFamily().me?.personalSpaceId;
  const accounts = useSpace<Account[]>(space, 'accounts');
  const [accountId, setAccount] = useState<string>();
  const save = useSave<{ accountId?: string }>(`/spaces/${space}/incoming/${id}/accept`, { onDone: () => router.back() });
  const list = accounts.data?.filter((a) => a.status === 'active' && !a.isDebt) ?? [];
  return (
    <Screen title="Money for you" back footer={<><ErrorNote error={save.error} /><Button busy={save.isPending} disabled={!accountId} onPress={() => save.mutate({ accountId })}>Keep it here</Button></>}>
      <Hero><T size="small" tone="soft">For your personal use</T><Money value={amount} size="hero" /></Hero>
      <Loaded query={accounts}>{() => list.length ? <Chips label="Where will you keep it?" value={accountId} onChange={setAccount} options={list.map((a) => ({ value: a.id, label: `${a.name} · ${rupees(a.balance)}` }))} /> : <Empty icon="wallet-outline" title="Add a personal account first" note="Such as cash or your bank account. Only you will see it." action={<Button onPress={() => router.push({ pathname: '/account-new', params: { space } })}>Add account</Button>} />}</Loaded>
    </Screen>
  );
}
