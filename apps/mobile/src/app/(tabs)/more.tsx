import { router, type Href } from 'expo-router';
import { signOut } from '@/lib/api';
import { useFamily } from '@/lib/data';
import { Button, Card, Chips, Item, Screen, T, type Icon } from '@/ui/kit';
import { useAppearance } from '@/ui/theme';

export default function More() {
  const { me, family, can } = useFamily();
  const mode = useAppearance((s) => s.mode);
  const links: [Icon, string, string, Href][] = [
    ['business-outline', 'Accounts and cards', 'Banks, cash, credit cards and who has what', '/accounts'], ['file-tray-stacked-outline', 'Savings', 'What the money is for, and where it is', '/savings'],
    ['calendar-outline', 'EMIs and committees', 'Paid, left and when each one ends', '/commitments'], ['people-outline', 'Members', 'Invite family and set what they can do', '/members'],
  ];
  if (can('withdrawals.approve')) links.push(['gift-outline', 'Give money for personal use', 'You see the amount given, not how it is spent', '/allot']);
  return (
    <Screen title="More">
      {family?.spaceId ? <Card>{links.map(([icon, title, note, href]) => <Item key={title} icon={icon} title={title} note={note} onPress={() => router.push(href)} />)}</Card> : !family && <Button onPress={() => router.push('/setup')}>Start or join a family</Button>}
      <Card><Chips label="Appearance" value={mode} onChange={(v) => useAppearance.setState({ mode: v })} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'Match phone' }]} /></Card>
      <Card><T face="strong">{me?.fullName}</T><T size="small" tone="soft">{me?.email}{family ? ` · ${family.role}` : ''}</T><Button kind="quiet" onPress={() => void signOut()}>Sign out</Button></Card>
    </Screen>
  );
}
