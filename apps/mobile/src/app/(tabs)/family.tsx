import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { useFamily, useSpace, type Plan, type PlanItem } from '@/lib/data';
import { dayName, isZero, rupees, share, thisMonth } from '@/lib/format';
import { Bar, Button, Card, Chips, Empty, Hero, Item, Loaded, Money, MonthPicker, Row, Screen, Section, T } from '@/ui/kit';
import { useTheme } from '@/ui/theme';

const note = (i: PlanItem) => {
  if (i.kind === 'running' && !isZero(i.paid)) return `${rupees(i.paid)} of ${rupees(i.planned)} used`;
  if (!i.done) return i.kind === 'saving' ? 'Set aside' : i.isCommittee ? 'Committee' : i.kind === 'commitment' ? 'EMI' : i.kind === 'running' ? 'Paid through the month' : '';
  if (!isZero(i.saved) && !i.saved.startsWith('-')) return `Paid ${rupees(i.paid)}, saved ${rupees(i.saved)}`;
  return i.paidOn ? `Paid on ${dayName(i.paidOn)}` : 'Paid';
};
export default function FamilyPlan() {
  const t = useTheme();
  const { family, can } = useFamily();
  const [month, setMonth] = useState(thisMonth());
  const [section, setSection] = useState<'expense' | 'salary'>('expense');
  const query = useSpace<Plan>(family?.spaceId, `plan?month=${month}`);
  const list = (title: string, items: PlanItem[]) => items.length > 0 && <View key={title} style={{ gap: 12 }}><Section title={title} /><Card>{items.map((i) => {
    const open = can('transactions.create') && (!i.done || i.kind === 'running');
    return <Item key={i.id} title={i.name} note={note(i)} onPress={open ? () => router.push({ pathname: '/pay', params: { id: i.id, month } }) : undefined}
      right={<Row gap={10}><Money value={i.kind === 'running' && !i.done ? i.left : i.planned} tone={i.done ? 'soft' : 'text'} /><Ionicons accessibilityLabel={i.done ? 'Done' : 'Not done'} name={i.done ? 'checkmark-circle' : 'ellipse-outline'} size={25} color={i.done ? t.good : t.faint} /></Row>} />;
  })}</Card></View>;
  return (
    <Screen title="Monthly plan" subtitle={family?.name} refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      {!family?.spaceId ? <Empty icon="people-outline" title="No family yet" note="Start or join a family to plan the month together." action={<Button onPress={() => router.push('/setup')}>Set up family</Button>} /> : <>
        <MonthPicker value={month} onChange={setMonth} />
        <Chips label="Show" value={section} onChange={setSection} options={[{ value: 'expense', label: 'Money out' }, { value: 'salary', label: 'Salary in' }]} />
        <Loaded query={query}>{(plan) => {
          const items = plan.items.filter((i) => i.section === section);
          const sum = plan[section];
          if (!items.length) return <Empty icon="list-outline" title="Nothing planned yet" note="Add the bills, EMIs and savings your family pays every month." />;
          return <>
            <Hero>
              <Row style={{ justifyContent: 'space-between' }}><View><T size="small" tone="soft">{section === 'expense' ? 'Left to pay' : 'Left to receive'}</T><Money value={sum.left} size="hero" /></View></Row>
              <Bar value={share(sum.paid, sum.planned)} label="Progress this month" />
              <Row style={{ justifyContent: 'space-between' }}><T size="small" tone="soft">{section === 'expense' ? 'Paid' : 'Received'} {rupees(sum.paid)}</T><T size="small" tone="soft">Planned {rupees(sum.planned)}</T></Row>
            </Hero>
            {section === 'salary' ? list('From each person', items) : <>{list('Cash', items.filter((i) => i.payMethod === 'cash'))}{list('Online', items.filter((i) => i.payMethod !== 'cash'))}</>}
          </>;
        }}</Loaded>
        {can('budgets.manage') && <Button kind="quiet" icon="add" onPress={() => router.push({ pathname: '/plan-new', params: { section } })}>Add a line</Button>}
      </>}
    </Screen>
  );
}
