import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { useFamily, useSave, useSpace, type Savings } from '@/lib/data';
import { isZero, rupees } from '@/lib/format';
import { Button, Card, Chips, Empty, ErrorNote, Field, Hero, Item, Loaded, Money, Screen, Section, T } from '@/ui/kit';
import { TO_CONFIRM, accountIcon, accountKind } from '@/ui/money';

export default function SavingsScreen() {
  const { family, can } = useFamily();
  const query = useSpace<Savings>(family?.spaceId, 'savings');
  const [side, setSide] = useState<'pots' | 'places'>('pots');
  const [name, setName] = useState('');
  const add = useSave<{ name: string }>(`/spaces/${family?.spaceId}/savings`, { onDone: () => setName('') });
  return (
    <Screen title="Savings" subtitle={family?.name} back refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <Loaded query={query}>{(data) => <>
        <Hero><T size="small" tone="soft">Set aside in total</T><Money value={data.total} size="hero" />{!isZero(data.stillToCome) && <T size="small" tone="soft">Includes {rupees(data.stillToCome)} still to come, such as committee payouts</T>}</Hero>
        <Chips label="Look at the money by" value={side} onChange={setSide} options={[{ value: 'pots', label: 'What it is for' }, { value: 'places', label: 'Where it is' }]} />
        {!data.groups.length && <Empty icon="file-tray-stacked-outline" title="No savings yet" note="Create a pot for something you are saving for." />}
        {data.groups.map((g) => {
          const off = Number(g.difference);
          const rows = side === 'pots' ? g.pots : g.places;
          return <View key={g.name ?? 'none'} style={{ gap: 10 }}>
            <Section title={g.name ?? 'Other'} right={<Money value={side === 'pots' ? g.setAside : g.found} />} />
            <Card>
              {side === 'pots' ? g.pots.map((p) => <Item key={p.id} title={p.name} note={p.target ? `Goal ${rupees(p.target)}` : undefined} badge={p.needsReview ? TO_CONFIRM : undefined} right={<Money value={p.amount} />} onPress={() => router.push({ pathname: '/pot', params: { id: p.id } })} />)
                : g.places.map((p) => <Item key={p.id} icon={accountIcon[p.kind]} title={p.name} note={accountKind[p.kind]} badge={p.needsReview ? TO_CONFIRM : undefined} right={<Money value={p.amount} />} />)}
              {!rows.length && <T size="small" tone="soft">Nothing here</T>}
              <T size="small" tone={off < -1 ? 'warn' : 'soft'}>{Math.abs(off) < 1 ? 'Both sides match' : off > 0 ? `${rupees(g.difference)} here is not set aside for anything` : `${rupees(g.difference.replace('-', ''))} less than what is set aside`}</T>
            </Card>
          </View>;
        })}
        {can('budgets.manage') && <Card><T face="strong">New pot</T><Field label="What is it for?" value={name} onChangeText={setName} /><ErrorNote error={add.error} /><Button kind="quiet" busy={add.isPending} disabled={!name.trim()} onPress={() => add.mutate({ name: name.trim() })}>Create pot</Button></Card>}
      </>}</Loaded>
    </Screen>
  );
}
