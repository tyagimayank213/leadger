import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import type { ComponentProps, ReactNode } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, Text, TextInput, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { dayName, monthName, rupees, shiftDay, shiftMonth, thisMonth, today } from '@/lib/format';
import { font, useTheme, type Theme } from './theme';

export type Icon = ComponentProps<typeof Ionicons>['name'];
type Tone = 'text' | 'soft' | 'faint' | 'accent' | 'good' | 'warn' | 'bad' | 'info' | 'onAccent';
const sizes = { hero: 38, h1: 27, h2: 18, body: 15.5, small: 13.5, tiny: 12 };
export function T({ children, size = 'body', tone = 'text', face, style, lines }: { children: ReactNode; size?: keyof typeof sizes; tone?: Tone; face?: keyof typeof font; style?: StyleProp<TextStyle>; lines?: number }) {
  const t = useTheme();
  const family = face ?? (size === 'hero' ? 'number' : size === 'h1' || size === 'h2' ? 'title' : 'body');
  return <Text numberOfLines={lines} accessibilityRole={size === 'h1' ? 'header' : undefined} style={[{ color: t[tone], fontSize: sizes[size], lineHeight: sizes[size] * 1.35, fontFamily: font[family], letterSpacing: size === 'hero' ? -1 : 0 }, style]}>{children}</Text>;
}
export const Money = ({ value, size = 'body', tone, sign, face = 'strong' }: { value: string; size?: keyof typeof sizes; tone?: Tone; sign?: boolean; face?: keyof typeof font }) =>
  <T size={size} tone={tone} face={size === 'hero' || size === 'h1' ? 'number' : face} style={{ fontVariant: ['tabular-nums'] }}>{rupees(value, { sign })}</T>;
export const Row = ({ children, gap = 12, style }: { children: ReactNode; gap?: number; style?: StyleProp<ViewStyle> }) => <View style={[{ flexDirection: 'row', alignItems: 'center', gap }, style]}>{children}</View>;

export function Screen({ title, subtitle, children, right, back, refreshing, onRefresh, footer }: { title: string; subtitle?: string; children: ReactNode; right?: ReactNode; back?: boolean; refreshing?: boolean; onRefresh?: () => void; footer?: ReactNode }) {
  const t = useTheme();
  const inset = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingTop: inset.top + 14, paddingBottom: inset.bottom + 32, paddingHorizontal: 18, gap: 16, width: '100%', maxWidth: 720, alignSelf: 'center' }}
        refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={t.accent} /> : undefined}>
        <Row style={{ minHeight: 44 }}>
          {back && <IconButton icon="arrow-back" label="Go back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />}
          <View style={{ flex: 1 }}><T size="h1">{title}</T>{subtitle && <T size="small" tone="soft">{subtitle}</T>}</View>
          {right}
        </Row>
        {children}
      </ScrollView>
      {footer && <View style={{ padding: 18, paddingBottom: inset.bottom + 14, borderTopWidth: 1, borderColor: t.line, backgroundColor: t.bg, width: '100%', maxWidth: 720, alignSelf: 'center' }}>{footer}</View>}
    </KeyboardAvoidingView>
  );
}
export function Card({ children, style, onPress, label }: { children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void; label?: string }) {
  const t = useTheme();
  const box: ViewStyle = { backgroundColor: t.card, borderRadius: 20, padding: 16, gap: 12, borderWidth: 1, borderColor: t.line };
  if (!onPress) return <View style={[box, style]}>{children}</View>;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [box, pressed && { backgroundColor: t.raised }, style]}>{children}</Pressable>;
}
export function Hero({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <LinearGradient colors={t.hero} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ borderRadius: 26, padding: 20, gap: 14, borderWidth: 1, borderColor: t.dark ? '#2B6A6E' : t.line }}>{children}</LinearGradient>;
}
export function IconBadge({ icon, tone = 'accent' }: { icon: Icon; tone?: Tone }) {
  const t = useTheme();
  return <View aria-hidden style={{ width: 40, height: 40, borderRadius: 13, backgroundColor: tone === 'accent' || tone === 'good' ? t.accentSoft : tone === 'warn' ? t.warnSoft : tone === 'bad' ? t.badSoft : t.raised, alignItems: 'center', justifyContent: 'center' }}><Ionicons name={icon} size={20} color={t[tone]} /></View>;
}
export function IconButton({ icon, label, onPress }: { icon: Icon; label: string; onPress: () => void }) {
  const t = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={6} onPress={onPress} style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? t.line : t.raised })}><Ionicons name={icon} size={21} color={t.text} /></Pressable>;
}
export function Button({ children, onPress, kind = 'main', busy, disabled, icon }: { children: string; onPress: () => void; kind?: 'main' | 'quiet' | 'danger'; busy?: boolean; disabled?: boolean; icon?: Icon }) {
  const t = useTheme();
  const color = kind === 'main' ? t.onAccent : kind === 'danger' ? t.bad : t.text;
  const off = busy || disabled;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: off, busy }} disabled={off} onPress={() => { if (Platform.OS !== 'web') void Haptics.selectionAsync(); onPress(); }}
      style={({ pressed }) => ({ minHeight: 52, borderRadius: 16, paddingHorizontal: 18, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', opacity: off ? 0.55 : pressed ? 0.85 : 1, backgroundColor: kind === 'main' ? t.accent : kind === 'danger' ? t.badSoft : t.raised })}>
      {busy ? <ActivityIndicator color={color} /> : <>{icon && <Ionicons name={icon} size={19} color={color} />}<Text style={{ color, fontFamily: font.strong, fontSize: 16 }}>{children}</Text></>}
    </Pressable>
  );
}
export function Chips<V extends string>({ options, value, onChange, label }: { options: { value: V; label: string }[]; value: V | undefined; onChange: (v: V) => void; label: string }) {
  const t = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: 8 }}>
      <T size="small" tone="soft" face="medium">{label}</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {options.map((o) => {
          const on = o.value === value;
          return <Pressable key={o.value} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => onChange(o.value)} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 15, borderRadius: 14, borderWidth: 1, borderColor: on ? t.accent : t.line, backgroundColor: on ? t.accentSoft : t.card }}><T size="small" face="medium" tone={on ? 'accent' : 'text'}>{o.label}</T></Pressable>;
        })}
      </View>
    </View>
  );
}
export function Field({ label, error, hint, ...input }: { label: string; error?: string; hint?: string } & ComponentProps<typeof TextInput>) {
  const t = useTheme();
  return (
    <View style={{ gap: 7 }}>
      <T size="small" tone="soft" face="medium">{label}</T>
      <TextInput accessibilityLabel={label} placeholderTextColor={t.faint} {...input} style={{ minHeight: 52, borderRadius: 15, borderWidth: 1, borderColor: error ? t.bad : t.line, backgroundColor: t.card, color: t.text, paddingHorizontal: 15, fontSize: 16, fontFamily: font.medium }} />
      {error ? <T size="small" tone="bad">{error}</T> : hint ? <T size="small" tone="faint">{hint}</T> : null}
    </View>
  );
}
export function AmountField({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const t = useTheme();
  return (
    <Row gap={6} style={{ justifyContent: 'center', paddingVertical: 14 }}>
      <T size="h1" tone="soft">₹</T>
      <TextInput accessibilityLabel="Amount in rupees" autoFocus={autoFocus} keyboardType="decimal-pad" inputMode="decimal" placeholder="0" placeholderTextColor={t.faint} value={value} maxLength={14}
        onChangeText={(v) => { const clean = v.replace(/,/g, ''); if (/^\d*(\.\d{0,2})?$/.test(clean)) onChange(clean); }} style={{ color: t.text, fontFamily: font.number, fontSize: 44, width: Math.max(1, value.length) * 30 + 14, maxWidth: '85%', padding: 0 }} />
    </Row>
  );
}
function Stepper({ text, before, after, onBefore, onAfter, disabled }: { text: string; before: string; after: string; onBefore: () => void; onAfter: () => void; disabled?: boolean }) {
  return <Row style={{ justifyContent: 'space-between' }}><IconButton icon="chevron-back" label={before} onPress={onBefore} /><T face="strong">{text}</T><View style={{ opacity: disabled ? 0.3 : 1 }}><IconButton icon="chevron-forward" label={after} onPress={() => !disabled && onAfter()} /></View></Row>;
}
export const MonthPicker = ({ value, onChange }: { value: string; onChange: (m: string) => void }) => <Stepper text={value === thisMonth() ? `${monthName(value)} · now` : monthName(value)} before="Previous month" after="Next month" onBefore={() => onChange(shiftMonth(value, -1))} onAfter={() => onChange(shiftMonth(value, 1))} />;
export const DayPicker = ({ value, onChange }: { value: string; onChange: (d: string) => void }) => <View style={{ gap: 7 }}><T size="small" tone="soft" face="medium">Date</T><Stepper text={value === today() ? `Today, ${dayName(value)}` : dayName(value)} before="Earlier day" after="Later day" disabled={value >= today()} onBefore={() => onChange(shiftDay(value, -1))} onAfter={() => onChange(shiftDay(value, 1))} /></View>;

export function Bar({ value, tone = 'accent', label }: { value: number; tone?: Tone; label: string }) {
  const t = useTheme();
  return <View accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: Math.round(value * 100) }} style={{ height: 8, borderRadius: 4, backgroundColor: t.raised, overflow: 'hidden' }}><View style={{ width: `${value * 100}%`, height: 8, borderRadius: 4, backgroundColor: t[tone] }} /></View>;
}
export function Item({ icon, tone, title, note, right, onPress, badge }: { icon?: Icon; tone?: Tone; title: string; note?: string; right?: ReactNode; onPress?: () => void; badge?: string }) {
  const t = useTheme();
  const inner = <>{icon && <IconBadge icon={icon} tone={tone} />}<View style={{ flex: 1, gap: 1 }}><T face="medium" lines={2}>{title}</T>{note ? <T size="small" tone="soft">{note}</T> : null}{badge ? <T size="tiny" tone="warn" face="medium">{badge}</T> : null}</View>{right}</>;
  const style: ViewStyle = { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 5 };
  return onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [style, pressed && { backgroundColor: t.raised, borderRadius: 12 }]}>{inner}</Pressable> : <View style={style}>{inner}</View>;
}
export const Section = ({ title, right }: { title: string; right?: ReactNode }) => <Row style={{ justifyContent: 'space-between', marginTop: 6 }}><T size="h2">{title}</T>{right}</Row>;
export const ErrorNote = ({ error }: { error: unknown }) => (error ? <View accessibilityRole="alert"><T size="small" tone="bad">{(error as Error).message}</T></View> : null);
/** One place for loading, failure and content, so no screen shows zeros while it waits. */
export function Loaded<D>({ query, children }: { query: { data: D | undefined; error: unknown; refetch: () => unknown }; children: (data: D) => ReactNode }) {
  const t = useTheme();
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.error) return <Card><ErrorNote error={query.error} /><Button kind="quiet" onPress={() => void query.refetch()}>Try again</Button></Card>;
  return <ActivityIndicator style={{ marginVertical: 40 }} color={t.accent} accessibilityLabel="Loading" />;
}
export const Empty = ({ icon, title, note, action }: { icon: Icon; title: string; note: string; action?: ReactNode }) => <Card style={{ alignItems: 'center', paddingVertical: 28 }}><IconBadge icon={icon} /><T face="strong">{title}</T><T size="small" tone="soft" style={{ textAlign: 'center' }}>{note}</T>{action}</Card>;
export type { Theme };
