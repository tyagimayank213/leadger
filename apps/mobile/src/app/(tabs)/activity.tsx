import { useLocalSearchParams } from 'expo-router';
import { useDeferredValue, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useFamily, useSave, useSpace, type Transaction } from '@/lib/data';
import { dayName, rupees, thisMonth } from '@/lib/format';
import { Button, Card, Chips, Empty, ErrorNote, Field, Loaded, MonthPicker, Screen, T } from '@/ui/kit';
import { TransactionRow } from '@/ui/money';

export default function Activity() {
  const params = useLocalSearchParams<{ show?: string }>();
  const { me, family, can } = useFamily();
  const [show, setShow] = useState<'family' | 'personal'>('family');
  useEffect(() => { if (params.show === 'personal') setShow('personal'); }, [params.show]);
  const [month, setMonth] = useState(thisMonth());
  const [q, setQ] = useState('');
  const search = useDeferredValue(q.trim());
  const [open, setOpen] = useState<Transaction>();
  const [reason, setReason] = useState('');
  const isFamily = show === 'family' && !!family?.spaceId;
  const space = isFamily ? family.spaceId : me?.personalSpaceId;
  const query = useSpace<Transaction[]>(space, `transactions?limit=100&month=${month}${search ? `&q=${encodeURIComponent(search)}` : ''}`);
  const reverse = useSave<{ reason: string }>(`/spaces/${space}/transactions/${open?.id}/reverse`, { onDone: () => { setOpen(undefined); setReason(''); } });
  const pick = (item: Transaction) => { reverse.reset(); setReason(''); setOpen(open?.id === item.id ? undefined : item); };
  return (
    <Screen title="Transactions" refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      {family?.spaceId && <Chips label="Show" value={show} onChange={(v) => { setShow(v); setOpen(undefined); }} options={[{ value: 'family', label: 'Family' }, { value: 'personal', label: 'Personal' }]} />}
      <MonthPicker value={month} onChange={setMonth} />
      <Field label="Search" value={q} onChangeText={setQ} placeholder="Milk, petrol, rent" />
      <Loaded query={query}>{(rows) => {
        if (!rows.length) return <Empty icon="receipt-outline" title="Nothing here" note={search ? 'No transaction matches your search this month.' : 'Transactions you record this month appear here.'} />;
        const days = [...new Set(rows.map((r) => r.on))].sort().reverse();
        return days.map((day) => <View key={day} style={{ gap: 8 }}><T size="small" tone="soft" face="medium">{dayName(day)}</T><Card>{rows.filter((r) => r.on === day).map((r) => <View key={r.id} style={{ gap: 10 }}>
          <TransactionRow item={r} onPress={() => pick(r)} />
          {open?.id === r.id && <View style={{ gap: 10, paddingBottom: 8 }}>
            {r.notes && <T size="small" tone="soft">{r.notes}</T>}
            {r.type === 'opening' ? <T size="small" tone="soft">This came with your starting balances.</T> : r.reversed || r.isReversal ? <T size="small" tone="soft">This entry and its reversal cancel each other out.</T> : (!isFamily || can('transactions.reverse')) && <>
              <Field label="Why undo this?" value={reason} onChangeText={setReason} placeholder="Wrong amount" hint="The original stays in your history with an opposite entry." />
              <ErrorNote error={reverse.error} />
              <Button kind="danger" busy={reverse.isPending} disabled={reason.trim().length < 3} onPress={() => reverse.mutate({ reason: reason.trim() })}>{`Undo ${rupees(r.amount)}`}</Button>
            </>}
          </View>}
        </View>)}</Card></View>);
      }}</Loaded>
    </Screen>
  );
}
