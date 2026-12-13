import { describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { isMentionForMe } from '$lib/utils/mentions';

function installMockStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const mockStorage = {
    get length() {
      return store.size;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      store.set(k, v);
    },
    removeItem(k: string) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
  };
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: mockStorage, configurable: true });
  Object.defineProperty(globalThis, 'window', {
    value: {
      localStorage: mockStorage,
      addEventListener() {},
      removeEventListener() {},
    },
    configurable: true,
  });
  return {
    store,
    restore() {
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true });
      Object.defineProperty(globalThis, 'localStorage', { value: prevLocalStorage, configurable: true });
    },
  };
}

describe('isMentionForMe', () => {
  it('treats replies to own messages as mentions regardless of text', () => {
    expect(
      isMentionForMe('tamamdir', {
        username: 'dosto',
        online: true,
        canMentionEveryone: false,
        replyToOwnMessage: true,
      })
    ).toBe(true);
    expect(
      isMentionForMe('selam @dosto', {
        username: 'dosto',
        online: false,
        canMentionEveryone: false,
        replyToOwnMessage: false,
      })
    ).toBe(true);
    expect(
      isMentionForMe('selam herkes', {
        username: 'dosto',
        online: true,
        canMentionEveryone: true,
        replyToOwnMessage: false,
      })
    ).toBe(false);
  });
});

describe('settingsPrefs reactionNotifyMode migration', () => {
  it('migrates legacy dm_only and never values cleanly', async () => {
    const env1 = installMockStorage({
      ldchat_settings_prefs_v1: JSON.stringify({ reactionNotifyMode: 'dm_only' }),
    });
    try {
      vi.resetModules();
      const mod1 = await import('./settingsPrefs');
      expect(get(mod1.settingsPrefs).reactionNotifyMode).toBe('own_messages');
    } finally {
      env1.restore();
    }

    const env2 = installMockStorage({
      ldchat_settings_prefs_v1: JSON.stringify({ reactionNotifyMode: 'never' }),
    });
    try {
      vi.resetModules();
      const mod2 = await import('./settingsPrefs');
      expect(get(mod2.settingsPrefs).reactionNotifyMode).toBe('off');
    } finally {
      env2.restore();
    }
  });
});

describe('notification mutes, reaction routing & sign-out hygiene', () => {
  it('toggles muted channels/spaces, filters reactions, and resets cleanly on sign-out', async () => {
    const env = installMockStorage();
    try {
      vi.resetModules();
      const notifMod = await import('./notifications');
      const prefsMod = await import('./settingsPrefs');

      expect(notifMod.toggleChannelMute('ch-1')).toBe(true);
      expect(notifMod.isChannelMuted('ch-1')).toBe(true);
      expect(notifMod.toggleSpaceMute('sp-1')).toBe(true);
      expect(notifMod.isSpaceMuted('sp-1')).toBe(true);

      prefsMod.settingsPrefs.update({ reactionNotifyMode: 'own_messages' });
      await notifMod.toastStore.notifyReaction({
        channelId: 'ch-open',
        spaceId: 'sp-open',
        channelName: 'genel',
        messageId: 'm-other',
        emoji: '🔥',
        reactorName: 'Ali',
        isOwnMessage: false,
      });
      expect(get(notifMod.notificationStore)).toHaveLength(0);

      await notifMod.toastStore.notifyReaction({
        channelId: 'ch-open',
        spaceId: 'sp-open',
        channelName: 'genel',
        messageId: 'm-own',
        emoji: '🔥',
        reactorName: 'Ali',
        isOwnMessage: true,
      });
      expect(get(notifMod.notificationStore)).toHaveLength(1);
      expect(get(notifMod.notificationStore)[0].title).toContain('🔥');

      // Muted space suppresses reaction notifications even on own messages
      await notifMod.toastStore.notifyReaction({
        channelId: 'ch-in-muted',
        spaceId: 'sp-1',
        channelName: 'muted',
        messageId: 'm-own-2',
        emoji: '❤️',
        reactorName: 'Ali',
        isOwnMessage: true,
      });
      expect(get(notifMod.notificationStore)).toHaveLength(1);

      notifMod.resetNotificationStore();
      expect(get(notifMod.notificationStore)).toHaveLength(0);
      expect(get(notifMod.mutedChannelsStore).size).toBe(0);
      expect(get(notifMod.mutedSpacesStore).size).toBe(0);
      expect(env.store.has('veilanon_notifications_history_v1')).toBe(false);
      expect(env.store.has('ldchat_muted_channels')).toBe(false);
      expect(env.store.has('ldchat_muted_spaces')).toBe(false);
    } finally {
      env.restore();
    }
  });
});

describe('spaceStore unread snapshot & markRead watermark', () => {
  it('tracks mentionCount, applies exact snapshots, and sets lastReadMessageId on markRead', async () => {
    const env = installMockStorage();
    try {
      vi.resetModules();
      const { spaceStore } = await import('./spaces');
      spaceStore.setChannels('sp-1', [
        {
          id: 'ch-1',
          spaceId: 'sp-1',
          name: 'genel',
          channelType: 'text',
          position: 0,
          isNsfw: false,
          isE2ee: true,
          unreadCount: 0,
          mentionCount: 0,
          mentioned: false,
          lastMessageId: null,
          lastReadMessageId: null,
          lastReadAt: 0,
        },
      ]);

      spaceStore.applyChannelUnreadSnapshot('ch-1', 4, 2, true, 'msg-4');
      let ch = get(spaceStore).channelsBySpace['sp-1'][0];
      expect(ch.unreadCount).toBe(4);
      expect(ch.mentionCount).toBe(2);
      expect(ch.mentioned).toBe(true);
      expect(ch.lastMessageId).toBe('msg-4');

      spaceStore.markRead('ch-1', 'msg-4');
      ch = get(spaceStore).channelsBySpace['sp-1'][0];
      expect(ch.unreadCount).toBe(0);
      expect(ch.mentionCount).toBe(0);
      expect(ch.mentioned).toBe(false);
      expect(ch.lastReadMessageId).toBe('msg-4');
      expect((ch.lastReadAt ?? 0) > 0).toBe(true);
    } finally {
      env.restore();
    }
  });
});
