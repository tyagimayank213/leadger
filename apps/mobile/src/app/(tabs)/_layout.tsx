import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router/js-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, font } from '@/ui/theme';
import type { Icon } from '@/ui/kit';

const TABS: [string, string, Icon][] = [['index', 'Home', 'home'], ['family', 'Family', 'people'], ['personal', 'Personal', 'lock-closed'], ['activity', 'Transactions', 'swap-vertical'], ['more', 'More', 'grid']];
export default function TabLayout() {
  const t = useTheme();
  const { bottom } = useSafeAreaInsets();
  return (
    <Tabs screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: t.bg }, tabBarActiveTintColor: t.accent, tabBarInactiveTintColor: t.faint, tabBarLabelStyle: { fontFamily: font.medium, fontSize: 11, lineHeight: 15 }, tabBarStyle: { height: 72 + bottom, paddingTop: 6, paddingBottom: bottom + 8, backgroundColor: t.card, borderTopColor: t.line } }}>
      {TABS.map(([name, title, icon]) => <Tabs.Screen key={name} name={name} options={{ title, tabBarIcon: ({ color, focused }) => <Ionicons name={focused ? icon : (`${icon}-outline` as Icon)} size={22} color={color as string} /> }} />)}
    </Tabs>
  );
}
