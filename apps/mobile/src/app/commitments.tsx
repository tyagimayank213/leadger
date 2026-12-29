import { View } from 'react-native';
import { useFamily, useSpace, type Commitment } from '@/lib/data';
import { dayName, isZero, rupees } from '@/lib/format';
import { Bar, Card, Empty, Loaded, Money, Row, Screen, Section, T } from '@/ui/kit';
import { TO_CONFIRM } from '@/ui/money';

export default function Commitments() {
  const { family } = useFamily();
  const query = useSpace<Commitment[]>(family?.spaceId, 'commitments');
  const card = (c: Commitment) => <Card key={c.id}>
    <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}><View style={{ flex: 1 }}><T face="strong">{c.name}</T><T size="small" tone="soft">{c.leftCount ? `Ends ${dayName(c.endsOn)}` : 'Finished'}</T></View><View style={{ alignItems: 'flex-end' }}><Money value={c.monthly} /><T size="tiny" tone="soft">a month</T></View></Row>
    <Bar value={c.paidCount / c.instalments} label={`${c.paidCount} of ${c.instalments} paid`} />
    <Row style={{ justifyContent: 'space-between' }}><T size="small" tone="soft">{c.paidCount} of {c.instalments} paid</T><T size="small" tone="soft">{c.leftCount} left · {rupees(c.left)}</T></Row>
    {c.payout && <Row style={{ justifyContent: 'space-between' }}><T size="small">You get {rupees(c.payout)}</T>{c.saved && !isZero(c.saved) && <T size="small" tone="good">{rupees(c.saved)} gained so far</T>}</Row>}
    {c.needsReview && <T size="tiny" tone="warn" face="medium">{c.kind === 'loan' ? 'Interest rate and outstanding amount still needed' : TO_CONFIRM}</T>}
  </Card>;
  return (
    <Screen title="EMIs and committees" subtitle={family?.name} back refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <Loaded query={query}>{(rows) => {
        const live = rows.filter((c) => c.leftCount > 0);
        const group = (title: string, list: Commitment[]) => list.length > 0 && <><Section title={title} />{list.map(card)}</>;
        if (!rows.length) return <Empty icon="calendar-outline" title="Nothing here yet" note="EMIs, loans and committees appear here." />;
        return <>{group('Committees', live.filter((c) => c.kind === 'committee'))}{group('EMIs and loans', live.filter((c) => c.kind !== 'committee'))}{group('Finished', rows.filter((c) => c.leftCount === 0))}</>;
      }}</Loaded>
    </Screen>
  );
}
