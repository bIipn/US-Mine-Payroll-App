import { StatusBar } from 'expo-status-bar';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import { sendable } from '../domain/accountDeletion';
import { useSyncStatus } from '../services/sync';
import { color, space } from '../theme/theme';
import { WifiOff } from './icons';
import { Txt } from './ui';

/**
 * What the strip says with no signal: that nothing is lost, and when it goes. While the phone works out what it has
 * sent (`checking`, once after a start), the count it last had may be out of date, so it gives none.
 */
export function noSignalWords(server: boolean, waiting: number, checking: boolean): string {
  if (server && waiting > 0 && !checking) {
    return `No signal. ${waiting} ${waiting === 1 ? 'record is' : 'records are'} saved on this phone and will send when you are back in range.`;
  }
  return 'No signal. Everything you do is saved on this phone.';
}

/**
 * Wraps the app. With no signal, a strip is drawn across the top and the
 * screens are told the top of the screen is the bottom of the strip, so their
 * content starts under it. The screens keep their full height, so a form that
 * moves up for the keyboard still moves the whole way, and the tree is the
 * same with signal or without, so nothing on screen resets.
 */
export function SignalFrame({ children }: { children: React.ReactNode }) {
  const online = useSyncStatus((s) => s.online);
  const server = useSyncStatus((s) => s.server);
  // Only what will send once back in range: never what the server will not take as it is, what waits for records from
  // the company that could not be read, or anything while nothing can go (sendable). Nor anything while the company
  // sign-in is signed out: back in range, nothing goes until the person signs in again.
  const willSend = useSyncStatus((s) =>
    s.trouble === 'signed_out' ? 0 : sendable({ waiting: s.waiting, stuck: s.stuck, unread: s.unread, trouble: s.trouble }),
  );
  const checking = useSyncStatus((s) => !!s.checking);
  const insets = useSafeAreaInsets();
  const [height, setHeight] = useState(0);
  const below = online ? insets : { ...insets, top: Math.max(insets.top, height) };
  return (
    <View style={styles.frame}>
      <SafeAreaInsetsContext.Provider value={below}>{children}</SafeAreaInsetsContext.Provider>
      {online ? null : (
        <View
          testID="no-signal"
          style={[styles.strip, { paddingTop: insets.top + 6 }]}
          accessibilityRole="alert"
          onLayout={(e) => setHeight(Math.ceil(e.nativeEvent.layout.height))}
        >
          <WifiOff color={color.white} size={20} strokeWidth={2.5} />
          <Txt v="smallStrong" c={color.white} style={styles.words}>{noSignalWords(server, willSend, checking)}</Txt>
          {/* Light status bar icons on the dark strip. */}
          <StatusBar style="light" />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1 },
  strip: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: color.ink,
    paddingHorizontal: space.lg,
    paddingBottom: 8,
  },
  words: { flex: 1 },
});
