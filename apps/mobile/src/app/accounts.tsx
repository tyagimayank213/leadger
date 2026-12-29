import { useFamily, useSpace, type Account, type Summary } from '@/lib/data';
import { thisMonth } from '@/lib/format';
import { Card, Item, Loaded, Money, Screen } from '@/ui/kit';
import { AccountList } from '@/ui/money';

export default function Accounts() {
  const { family, can } = useFamily();
  const query = useSpace<Account[]>(family?.spaceId, 'accounts');
  const summary = useSpace<Summary>(family?.spaceId, `summary?month=${thisMonth()}`);
  return (
    <Screen title="Accounts and cards" subtitle={family?.name} back refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <Loaded query={query}>{() => <>
        {summary.data && <Card><Item title="Available" note="Cash, banks and wallets" right={<Money value={summary.data.available} />} /><Item title="In committees" note="Paid in so far" right={<Money value={summary.data.committees} />} /><Item title="With people" note="To come back" right={<Money value={summary.data.owedToUs} />} /><Item title="Card bills" note="To pay" right={<Money tone="warn" value={summary.data.cardsDue} />} /></Card>}
        <AccountList spaceId={family!.spaceId!} canAdd={can('accounts.manage')} />
      </>}</Loaded>
    </Screen>
  );
}
