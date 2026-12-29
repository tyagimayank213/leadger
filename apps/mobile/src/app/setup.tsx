import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { api } from '@/lib/api';
import { queryClient } from '@/lib/data';
import { Button, Card, ErrorNote, Field, Screen, T } from '@/ui/kit';

export default function Setup() {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const done = async () => { await queryClient.invalidateQueries({ queryKey: ['me'] }); router.dismissTo('/'); };
  const create = useMutation({ mutationFn: () => api('/families', { method: 'POST', body: { name } }), onSuccess: done });
  const join = useMutation({ mutationFn: () => api('/families/join', { method: 'POST', body: { code } }), onSuccess: done });
  return (
    <Screen title="Your family" subtitle="Start one, or join one that already exists" back>
      <Card>
        <T size="h2">Start a family</T>
        <T tone="soft" size="small">You become its admin and can invite the others.</T>
        <Field label="Family name" value={name} onChangeText={setName} placeholder="The Sharma family" />
        <ErrorNote error={create.error} />
        <Button busy={create.isPending} disabled={!name.trim()} onPress={() => create.mutate()}>Create family</Button>
      </Card>
      <Card>
        <T size="h2">Join with a code</T>
        <Field label="Invitation code" autoCapitalize="characters" autoCorrect={false} value={code} onChangeText={setCode} />
        <ErrorNote error={join.error} />
        <Button kind="quiet" busy={join.isPending} disabled={code.trim().length < 8} onPress={() => join.mutate()}>Join family</Button>
      </Card>
    </Screen>
  );
}
