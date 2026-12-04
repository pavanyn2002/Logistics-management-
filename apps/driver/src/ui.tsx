import { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, TextInputProps, View } from 'react-native';

/** Large touch targets and plain contrast: drivers use the app in sunlight, in a moving cab, with gloves. */
export const colors = { bg: '#f5f6f8', card: '#ffffff', text: '#14171a', muted: '#5b6470', primary: '#0b5fff', danger: '#c62828', ok: '#1b7f3b', border: '#d5d9df' };

export function Screen({ title, onBack, children }: { title: string; onBack?: () => void; children: ReactNode }) {
  return (
    <View style={s.screen}>
      <View style={s.header}>
        {onBack ? <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} style={s.back}><Text style={s.backText}>‹</Text></Pressable> : null}
        <Text style={s.title} accessibilityRole="header">{title}</Text>
      </View>
      <View style={s.body}>{children}</View>
    </View>
  );
}

export function Button({ label, onPress, kind = 'primary', busy = false, disabled = false }: { label: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger'; busy?: boolean; disabled?: boolean }) {
  const off = disabled || busy;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: off, busy }} disabled={off} onPress={onPress}
      style={[s.button, kind === 'secondary' && s.secondary, kind === 'danger' && s.danger, off && s.disabled]}>
      {busy ? <ActivityIndicator color={kind === 'secondary' ? colors.primary : '#fff'} /> : <Text style={[s.buttonText, kind === 'secondary' && s.secondaryText]}>{label}</Text>}
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <TextInput accessibilityLabel={label} style={s.input} placeholderTextColor={colors.muted} {...props} />
    </View>
  );
}

export function Card({ children, onPress }: { children: ReactNode; onPress?: () => void }) {
  return onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={s.card}>{children}</Pressable> : <View style={s.card}>{children}</View>;
}

export function Note({ text, kind = 'info' }: { text: string | null; kind?: 'info' | 'error' | 'ok' }) {
  if (!text) return null;
  return <Text accessibilityLiveRegion="polite" style={[s.note, kind === 'error' && { color: colors.danger }, kind === 'ok' && { color: colors.ok }]}>{text}</Text>;
}

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 48, paddingBottom: 12, backgroundColor: colors.card, borderBottomWidth: 1, borderColor: colors.border },
  back: { paddingRight: 12, paddingVertical: 4 },
  backText: { fontSize: 32, color: colors.primary },
  title: { fontSize: 20, fontWeight: '700', color: colors.text, flexShrink: 1 },
  body: { flex: 1, padding: 16, gap: 12 },
  button: { minHeight: 52, borderRadius: 10, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  secondary: { backgroundColor: 'transparent', borderWidth: 2, borderColor: colors.primary },
  danger: { backgroundColor: colors.danger },
  disabled: { opacity: 0.5 },
  buttonText: { color: '#fff', fontSize: 17, fontWeight: '700' },
  secondaryText: { color: colors.primary },
  field: { gap: 4 },
  label: { fontSize: 14, color: colors.muted },
  input: { minHeight: 52, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, fontSize: 18, backgroundColor: colors.card, color: colors.text },
  card: { backgroundColor: colors.card, borderRadius: 12, padding: 14, gap: 6, borderWidth: 1, borderColor: colors.border },
  note: { fontSize: 15, color: colors.muted },
  strong: { fontSize: 17, fontWeight: '700', color: colors.text },
  text: { fontSize: 15, color: colors.text },
  muted: { fontSize: 14, color: colors.muted },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
});
