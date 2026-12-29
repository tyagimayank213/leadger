import { router } from 'expo-router';
import { useFamily, useMe, useSpace, type Summary } from '@/lib/data';
import { thisMonth } from '@/lib/format';
import { Card, IconButton, Item, Loaded, Screen, Section } from '@/ui/kit';
import { AccountList, FlowChart, SpendingCard, SummaryHero } from '@/ui/money';

export default function Personal() {
  const me = useMe();
  const space = useFamily().me?.personalSpaceId;
  const summary = useSpace<Summary>(space, `summary?month=${thisMonth()}`);
  return (
    <Screen title="Personal" subtitle="Only you can see this" refreshing={summary.isRefetching} onRefresh={() => void summary.refetch()} right={space ? <IconButton icon="add" label="Add a transaction" onPress={() => router.push({ pathname: '/add', params: { space } })} /> : undefined}>
      <Loaded query={me}>{() => <Loaded query={summary}>{(s) => <>
        <SummaryHero title="My money" summary={s} note="Your family and its admins cannot see this" />
        <Section title="My accounts" />
        {space && <AccountList spaceId={space} canAdd />}
        <SpendingCard summary={s} />
        <FlowChart months={s.months} />
        <Card><Item icon="swap-vertical-outline" title="My transactions" onPress={() => router.navigate({ pathname: '/activity', params: { show: 'personal' } })} /></Card>
      </>}</Loaded>}</Loaded>
    </Screen>
  );
}
