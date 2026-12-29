import { useColorScheme } from 'react-native';
import { create } from 'zustand';

export const useAppearance = create<{ mode: 'system' | 'light' | 'dark' }>(() => ({ mode: 'dark' }));

const dark = {
  dark: true, bg: '#070B14', card: '#101829', raised: '#18233A', line: '#22304C', text: '#F2F6FF', soft: '#9FB0CE', faint: '#7587A8',
  accent: '#4FE3C1', onAccent: '#04211B', accentSoft: '#12332F', good: '#4FE3C1', warn: '#FFC46B', bad: '#FF8A8A', info: '#7CB8FF', warnSoft: '#33290F', badSoft: '#3A1B22',
  hero: ['#12395A', '#0E5A5B', '#0B3B3C'] as const,
};
const light: typeof dark = {
  dark: false, bg: '#F3F6FB', card: '#FFFFFF', raised: '#E9EFF8', line: '#D9E2F0', text: '#0B1424', soft: '#4A5A78', faint: '#62718E',
  accent: '#067A66', onAccent: '#FFFFFF', accentSoft: '#D6F3EC', good: '#067A66', warn: '#8A5600', bad: '#B3262E', info: '#1B5FB8', warnSoft: '#FFF1D6', badSoft: '#FDE4E5',
  hero: ['#CFE6FF', '#C8F3EA', '#DDF8F0'] as unknown as typeof dark.hero,
};
export type Theme = typeof dark;
export function useTheme(): Theme {
  const system = useColorScheme();
  const { mode } = useAppearance();
  return (mode === 'system' ? system === 'light' : mode === 'light') ? light : dark;
}
export const font = { title: 'Sora_600SemiBold', number: 'Sora_700Bold', body: 'Inter_400Regular', medium: 'Inter_500Medium', strong: 'Inter_600SemiBold' };
