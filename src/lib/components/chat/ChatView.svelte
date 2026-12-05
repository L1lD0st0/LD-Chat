<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { messageStore } from '$lib/stores/messages';
  import { permissionsStore } from '$lib/stores/permissions';
  import { spaceStore } from '$lib/stores/spaces';
  import { uiStore } from '$lib/stores/ui';
  import { authStore } from '$lib/stores/auth';
  import { toastStore, unreadNotificationCount } from '$lib/stores/notifications';
  import NotificationCenter from '../ui/NotificationCenter.svelte';
  import MessageList from './MessageList.svelte';
  import MessageInput from './MessageInput.svelte';
  import TypingIndicator from './TypingIndicator.svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { mediaStore } from '$lib/stores/media';
  import { callStore } from '$lib/stores/call';
  import { friendsStore } from '$lib/stores/friends';
  import { socialApi, type UserProfileInfo } from '$lib/api/tauri';
  import Avatar from '../ui/Avatar.svelte';
  import Icon from '../ui/Icon.svelte';
  import VideoCall from '../media/VideoCall.svelte';
  import E2eeCallBadge from '../media/E2eeCallBadge.svelte';
  import type { Message } from '$lib/stores/messages';

  let { channelId, isDm = false } = $props<{ channelId: string; isDm?: boolean }>();

  const messages = $derived($messageStore);
  const auth = $derived($authStore);
  const spaces = $derived($spaceStore);
  const ui = $derived($uiStore);
  const media = $derived($mediaStore);
  const friends = $derived($friendsStore);

  const currentChannel = $derived(
    isDm
      ? spaces.dmChannels.find(c => c.id === channelId)
      : Object.values(spaces.channelsBySpace).flat().find(c => c.id === channelId)
  );

  const isGroupDm = $derived(currentChannel?.channelType === 'group_dm');
  const isVoiceChannel = $derived(currentChannel?.channelType === 'voice');
  const isInThisVoiceCall = $derived(isVoiceChannel && media.isInCall && media.channelId === channelId);
  const voiceParticipantCount = $derived(
    isInThisVoiceCall ? Math.max(1, media.participants.length + 1) : 0
  );
  const isInThisDmCall = $derived(isDm && media.isInCall && media.channelId === channelId);
  const channelMessages = $derived(messages.byChannel[channelId] ?? []);

  // 1:1 DM'de karşı kullanıcıyı önce kesin `peerId` üzerinden çöz (isim çakışmasından kaçın)
  const peerFriend = $derived.by(() => {
    if (!isDm || isGroupDm || !currentChannel) return null;
    if (currentChannel.peerId) {
      const byId = friends.friends.find(f => f.userId === currentChannel.peerId);
      if (byId) return byId;
    }
    if (currentChannel.name) {
      return (
        friends.friends.find(
          f =>
            f.displayName === currentChannel.name ||
            f.username === currentChannel.name ||
            `@${f.username}` === currentChannel.name
        ) ?? null
      );
    }
    return null;
  });

  // Arkadaş listesinde olmayan 1:1 DM muhatapları için profil önbelleği
  let fetchedPeerProfile = $state<UserProfileInfo | null>(null);

  $effect(() => {
    const pid = isDm && !isGroupDm ? (currentChannel?.peerId ?? null) : null;
    if (!pid || peerFriend) {
      fetchedPeerProfile = null;
      return;
    }
    let cancelled = false;
    socialApi
      .getUserProfile(pid)
      .then(profile => {
        if (!cancelled) fetchedPeerProfile = profile;
      })
      .catch(() => {
        if (!cancelled) fetchedPeerProfile = null;
      });
    return () => {
      cancelled = true;
    };
  });

  const peerUserId = $derived(
    currentChannel?.peerId || peerFriend?.userId || fetchedPeerProfile?.userId || ''
  );
  const peerDisplayName = $derived(
    peerFriend?.displayName ||
      fetchedPeerProfile?.displayName ||
      currentChannel?.name ||
      'Direkt Mesaj'
  );
  const peerUsername = $derived(
    peerFriend?.username || fetchedPeerProfile?.username || ''
  );
  const peerAvatarHash = $derived(
    peerFriend?.avatarHash ?? fetchedPeerProfile?.avatarHash ?? currentChannel?.avatarHash ?? null
  );
  const peerPresence = $derived.by(() => {
    const raw =
      peerFriend?.onlineStatus ||
      fetchedPeerProfile?.onlineStatus ||
      currentChannel?.onlineStatus ||
      'offline';
    return (raw === 'invisible' ? 'offline' : raw) as 'online' | 'away' | 'dnd' | 'offline';
  });

  const inputPlaceholder = $derived.by(() => {
    if (isDm && !isGroupDm) {
      return `@${peerUsername || peerDisplayName} kişisine mesaj gönder`;
    }
    if (isGroupDm) {
      return `${currentChannel?.name ?? 'Grup'} grubuna mesaj gönder`;
    }
    return currentChannel ? `#${currentChannel.name} kanalına mesaj yaz` : 'Mesaj yaz...';
  });

  function openPeerProfile() {
    if (!peerUserId) return;
    uiStore.openModal('user-profile', {
      userId: peerUserId,
      username: peerUsername || peerDisplayName,
      displayName: peerDisplayName,
      avatarHash: peerAvatarHash,
      onlineStatus: peerPresence,
    });
  }

  let loading = $state(false);
  let joiningVoice = $state(false);

  // Header panelleri: arama + sabitlenmiş mesajlar
  let searchOpen = $state(false);
  let searchQuery = $state('');
  let searchResults = $state<Message[]>([]);
  let searchBusy = $state(false);
  let searchDone = $state(false);
  let pinnedOpen = $state(false);
  let pinnedList = $state<Message[]>([]);
  let pinnedBusy = $state(false);
  let notifOpen = $state(false);

  async function runSearch() {
    const q = searchQuery.trim();
    if (q.length < 2 || searchBusy) return;
    searchBusy = true;
    searchDone = true;
    try {
      searchResults = await invoke<Message[]>('search_messages', {
        channelId: isDm ? null : channelId,
        query: q,
        limit: 25,
      });
    } catch {
      searchResults = [];
    } finally {
      searchBusy = false;
    }
  }

  async function openPinned() {
    pinnedOpen = !pinnedOpen;
    if (pinnedOpen && pinnedList.length === 0 && !pinnedBusy) {
      pinnedBusy = true;
      try {
        pinnedList = await invoke<Message[]>('get_pinned_messages', { channelId });
      } catch {
        pinnedList = [];
      } finally {
        pinnedBusy = false;
      }
    }
  }

  function goToMessage(msg: Message) {
    searchOpen = false;
    if (msg.channelId && msg.channelId !== channelId) {
      uiStore.navigate(ui.activeSpaceId, msg.channelId);
    }
    setTimeout(() => {
      document.getElementById(`msg-${msg.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 250);
  }

  $effect(() => {
    if (channelId && !isVoiceChannel) {
      void messageStore.loadMessages(channelId);
      void invoke('mark_as_read', { channelId }).catch(() => {});
      spaceStore.markRead(channelId);
    }
    if (channelId && !currentChannel) {
      if (!isDm && ui.activeSpaceId) {
        void spaceStore.loadChannels(ui.activeSpaceId);
      } else if (isDm) {
        void spaceStore.loadDms();
      }
    }
  });

  onMount(async () => {
    if (!isVoiceChannel) {
      await messageStore.loadMessages(channelId);
      await invoke('mark_as_read', { channelId }).catch(() => {});
      spaceStore.markRead(channelId);
    }
    if (!currentChannel) {
      if (!isDm && ui.activeSpaceId) {
        await spaceStore.loadChannels(ui.activeSpaceId);
      } else if (isDm) {
        await spaceStore.loadDms();
      }
    }
  });

  async function handleJoinVoice(withCamera = false) {
    if (joiningVoice) return;
    joiningVoice = true;
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Bağlantı zaman aşımına uğradı.')), 20000)
    );
    try {
      if (media.isInCall && media.channelId !== channelId) {
        await Promise.race([mediaStore.switchVoiceChannel(channelId, withCamera), timeout]);
      } else {
        await Promise.race([mediaStore.joinVoice(channelId, withCamera), timeout]);
      }
    } catch (err) {
      const msg = String(err);
      if (!msg.includes('Client initiated disconnect') && !msg.includes('cancelled')) {
        toastStore.error(`Ses kanalına katılamadı: ${msg.replace(/^Error:\s*/, '')}`);
      }
    } finally {
      joiningVoice = false;
    }
  }

  async function handleDmCall(withCamera: boolean) {
    if (joiningVoice) return;
    if (media.isInCall && media.channelId === channelId) {
      if (withCamera) {
        await mediaStore.toggleCamera();
      }
      return;
    }
    joiningVoice = true;
    callStageMode = 'split';
    try {
      if (isDm && !isGroupDm) {
        if (!peerUserId) {
          toastStore.error('Arama yapılacak kullanıcı bulunamadı.');
          return;
        }
        await mediaStore.startDirectCall(peerUserId, channelId, { video: withCamera });
      } else if (media.isInCall) {
        await mediaStore.switchVoiceChannel(channelId, withCamera);
      } else {
        await mediaStore.joinVoice(channelId, withCamera);
      }
      toastStore.success(withCamera ? 'Görüntülü arama başlatıldı.' : 'Sesli arama başlatıldı.');
    } catch (err) {
      const msg = String(err);
      if (!msg.includes('Client initiated disconnect') && !msg.includes('cancelled')) {
        toastStore.error(`Arama başlatılamadı: ${msg.replace(/^Error:\s*/, '')}`);
      }
    } finally {
      joiningVoice = false;
    }
  }

  async function handleLeaveDmCall() {
    callStore.end();
    callStageMode = 'split';
  }

  async function clearHistory() {
    if (!channelId) return;
    const ok = await uiStore.confirm(
      'Bu kanaldaki tüm mesajları silmek istediğine emin misin? Bu işlem geri alınamaz.',
      { title: 'Sohbeti Temizle', confirmLabel: 'Tümünü Sil', danger: true }
    );
    if (!ok) return;
    try {
      await messageStore.clearChannel(channelId);
      toastStore.success('Sohbet geçmişi temizlendi.');
    } catch (err) {
      toastStore.error(`Temizlenemedi: ${String(err).replace(/^Error:\s*/, '')}`);
    }
  }

  let callStageMode = $state<'full' | 'split'>('split');
  let videoCallRef = $state<ReturnType<typeof VideoCall> | null>(null);
</script>

<div class="veil-chat">
  <!-- Header -->
  <header class="veil-chat-header">
    <button
      class="btn-icon"
      onclick={() => uiStore.toggleChannelList()}
      title="Kanal listesi"
      aria-label="Toggle channel list"
      style="display: none;" 
    >☰</button>

    <div class="veil-chat-title-group">
      {#if isDm && !isGroupDm}
        <button
          type="button"
          class="veil-chat-dm-peer"
          onclick={openPeerProfile}
          title="Profili Gör"
        >
          <Avatar name={peerDisplayName} hash={peerAvatarHash} presence={peerPresence} size="sm" />
          <div class="veil-chat-dm-info">
            <span class="veil-chat-dm-name">{peerDisplayName}</span>
            {#if peerUsername}
              <span class="veil-chat-dm-tag">@{peerUsername}</span>
            {/if}
          </div>
        </button>
      {:else}
        <span class="veil-chat-title">
          {#if currentChannel?.channelType === 'voice'}
            <Icon name="volume" size={18} class="veil-chat-type-icon" />
          {:else if currentChannel?.channelType === 'announcement'}
            <Icon name="megaphone" size={18} class="veil-chat-type-icon" />
          {:else if currentChannel?.channelType === 'forum'}
            <Icon name="chat" size={18} class="veil-chat-type-icon" />
          {:else if isGroupDm}
            <Icon name="users" size={18} class="veil-chat-type-icon" />
          {:else}
            <span class="veil-chat-type-icon veil-chat-hash">#</span>
          {/if}
          <span>{currentChannel?.name && currentChannel.name.length === 36 && currentChannel.name.includes('-') ? (currentChannel.channelType === 'voice' ? 'Ses Kanalı' : 'Kanal') : (currentChannel?.name ?? 'Kanal')}</span>
        </span>
        {#if isInThisVoiceCall}
          <span class="veil-voice-header-count">• {voiceParticipantCount} kişi</span>
        {/if}
      {/if}
    </div>

    {#if currentChannel?.channelType === 'announcement'}
      <span class="veil-announcement-badge" title="Duyuru kanalı">
        Duyuru
      </span>
    {/if}

    {#if isVoiceChannel}
      <E2eeCallBadge />
    {:else if currentChannel?.isE2ee || isDm}
      <span class="veil-e2ee-badge" title="Bu sohbet uçtan uca şifrelidir (E2EE). Mesaj içeriği sunucu tarafından okunamaz." role="status">
        <Icon name="lock" size={11} />
        E2EE
      </span>
    {/if}

    <div class="veil-header-actions">
      {#if isDm}
        <button
          type="button"
          class="btn-icon veil-dm-call-action"
          class:in-call={isInThisDmCall}
          disabled={joiningVoice}
          title={isInThisDmCall ? 'Sesli arama aktif' : 'Sesli Arama Başlat'}
          aria-label={isInThisDmCall ? 'Sesli arama aktif' : 'Sesli arama başlat'}
          onclick={() => void handleDmCall(false)}
        >
          <Icon name="phone" size={17} />
        </button>
        <button
          type="button"
          class="btn-icon veil-dm-call-action"
          class:in-call={isInThisDmCall && media.isCameraOn}
          disabled={joiningVoice}
          title={isInThisDmCall ? (media.isCameraOn ? 'Kamerayı Kapat' : 'Kamerayı Aç') : 'Görüntülü Arama Başlat'}
          aria-label={isInThisDmCall ? 'Kamerayı aç/kapat' : 'Görüntülü arama başlat'}
          onclick={() => void handleDmCall(true)}
        >
          <Icon name="video" size={17} />
        </button>
        {#if isInThisDmCall}
          <button
            type="button"
            class="btn-icon veil-dm-hangup-action"
            title="Aramayı Sonlandır"
            aria-label="Aramayı sonlandır"
            onclick={() => void handleLeaveDmCall()}
          >
            <Icon name="phone-off" size={16} />
          </button>
        {/if}
        <span class="veil-header-divider" aria-hidden="true"></span>
      {/if}

      <div class="veil-header-panel-wrap">
        <button class="btn-icon" title="Ara" aria-label="Mesajlarda ara" aria-expanded={searchOpen} onclick={() => { searchOpen = !searchOpen; pinnedOpen = false; notifOpen = false; }}><Icon name="search" size={16} /></button>
        {#if searchOpen}
          <div class="veil-header-panel veil-pop-in" role="dialog" aria-label="Mesaj ara">
            <div class="veil-header-panel-search">
              <input
                class="veil-input"
                type="text"
                placeholder="Mesaj ara… (min 2 karakter)"
                aria-label="Arama terimi"
                autocomplete="off"
                bind:value={searchQuery}
                onkeydown={(e) => { if (e.key === 'Enter') runSearch(); }}
              />
              <button class="btn btn-primary btn-sm" onclick={runSearch} disabled={searchQuery.trim().length < 2 || searchBusy}>
                Ara
              </button>
            </div>
            <div class="veil-header-panel-results">
              {#if searchBusy}
                <div class="veil-panel-state"><div class="veil-spinner veil-spinner-sm"></div></div>
              {:else if searchDone && searchResults.length === 0}
                <p class="veil-panel-state">Sonuç bulunamadı.</p>
              {:else}
                {#each searchResults as msg (msg.id)}
                  <button class="veil-search-hit" onclick={() => goToMessage(msg)}>
                    <span class="veil-search-hit-author">{msg.senderId === auth.identity?.id ? 'Sen' : (msg.senderName ?? msg.senderId.slice(0, 8))}</span>
                    <span class="veil-search-hit-text">{msg.content ?? ''}</span>
                  </button>
                {/each}
              {/if}
            </div>
          </div>
        {/if}
      </div>

      <button
        type="button"
        class="btn-icon veil-header-bell-btn"
        class:active={notifOpen}
        title="Bildirimler"
        aria-label="Bildirimler"
        aria-expanded={notifOpen}
        onclick={() => { notifOpen = !notifOpen; searchOpen = false; pinnedOpen = false; }}
      >
        <Icon name="bell" size={16} />
        {#if $unreadNotificationCount > 0}
          <span class="veil-header-notif-dot" aria-hidden="true"></span>
        {/if}
      </button>

      {#if !isVoiceChannel}
        <div class="veil-header-panel-wrap">
          <button class="btn-icon" title="Sabitlenmiş mesajlar" aria-label="Sabitlenmiş mesajlar" aria-expanded={pinnedOpen} onclick={() => { openPinned(); searchOpen = false; notifOpen = false; }}><Icon name="pin" size={16} /></button>
          {#if pinnedOpen}
            <div class="veil-header-panel veil-pop-in" role="dialog" aria-label="Sabitlenmiş mesajlar">
              <div class="veil-header-panel-title">Sabitlenmiş Mesajlar</div>
              <div class="veil-header-panel-results">
                {#if pinnedBusy}
                  <div class="veil-panel-state"><div class="veil-spinner veil-spinner-sm"></div></div>
                {:else if pinnedList.length === 0}
                  <p class="veil-panel-state">Bu kanalda sabitlenmiş mesaj yok.</p>
                {:else}
                  {#each pinnedList as msg (msg.id)}
                    <button class="veil-search-hit" onclick={() => goToMessage(msg)}>
                      <span class="veil-search-hit-pin"><Icon name="pin" size={11} /></span>
                      <span class="veil-search-hit-text">{msg.content ?? ''}</span>
                    </button>
                  {/each}
                {/if}
              </div>
            </div>
          {/if}
        </div>
      {/if}
      {#if !isVoiceChannel && channelMessages.length > 0 && ($permissionsStore.isOwner || $permissionsStore.isAdmin || $permissionsStore.has('manage_messages'))}
        <button
          class="btn-icon"
          title="Sohbeti Temizle"
          aria-label="Sohbet geçmişini temizle"
          onclick={clearHistory}
        ><Icon name="trash" size={16} /></button>
      {/if}
      {#if !isDm || isGroupDm}
        <button
          class="btn-icon"
          class:active={ui.showMemberList}
          title="Üye listesi"
          aria-label="Üye listesini aç/kapat"
          onclick={() => uiStore.toggleMemberList()}
        ><Icon name="users" size={16} /></button>
      {/if}
      {#if isInThisVoiceCall}
        <button
          type="button"
          class="btn-icon"
          title="Tam Ekran Yap"
          aria-label="Tam ekran yap"
          onclick={() => void videoCallRef?.toggleFullscreen()}
        >
          <Icon name="maximize-2" size={15} />
        </button>
      {/if}
    </div>
  </header>

  <NotificationCenter open={notifOpen} onClose={() => (notifOpen = false)} />

  <!-- Content -->
  {#if isVoiceChannel}
    <div class="veil-voice-stage-full">
      {#if media.isInCall && media.channelId === channelId}
        <VideoCall bind:this={videoCallRef} hideTopbar={true} />
      {:else}
        <div class="veil-voice-lobby">
          <div class="veil-voice-lobby-card">
            <div class="veil-voice-lobby-icon">
              <Icon name="volume" size={36} />
            </div>
            <h3>{currentChannel?.name && currentChannel.name.length === 36 && currentChannel.name.includes('-') ? 'Ses Kanalı' : (currentChannel?.name ?? 'Ses Kanalı')}</h3>
            <p class="veil-voice-lobby-desc">
              {#if joiningVoice}
                Ses kanalına bağlanılıyor…
              {:else}
                Bu ses kanalına bağlı değilsiniz. Diğer üyelerle sesli veya görüntülü görüşmek için odaya katılın.
              {/if}
            </p>
            <div class="veil-voice-lobby-actions">
              <button
                type="button"
                class="btn btn-primary"
                style="padding: 10px 24px; font-size: 14px; font-weight: 600; gap: 8px;"
                disabled={joiningVoice}
                onclick={() => handleJoinVoice(false)}
              >
                {#if joiningVoice}
                  <div class="veil-spinner veil-spinner-sm"></div>
                  <span>Bağlanılıyor…</span>
                {:else}
                  <Icon name="phone" size={16} />
                  <span>Sese Katıl</span>
                {/if}
              </button>
              <button
                type="button"
                class="btn btn-secondary"
                style="padding: 10px 20px; font-size: 14px; font-weight: 600; gap: 8px;"
                disabled={joiningVoice}
                onclick={() => handleJoinVoice(true)}
              >
                <Icon name="camera" size={16} />
                <span>Kamera ile Katıl</span>
              </button>
            </div>
          </div>
        </div>
      {/if}
    </div>
  {:else}
    {#if isInThisDmCall}
      {#if callStageMode === 'full'}
        <div class="veil-voice-stage-full veil-dm-full-stage">
          <div class="veil-dm-stage-header">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              onclick={() => (callStageMode = 'split')}
              title="Sohbeti Göster (Bölünmüş Görünüm)"
            >
              <Icon name="chat" size={14} />
              <span>Sohbeti Göster</span>
            </button>
          </div>
          <VideoCall />
        </div>
      {:else}
        <div class="veil-dm-call-panel">
          <div class="veil-dm-stage-header-mini">
            <button
              type="button"
              class="btn-icon veil-dm-expand-btn"
              onclick={() => (callStageMode = 'full')}
              title="Tam Sahne Görünümü"
              aria-label="Tam sahne görünümü"
            >
              <Icon name="maximize-2" size={14} />
            </button>
          </div>
          <VideoCall />
        </div>
      {/if}
    {/if}

    {#if !isInThisDmCall || callStageMode === 'split'}
      <!-- Text channel / DM view -->
      {#if loading}
        <div class="veil-loading-messages">
          <div class="veil-spinner"></div>
        </div>
      {:else if channelMessages.length === 0}
        {#if isDm && !isGroupDm}
          <div class="veil-dm-welcome">
            <div class="veil-dm-welcome-card">
              <Avatar name={peerDisplayName} hash={peerAvatarHash} presence={peerPresence} size="2xl" />
              <h3 class="veil-dm-welcome-name">{peerDisplayName}</h3>
              {#if peerUsername}
                <span class="veil-dm-welcome-handle">@{peerUsername}</span>
              {/if}
              <p class="veil-dm-welcome-desc">
                Bu, <strong>{peerDisplayName}</strong> ile uçtan uca şifreli özel sohbet geçmişinin başlangıcı.
              </p>
              <div class="veil-dm-welcome-actions">
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  disabled={joiningVoice}
                  onclick={() => void handleDmCall(false)}
                >
                  <Icon name="phone" size={14} />
                  <span>Sesli Ara</span>
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  disabled={joiningVoice}
                  onclick={() => void handleDmCall(true)}
                >
                  <Icon name="video" size={14} />
                  <span>Görüntülü Ara</span>
                </button>
                {#if peerUserId}
                  <button type="button" class="btn btn-ghost btn-sm" onclick={openPeerProfile}>
                    <Icon name="user" size={14} />
                    <span>Profil</span>
                  </button>
                {/if}
              </div>
            </div>
          </div>
        {:else}
          <div class="veil-empty-state">
            <Icon name="chat" size={32} />
            <p>Henüz mesaj yok</p>
          </div>
        {/if}
      {:else}
        <MessageList {channelId} channelName={isDm && !isGroupDm ? peerDisplayName : (currentChannel?.name ?? 'kanal')} />
      {/if}

      <TypingIndicator {channelId} />

      <div class="veil-input-area">
        <MessageInput
          {channelId}
          placeholder={inputPlaceholder}
        />
      </div>
    {/if}
  {/if}
</div>

<style>
  .veil-voice-stage-full {
    flex: 1;
    width: 100%;
    height: 100%;
    min-height: 0;
    min-width: 0;
    display: flex;
    overflow: hidden;
    /* Add bottom padding so the VideoCall footer isn't hidden by the VoiceBar */
    padding-bottom: 0;
  }
  .veil-voice-lobby {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--space-6, 1.5rem);
    background: transparent;
  }
  .veil-voice-lobby-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    max-width: 420px;
    padding: var(--space-6, 1.5rem);
    background: color-mix(in srgb, var(--veil-bg-elevated, #171b26) 80%, transparent);
    backdrop-filter: blur(24px);
    -webkit-backdrop-filter: blur(24px);
    border: 1px solid var(--veil-border, rgba(255, 255, 255, 0.1));
    border-radius: var(--radius-xl, 1rem);
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
    gap: var(--space-3, 0.75rem);
  }
  .veil-voice-lobby-icon {
    width: 72px;
    height: 72px;
    border-radius: 50%;
    background: var(--veil-brand-subtle, rgba(124, 58, 237, 0.12));
    border: 1px solid var(--veil-brand-border, rgba(124, 58, 237, 0.25));
    color: var(--veil-brand, #7c3aed);
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: var(--space-2, 0.5rem);
  }
  .veil-voice-lobby-card h3 {
    font-size: var(--text-lg, 1.125rem);
    font-weight: 700;
    color: var(--veil-text-primary, #f1f5f9);
    margin: 0;
  }
  .veil-voice-lobby-desc {
    font-size: var(--text-sm, 0.875rem);
    color: var(--veil-text-secondary, #94a3b8);
    line-height: 1.5;
    margin: 0;
  }
  .veil-voice-lobby-actions {
    display: flex;
    align-items: center;
    gap: var(--space-3, 0.75rem);
    margin-top: var(--space-2, 0.5rem);
    flex-wrap: wrap;
    justify-content: center;
  }
  .veil-dm-full-stage {
    position: relative;
    flex: 1;
    width: 100%;
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .veil-dm-stage-header {
    position: absolute;
    top: 12px;
    right: 16px;
    z-index: var(--z-header);
    display: flex;
    align-items: center;
    gap: 8px;
    background: color-mix(in srgb, var(--veil-bg-elevated) 80%, transparent);
    backdrop-filter: blur(8px);
    padding: 4px 8px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--veil-border-subtle);
  }
  .veil-dm-stage-header-mini {
    position: absolute;
    top: 8px;
    right: 12px;
    z-index: var(--z-header);
  }
  .veil-dm-expand-btn {
    width: 28px;
    height: 28px;
    border-radius: var(--radius-md, 8px);
    background: var(--veil-bg-elevated, #1a1e2d);
    border: 1px solid var(--veil-border-subtle, rgba(255, 255, 255, 0.1));
  }

  .veil-dm-call-panel {
    height: clamp(260px, 46vh, 520px);
    min-height: 240px;
    border-bottom: 1px solid var(--veil-border-subtle);
    background: var(--veil-bg-void);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    flex-shrink: 0;
    position: relative;
  }
  .veil-header-divider {
    width: 1px;
    height: 18px;
    background: var(--veil-border);
    margin: 0 4px;
    flex-shrink: 0;
  }
  .veil-dm-call-action.in-call {
    color: var(--veil-success);
    background: color-mix(in srgb, var(--veil-success) 16%, transparent);
  }
  .veil-dm-hangup-action {
    color: var(--veil-danger);
    background: color-mix(in srgb, var(--veil-danger) 14%, transparent);
  }
  .veil-dm-hangup-action:hover {
    background: var(--veil-danger);
    color: #fff;
  }
  .veil-dm-welcome {
    flex: 1;
    display: flex;
    align-items: flex-end;
    justify-content: flex-start;
    padding: var(--space-6);
    overflow-y: auto;
  }
  .veil-dm-welcome-card {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-2);
    max-width: 520px;
  }
  .veil-dm-welcome-name {
    font-size: var(--text-2xl);
    font-weight: 700;
    color: var(--veil-text-primary);
    margin: var(--space-1) 0 0;
    line-height: 1.2;
  }
  .veil-dm-welcome-handle {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--veil-text-muted);
  }
  .veil-dm-welcome-desc {
    font-size: var(--text-sm);
    color: var(--veil-text-secondary);
    line-height: var(--leading-relaxed);
    margin: var(--space-1) 0 var(--space-2);
  }
  .veil-dm-welcome-actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
  }
  .veil-loading-messages {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .veil-empty-state {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-3);
    color: var(--veil-text-muted);
    font-size: var(--text-sm);
  }
  .veil-chat-title-group {
    display: flex;
    align-items: center;
    min-width: 0;
    gap: var(--space-2);
  }
  .veil-chat-dm-peer {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    background: transparent;
    border: none;
    padding: 3px 8px 3px 4px;
    border-radius: var(--radius-lg);
    cursor: pointer;
    text-align: left;
    transition: background var(--t-fast);
  }
  .veil-chat-dm-peer:hover {
    background: var(--veil-channel-hover);
  }
  .veil-chat-dm-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .veil-chat-dm-name {
    font-size: var(--text-md);
    font-weight: 700;
    color: var(--veil-text-primary);
    line-height: 1.2;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-chat-dm-tag {
    font-size: 11px;
    font-weight: 600;
    color: var(--veil-text-muted);
    line-height: 1.1;
  }
  .veil-voice-header-count {
    font-size: 12px;
    font-weight: 500;
    color: var(--veil-text-muted, #6b7280);
    white-space: nowrap;
  }
  .veil-header-bell-btn {
    position: relative;
  }
  .veil-header-notif-dot {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--veil-brand, #10b981);
  }
  .veil-chat-type-icon {
    color: var(--veil-text-muted);
    display: inline-flex;
    flex-shrink: 0;
  }
  .veil-chat-hash {
    font-weight: 700;
    font-size: var(--text-md);
  }

  .veil-announcement-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--radius-full);
    background: color-mix(in srgb, var(--veil-warning) 14%, transparent);
    border: 1px solid color-mix(in srgb, var(--veil-warning) 30%, transparent);
    color: var(--veil-warning);
    font-size: var(--text-xs);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .veil-header-panel-wrap { position: relative; }
  .veil-header-panel {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    z-index: var(--z-popover);
    width: 320px;
    max-width: calc(100vw - var(--space-4));
    background: var(--veil-bg-raised);
    border: 1px solid var(--veil-border);
    border-radius: var(--radius-xl);
    box-shadow: var(--veil-shadow-menu);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .veil-header-panel-search {
    display: flex;
    gap: var(--space-2);
    padding: var(--space-2);
    border-bottom: 1px solid var(--veil-border-subtle);
  }
  .veil-header-panel-title {
    padding: var(--space-3) var(--space-3) var(--space-1);
    font-size: var(--text-xs);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: var(--tracking-wider);
    color: var(--veil-text-muted);
  }
  .veil-header-panel-results {
    max-height: 320px;
    overflow-y: auto;
    padding: var(--space-1);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .veil-search-hit {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border: none;
    background: transparent;
    border-radius: var(--radius-md);
    color: var(--veil-text-secondary);
    font-size: var(--text-sm);
    text-align: left;
    cursor: pointer;
    transition: background var(--t-fast), color var(--t-fast);
  }
  .veil-search-hit:hover { background: var(--veil-bg-overlay); color: var(--veil-text-primary); }
  .veil-search-hit-author { font-weight: 600; color: var(--veil-brand); flex-shrink: 0; }
  .veil-search-hit-pin { color: var(--veil-warning); flex-shrink: 0; display: inline-flex; }
  .veil-search-hit-text {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-panel-state {
    padding: var(--space-6) var(--space-3);
    text-align: center;
    color: var(--veil-text-muted);
    font-size: var(--text-sm);
  }
</style>
