/**
 * app/(tabs)/tasks.tsx — Tasks (SPEC §5 Dashboard, Next Task widget).
 *
 * Source: cue-tasks.json uploaded by mp-cli on the Mac (HubSpot → OmniFocus →
 * export) to the cue-task-feed bucket, polled via feed.ts with a bearer token
 * kept in SecureStore. The phone shows the same 5-line frame the lens gets,
 * plus the whole queue.
 *
 * Any task can go to the lens: tap it in the list, or step with Prev/Next.
 * Selection is held by task id, so a resync that reorders the list keeps the
 * same task on the lens; a task completed upstream falls back to the new head.
 *
 * Lens: same arbiter dance as the Deck tab — "to lens" claims, leaving the tab
 * yields. A passive always-on dashboard that survives tab switches is the SPEC's
 * end state; it needs the rotation engine (§5.3) and is deliberately not here.
 */

import { useCallback, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect } from 'expo-router';
import { useG1 } from '@/lib/g1/G1Context';
import { useLensOwner } from '@/lib/g1/useLensOwner';
import { useNextTask } from '@/lib/dashboard/useNextTask';
import { saveToken } from '@/lib/dashboard/feed';
import { composeFrame, dueLabel, formatTask, indexOfTask } from '@/lib/dashboard/tasks';

const OWNER = 'dashboard.tasks';
const C = { bg: '#0a0a0a', text: '#ffffff', dim: '#777777', accent: '#39d353', hot: '#ff6b3d', border: '#1f1f1f', sel: '#0f2a16' };

const hhmmss = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });

export default function TasksScreen() {
  const { core, isConnected } = useG1();
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));

  const { card, checkedAt, refreshing, refresh, outbox, markDone, undoDone } = useNextTask(focused, (m) => core.note(m));
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const doc = card?.ok ? card.doc : null;
  const index = doc ? indexOfTask(doc, selectedId) : 0;
  const lines = card?.ok ? formatTask(card.doc, index, checkedAt, card.rejected) : card?.lines;
  const frame = lines ? composeFrame(lines, checkedAt) : '';
  const lens = useLensOwner(core, isConnected, OWNER, frame, { enabled: focused });

  // Token entry: shown automatically when the feed needs it, else behind a link.
  const needsToken = card !== null && !card.ok && /token/i.test(card.reason);
  const [editingToken, setEditingToken] = useState(false);
  const [tokenDraft, setTokenDraft] = useState('');
  const commitToken = async (value: string) => {
    await saveToken(value);
    setTokenDraft('');
    setEditingToken(false);
    refresh();
  };

  const n = doc?.tasks.length ?? 0;
  const step = (d: number) => {
    if (!doc || n === 0) return;
    setSelectedId(doc.tasks[(index + d + n) % n].id);
  };

  // Check off the selected task: hidden at once, sent after the undo window,
  // completed in OmniFocus by mp's next sync. Selection moves to the next task
  // so the lens doesn't jump back to the head.
  const doneSelected = () => {
    if (!doc || n === 0) return;
    const t = doc.tasks[index];
    setSelectedId(n > 1 ? doc.tasks[(index + 1) % n].id : null);
    markDone(t.id, t.title);
  };
  const undoable = outbox.filter((e) => !e.sent);
  const awaitingMac = outbox.filter((e) => e.sent).length;

  return (
    <SafeAreaView style={s.safe}>
      <ScrollView contentContainerStyle={s.body}>
        <View style={s.topRow}>
          <Text style={s.title}>Tasks</Text>
          <Pressable onPress={refresh} disabled={refreshing} hitSlop={8}>
            <Text style={[s.link, refreshing && s.dim]}>{refreshing ? 'Checking…' : 'Refresh'}</Text>
          </Pressable>
        </View>

        <View style={s.preview}>
          {card === null ? (
            <Text style={s.dim}>Loading tasks…</Text>
          ) : (
            frame.split('\n').map((l, i) => (
              <Text key={i} style={[s.mono, i === 0 && s.dim, !card.ok && i === 3 && s.hot]}>{l || ' '}</Text>
            ))
          )}
        </View>

        <View style={s.controls}>
          <Pressable onPress={() => step(-1)} disabled={n < 2} style={[s.navBtn, n < 2 && s.lensBtnOff]}>
            <Text style={[s.navText, n < 2 && s.dim]}>← Prev</Text>
          </Pressable>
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
          <Pressable onPress={() => step(1)} disabled={n < 2} style={[s.navBtn, n < 2 && s.lensBtnOff]}>
            <Text style={[s.navText, n < 2 && s.dim]}>Next →</Text>
          </Pressable>
        </View>

        <Pressable onPress={doneSelected} disabled={n === 0} style={[s.doneBtn, n === 0 && s.lensBtnOff]}>
          <Text style={[s.navText, n === 0 && s.dim]}>✓ Done — completes in OmniFocus</Text>
        </Pressable>

        {undoable.map((e) => (
          <View key={e.id} style={s.undoRow}>
            <Text style={s.rowSub} numberOfLines={1}>Done: {e.title}</Text>
            <Pressable onPress={() => undoDone(e.id)} hitSlop={8}><Text style={s.link}>Undo</Text></Pressable>
          </View>
        ))}

        <Text style={s.meta}>
          Checked {hhmmss(checkedAt)}
          {doc ? ` · Mac synced ${new Date(doc.generatedAt).toLocaleString()}` : ''}
          {awaitingMac ? ` · ${awaitingMac} done, waiting for Mac` : ''}
        </Text>

        {needsToken || editingToken ? (
          <View style={s.tokenBox}>
            <Text style={s.rowSub}>Feed token (copy on the Mac, then paste here):</Text>
            <TextInput
              value={tokenDraft}
              onChangeText={setTokenDraft}
              placeholder="token"
              placeholderTextColor={C.dim}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              style={s.tokenInput}
            />
            <View style={s.tokenRow}>
              <Pressable onPress={async () => commitToken(await Clipboard.getStringAsync())} style={s.navBtn}>
                <Text style={s.navText}>Paste & save</Text>
              </Pressable>
              <Pressable onPress={() => commitToken(tokenDraft)} disabled={!tokenDraft.trim()} style={[s.navBtn, s.gap]}>
                <Text style={[s.navText, !tokenDraft.trim() && s.dim]}>Save</Text>
              </Pressable>
              {editingToken && (
                <Pressable onPress={() => setEditingToken(false)} style={[s.navBtn, s.gap]}>
                  <Text style={s.navText}>Cancel</Text>
                </Pressable>
              )}
            </View>
          </View>
        ) : (
          <Pressable onPress={() => setEditingToken(true)} hitSlop={6}>
            <Text style={[s.meta, s.link]}>Change feed token</Text>
          </Pressable>
        )}

        {doc && doc.tasks.length > 0 && <Text style={s.section}>Queue · tap to show</Text>}
        {doc?.tasks.map((t, i) => (
          <Pressable key={t.id} onPress={() => setSelectedId(t.id)} style={[s.row, i === index && s.rowSel]}>
            <Text style={s.rowTitle}>{i === index ? '▸ ' : ''}{t.title}</Text>
            <Text style={[s.rowSub, t.overdue && s.hot]}>
              {[t.kind, dueLabel(t, checkedAt), t.contact].filter(Boolean).join(' · ')}
            </Text>
          </Pressable>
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
  controls: { flexDirection: 'row', alignItems: 'stretch' },
  navBtn: { borderColor: C.border, borderWidth: 1, borderRadius: 10, paddingVertical: 12, paddingHorizontal: 14, justifyContent: 'center' },
  navText: { color: C.text, fontSize: 14, fontWeight: '600' },
  lensBtn: { flex: 1, marginHorizontal: 8, borderColor: C.accent, borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  lensBtnOn: { backgroundColor: C.accent },
  lensBtnOff: { borderColor: C.border },
  lensText: { color: C.accent, fontSize: 14, fontWeight: '700' },
  lensTextOn: { color: '#06220f' },
  meta: { color: C.dim, fontSize: 12, marginTop: 10 },
  section: { color: C.dim, fontSize: 12, fontWeight: '700', marginTop: 24, marginBottom: 8, letterSpacing: 1 },
  row: { borderBottomColor: C.border, borderBottomWidth: 1, paddingVertical: 10, paddingHorizontal: 6 },
  rowSel: { backgroundColor: C.sel },
  rowTitle: { color: C.text, fontSize: 15 },
  rowSub: { color: C.dim, fontSize: 12, marginTop: 2 },
  tokenBox: { marginTop: 12, borderColor: C.border, borderWidth: 1, borderRadius: 10, padding: 12 },
  tokenInput: { color: C.text, borderColor: C.border, borderWidth: 1, borderRadius: 8, padding: 10, marginVertical: 8, fontFamily: 'Menlo' },
  tokenRow: { flexDirection: 'row' },
  gap: { marginLeft: 8 },
  doneBtn: { marginTop: 8, borderColor: C.border, borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  undoRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, gap: 12 },
});
