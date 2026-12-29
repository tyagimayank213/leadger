import { router } from 'expo-router';
import { View } from 'react-native';
import { useFamily, useMe, useSpace, type Plan, type Savings, type Summary } from '@/lib/data';
import { isZero, monthName, rupees, share, thisMonth } from '@/lib/format';
import { Bar, Button, Card, Empty, IconButton, Item, Loaded, Money, Row, Screen, Section, T } from '@/ui/kit';
import { FlowChart, SummaryHero } from '@/ui/money';

export default function Home() {
  const meQuery = useMe();
  const { me, family } = useFamily();
  const month = thisMonth();
  const summary = useSpace<Summary>(family?.spaceId, `summary?month=${month}`);
  const plan = useSpace<Plan>(family?.spaceId, `plan?month=${month}`);
  const savings = useSpace<Savings>(family?.spaceId, 'savings');
  const incoming = useSpace<{ id: string; amount: string }[]>(me?.personalSpaceId, 'incoming');
  const unpaid = plan.data?.items.filter((i) => i.section === 'expense' && !i.done) ?? [];
  const refresh = () => void Promise.all([summary.refetch(), plan.refetch(), savings.refetch(), incoming.refetch()]);
  return (
    <Screen title={me ? `Hello, ${me.fullName.split(' ')[0]}` : 'Hello'} subtitle={family?.name} refreshing={summary.isRefetching} onRefresh={refresh}
      right={family?.spaceId && family.permissions.includes('transactions.create') ? <IconButton icon="add" label="Add a transaction" onPress={() => router.push({ pathname: '/add', params: { space: family.spaceId } })} /> : undefined}>
      <Loaded query={meQuery}>{() => <>
        {incoming.data?.map((m) => <Card key={m.id} label={`Receive ${rupees(m.amount)}`} onPress={() => router.push({ pathname: '/receive', params: { id: m.id, amount: m.amount } })}><Item icon="gift-outline" title={`${rupees(m.amount)} is for you`} note="Your family sent this for personal use. Tap to choose where to keep it." /></Card>)}
        {!family && <Empty icon="people-outline" title="Set up your family" note="Manage shared money together. Your personal money stays separate and private." action={<Button onPress={() => router.push('/setup')}>Start or join a family</Button>} />}
        {family && !family.spaceId && <Empty icon="lock-closed-outline" title="No access to family money" note="Your family admin can turn this on for you." />}
        {family?.spaceId && <Loaded query={summary}>{(s) => <>
          <SummaryHero title="Family money available" summary={s} note="Cash, bank accounts and wallets" />
          {plan.data && plan.data.items.length > 0 && <Card label="Open the monthly plan" onPress={() => router.navigate('/family')}>
            <Row style={{ justifyContent: 'space-between' }}><T face="strong">{monthName(month)}</T><T size="small" tone="soft">{rupees(plan.data.expense.paid)} of {rupees(plan.data.expense.planned)}</T></Row>
            <Bar value={share(plan.data.expense.paid, plan.data.expense.planned)} label="Paid so far this month" />
            <T size="small" tone="soft">{unpaid.length ? `${unpaid.length} still to pay: ${rupees(plan.data.expense.left)}` : 'Everything in this month’s plan is paid'}</T>
          </Card>}
          {savings.data && savings.data.groups.length > 0 && <Card label="Open savings" onPress={() => router.push('/savings')}><Row style={{ justifyContent: 'space-between' }}><View style={{ flex: 1 }}><T face="strong">Savings</T><T size="small" tone="soft">{isZero(savings.data.stillToCome) ? 'Set aside in your pots' : `${rupees(savings.data.stillToCome)} of this is still to come`}</T></View><Money size="h2" value={savings.data.total} /></Row></Card>}
          {unpaid.length > 0 && <><Section title="Still to pay" /><Card>{unpaid.slice(0, 5).map((i) => <Item key={i.id} icon="time-outline" tone="warn" title={i.name} note={i.payMethod === 'cash' ? 'Cash' : 'Online'} right={<Money value={i.left} />} onPress={() => router.push({ pathname: '/pay', params: { id: i.id, month } })} />)}</Card></>}
          {s.months.some((m) => !isZero(m.income) || !isZero(m.expense)) ? <FlowChart months={s.months} /> : isZero(s.netWorth) && family.permissions.includes('accounts.manage') ? <Empty icon="wallet-outline" title="Add where your money is" note="Start with cash and your main bank account." action={<Button onPress={() => router.push({ pathname: '/account-new', params: { space: family.spaceId } })}>Add account</Button>} /> : null}
        </>}</Loaded>}
      </>}</Loaded>
    </Screen>
  );
}
