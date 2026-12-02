/**
 * app/(tabs)/tasks.tsx — "Next Task" (SPEC §5 Dashboard, first widget).
 *
 * Source: cue-tasks.json written by mp-cli on the Mac (HubSpot → OmniFocus →
 * export) into Cue's iCloud container, read by modules/cue-icloud. The phone
 * shows the same 5-line frame the lens gets, plus the rest of the queue.
 *
 * Lens: same arbiter dance as the Deck tab — "to lens" claims, leaving the tab
 * yields. A passive always-on dashboard that survives tab switches is the SPEC's
 * end state; it needs the rotation engine (§5.3) and is deliberately not here.
 */

import { useCallback, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useG1 } from '@/lib/g1/G1Context';
import { useLensOwner } from '@/lib/g1/useLensOwner';
import { useNextTask } from '@/lib/dashboard/useNextTask';
import { composeFrame, dueLabel } from '@/lib/dashboard/tasks';

const OWNER = 'dashboard.tasks';
const C = { bg: '#0a0a0a', text: '#ffffff', dim: '#777777', accent: '#39d353', hot: '#ff6b3d', border: '#1f1f1f' };

export default function TasksScreen() {
  const { core, isConnected } = useG1();
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));

  const { card, now, refresh } = useNextTask(focused, (m) => core.note(m));
  const frame = card ? composeFrame(card.lines, now) : '';
  const lens = useLensOwner(core, isConnected, OWNER, frame, { enabled: focused });

  const doc = card?.ok ? card.doc : null;
  const rest = doc ? doc.tasks.slice(1) : [];

  return (
    <SafeAreaView style={s.safe}>
      <ScrollView contentContainerStyle={s.body}>
        <View style={s.topRow}>
          <Text style={s.title}>Next Task</Text>
          <Pressable onPress={refresh} hitSlop={8}><Text style={s.link}>Refresh</Text></Pressable>
        </View>

        <View style={s.preview}>
          {card === null ? (
            <Text style={s.dim}>Reading iCloud…</Text>
          ) : (
            frame.split('\n').map((l, i) => (
              <Text key={i} style={[s.mono, i === 0 && s.dim, !card.ok && i === 3 && s.hot]}>{l || ' '}</Text>
            ))
          )}
        </View>

        <Pressable
          onPress={lens.toggle}
          disabled={!isConnected || !card}
          accessibilityRole="button"
          accessibilityLabel={lens.on ? 'Stop showing on glasses' : 'Show on glasses'}
          style={[s.lensBtn, lens.on && s.lensBtnOn, !isConnected && s.lensBtnOff]}
        >
          <Text style={[s.lensText, lens.on && s.lensTextOn]}>
            {lens.on ? '● on lens' : isConnected ? 'to lens' : 'no glasses'}
          </Text>
        </Pressable>

        {doc && (
          <Text style={s.meta}>
            Synced {new Date(doc.generatedAt).toLocaleString()}
            {card?.ok && !card.current ? ' · newer version downloading' : ''}
          </Text>
        )}

        {rest.length > 0 && <Text style={s.section}>Up next</Text>}
        {rest.map((t) => (
          <View key={t.id} style={s.row}>
            <Text style={s.rowTitle}>{t.title}</Text>
            <Text style={[s.rowSub, t.overdue && s.hot]}>
              {[t.kind, dueLabel(t, now), t.contact].filter(Boolean).join(' · ')}
            </Text>
          </View>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  body: { padding: 16 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
  title: { color: C.text, fontSize: 22, fontWeight: '700' },
  link: { color: C.accent, fontSize: 15, fontWeight: '600' },
  preview: { borderColor: C.border, borderWidth: 1, borderRadius: 10, padding: 12, marginBottom: 12 },
  mono: { color: C.accent, fontFamily: 'Menlo', fontSize: 13, lineHeight: 20 },
  dim: { color: C.dim },
  hot: { color: C.hot },
  lensBtn: { borderColor: C.accent, borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  lensBtnOn: { backgroundColor: C.accent },
  lensBtnOff: { borderColor: C.border },
  lensText: { color: C.accent, fontSize: 14, fontWeight: '700' },
  lensTextOn: { color: '#06220f' },
  meta: { color: C.dim, fontSize: 12, marginTop: 10 },
  section: { color: C.dim, fontSize: 12, fontWeight: '700', marginTop: 24, marginBottom: 8, letterSpacing: 1 },
  row: { borderBottomColor: C.border, borderBottomWidth: 1, paddingVertical: 10 },
  rowTitle: { color: C.text, fontSize: 15 },
  rowSub: { color: C.dim, fontSize: 12, marginTop: 2 },
});
