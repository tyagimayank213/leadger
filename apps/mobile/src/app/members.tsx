import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Share } from 'react-native';
import { api } from '@/lib/api';
import { queryClient, useFamily, type Member } from '@/lib/data';
import { Button, Card, Chips, ErrorNote, Field, Item, Loaded, Screen, T } from '@/ui/kit';

const ROLES = ['Family Member', 'Viewer', 'Family Admin'] as const;
const about = { 'Family Member': 'Sees family money and records spending', Viewer: 'Sees family money, cannot change it', 'Family Admin': 'Manages members, accounts and approvals' };
export default function Members() {
  const { family, can } = useFamily();
  const query = useQuery({ queryKey: ['members', family?.id], queryFn: () => api<Member[]>(`/families/${family!.id}/members`), enabled: !!family });
  const [name, setName] = useState('');
  const [role, setRole] = useState<(typeof ROLES)[number]>('Family Member');
  const invite = useMutation({ mutationFn: (body: { contact: string; role: string; memberId?: string }) => api<{ code: string }>(`/families/${family!.id}/invitations`, { method: 'POST', body }), onSuccess: () => setName('') });
  const add = useMutation({ mutationFn: () => api(`/families/${family!.id}/members`, { method: 'POST', body: { displayName: name.trim(), role } }), onSuccess: async () => { setName(''); await queryClient.invalidateQueries({ queryKey: ['members'] }); } });
  return (
    <Screen title="Members" subtitle={family?.name} back refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <Loaded query={query}>{(rows) => <Card>{rows.filter((m) => m.status === 'active').map((m) => <Item key={m.id} icon={m.role === 'Family Admin' ? 'shield-checkmark-outline' : 'person-outline'} title={m.isYou ? `${m.displayName} (you)` : m.displayName} note={m.hasLogin ? m.role : `${m.role} · no login yet`} />)}</Card>}</Loaded>
      <Card><Item icon="lock-closed-outline" title="Personal money stays personal" note="Nobody here, admins included, can see another member's personal accounts or spending." /></Card>
      {can('members.manage') && <Card>
        <T size="h2">Add someone</T>
        <Field label="Name" value={name} onChangeText={setName} />
        <Chips label="Role" value={role} onChange={setRole} options={ROLES.map((r) => ({ value: r, label: r }))} />
        <T size="small" tone="soft">{about[role]}</T>
        <ErrorNote error={invite.error ?? add.error} />
        <Button icon="key-outline" busy={invite.isPending} disabled={name.trim().length < 3} onPress={() => invite.mutate({ contact: name.trim(), role })}>Create invitation code</Button>
        <Button kind="quiet" busy={add.isPending} disabled={!name.trim()} onPress={() => add.mutate()}>Add without a login</Button>
        {invite.data && <Card><T size="small" tone="soft">Works once, for 7 days. Share it only with this person.</T><T size="h1" style={{ letterSpacing: 3 }}>{invite.data.code}</T><Button kind="quiet" icon="share-outline" onPress={() => void Share.share({ message: `Join ${family?.name} on FamilyFlow with this code: ${invite.data.code}` })}>Share code</Button></Card>}
      </Card>}
    </Screen>
  );
}
