import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold } from '@expo-google-fonts/inter';
import { Sora_600SemiBold, Sora_700Bold } from '@expo-google-fonts/sora';
import { QueryClientProvider } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { refresh, useSession } from '@/lib/api';
import { queryClient } from '@/lib/data';
import { Button, T } from '@/ui/kit';
import { useTheme } from '@/ui/theme';

export default function Layout() {
  const t = useTheme();
  const [fonts, fontError] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Sora_600SemiBold, Sora_700Bold });
  const status = useSession((s) => s.status);
  const [problem, setProblem] = useState('');
  const start = () => { setProblem(''); refresh().catch((e: Error) => setProblem(e.message)); };
  useEffect(start, []);
  useEffect(() => { if (status === 'out') queryClient.clear(); }, [status]); // the next person never sees the last person's data
  if ((!fonts && !fontError) || status === 'loading') {
    return <View style={{ flex: 1, backgroundColor: t.bg, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 16 }}>{problem ? <><T style={{ textAlign: 'center' }}>{problem}</T><Button onPress={start}>Try again</Button></> : <ActivityIndicator color={t.accent} accessibilityLabel="Loading" />}</View>;
  }
  return (
    <QueryClientProvider client={queryClient}>
      <StatusBar style={t.dark ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }}>
        <Stack.Protected guard={status === 'in'}>
          <Stack.Screen name="(tabs)" />
          {/* Every signed-in screen must be listed here: one left out would open without signing in. */}
          {['setup', 'accounts', 'savings', 'commitments', 'members', 'plan-new'].map((name) => <Stack.Screen key={name} name={name} />)}
          {['add', 'pay', 'allot', 'receive', 'pot', 'account-new'].map((name) => <Stack.Screen key={name} name={name} options={{ presentation: 'modal' }} />)}
        </Stack.Protected>
        <Stack.Protected guard={status === 'out'}><Stack.Screen name="sign-in" /></Stack.Protected>
      </Stack>
    </QueryClientProvider>
  );
}
