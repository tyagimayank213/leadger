import { router } from 'expo-router';
import { View } from 'react-native';
import { useSpace, type Account, type Summary, type Transaction } from '@/lib/data';
import { isZero, monthName, rupees, share } from '@/lib/format';
import { Bar, Button, Card, Hero, Item, Money, Row, T, type Icon } from './kit';
import { useTheme } from './theme';

export const accountIcon: Record<string, Icon> = { cash: 'cash-outline', savings: 'business-outline', current: 'business-outline', credit_card: 'card-outline', wallet: 'wallet-outline', investment: 'trending-up-outline', owed_to_us: 'person-outline', savings_used: 'return-down-back-outline', committee: 'people-circle-outline', other: 'ellipse-outline', expected: 'time-outline', other_group: 'link-outline' };
export const accountKind: Record<string, string> = { cash: 'Cash', savings: 'Bank account', current: 'Current account', credit_card: 'Credit card', wallet: 'Wallet', investment: 'Investment', owed_to_us: 'With someone, to come back', savings_used: 'Already used from savings', committee: 'Committee', other: 'Other', expected: 'Still to come', other_group: 'Counted in another group' };
export const TO_CONFIRM = 'Imported, to confirm';

export function FlowChart({ months }: { months: Summary['months'] }) {
  const t = useTheme();
  const top = Math.max(1, ...months.flatMap((m) => [Number(m.income), Number(m.expense)]));
  const H = 96;
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}><T face="strong">Money in and out</T><Row gap={12}>{([['In', t.accent], ['Out', t.warn]] as const).map(([k, c]) => <Row key={k} gap={5}><View style={{ width: 9, height: 9, borderRadius: 3, backgroundColor: c }} /><T size="tiny" tone="soft">{k}</T></Row>)}</Row></Row>
      <Row gap={6} style={{ alignItems: 'flex-end' }}>
        {months.map((m) => (
          <View key={m.month} accessible accessibilityLabel={`${monthName(m.month)}: in ${rupees(m.income)}, out ${rupees(m.expense)}`} style={{ flex: 1, alignItems: 'center', gap: 6 }}>
            <Row gap={3} style={{ alignItems: 'flex-end', height: H }}>{([[m.income, t.accent], [m.expense, t.warn]] as const).map(([v, c], i) => <View key={i} style={{ width: 13, height: Math.max(3, (Number(v) / top) * H), borderRadius: 4, backgroundColor: isZero(v) ? t.raised : c }} />)}</Row>
            <T size="tiny" tone="soft">{monthName(m.month, true)}</T>
          </View>
        ))}
      </Row>
    </Card>
  );
}
export function SpendingCard({ summary }: { summary: Summary }) {
  if (!summary.categories.length) return null;
  return <Card><T face="strong">Where it went</T>{summary.categories.slice(0, 6).map((c) => <View key={c.name} style={{ gap: 6 }}><Row style={{ justifyContent: 'space-between' }}><T size="small">{c.name}</T><Money size="small" value={c.amount} /></Row><Bar value={share(c.amount, summary.expense)} label={`${c.name}: ${rupees(c.amount)}`} /></View>)}</Card>;
}
export function SummaryHero({ title, summary, note }: { title: string; summary: Summary; note: string }) {
  return (
    <Hero>
      <View><T size="small" tone="soft" face="medium">{title}</T><Money value={summary.available} size="hero" /><T size="small" tone="soft">{note}</T></View>
      <Row gap={22}>{([['In this month', summary.income], ['Out this month', summary.expense], ['Card bills', summary.cardsDue]] as const).map(([k, v]) => <View key={k} style={{ flex: 1 }}><T size="tiny" tone="soft">{k}</T><Money value={v} /></View>)}</Row>
    </Hero>
  );
}
const typeIcon: Record<string, Icon> = { income: 'arrow-down', expense: 'arrow-up', transfer: 'swap-horizontal', card_payment: 'card-outline', loan_payment: 'calendar-outline', committee: 'people-circle-outline', reversal: 'arrow-undo', opening: 'flag-outline' };
export function TransactionRow({ item, onPress }: { item: Transaction; onPress?: () => void }) {
  const place = item.from && item.to ? `${item.from} to ${item.to}` : (item.from ?? item.to ?? '');
  const tone = item.reversed ? 'faint' : item.type === 'income' ? 'good' : 'text';
  return <Item icon={typeIcon[item.type] ?? 'ellipse-outline'} tone={item.type === 'income' ? 'good' : 'soft'} title={item.description} note={[item.category, place].filter(Boolean).join(' · ')} badge={item.reversed ? 'Reversed' : undefined} onPress={onPress}
    right={<Money value={item.amount} tone={tone} sign={item.type === 'income'} />} />;
}
export function AccountList({ spaceId, canAdd }: { spaceId: string; canAdd: boolean }) {
  const { data } = useSpace<Account[]>(spaceId, 'accounts');
  if (!data) return null;
  return <Card>{data.filter((a) => a.status === 'active').map((a) => <Item key={a.id} icon={accountIcon[a.type]} title={a.name} note={a.card ? `${rupees(a.card.available)} available · bill on day ${a.card.statementDay}` : accountKind[a.type]} badge={a.needsReview ? TO_CONFIRM : undefined} right={<Money value={a.balance} tone={a.isDebt && !isZero(a.balance) ? 'warn' : 'text'} />} />)}
    {canAdd && <Button kind="quiet" icon="add" onPress={() => router.push({ pathname: '/account-new', params: { space: spaceId } })}>Add account</Button>}</Card>;
}
