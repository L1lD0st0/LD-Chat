<script lang="ts">
  import { onMount } from 'svelte';
  import { authStore } from '$lib/stores/auth';
  import { cryptoApi, identityApi, privacyToolsApi, type ActivitySummary } from '$lib/api/tauri';
  import { formatFingerprint } from '$lib/crypto/verify';
  import { toastStore } from '$lib/stores/notifications';
  import { humanizeError } from '$lib/utils/humanizeError';
  import { uiStore } from '$lib/stores/ui';
  import { open } from '@tauri-apps/plugin-dialog';
  import Avatar, { cacheAvatar } from '$lib/components/ui/Avatar.svelte';
  import BannerImage, { cacheBanner, removeBannerCache } from '$lib/components/ui/BannerImage.svelte';
  import BannerCropModal from '$lib/components/ui/BannerCropModal.svelte';
  import ImageCropModal from '$lib/components/ui/ImageCropModal.svelte';
  import MediaPickerModal from '$lib/components/ui/MediaPickerModal.svelte';
  import GifPicker from '$lib/components/chat/GifPicker.svelte';
  import type { GiphyGif } from '$lib/utils/giphy';
  import { addRecentMedia } from '$lib/utils/recentMedia';
  import Icon from '$lib/components/ui/Icon.svelte';
  import { readLocalImageAsDataUrl } from '$lib/utils/image-loader';
  import { streamerMode, maskUserId, maskText } from '$lib/stores/streamerMode';
  import { privacyShield, isShieldActive, isScreenShareActive, revealedSecretsStore } from '$lib/stores/privacyShield';
  import { copyText as copyToClipboard } from '$lib/utils/clipboard';
  import { PROFILE_GRADIENTS, getProfileGradient } from '$lib/constants/profileGradients';
  import ProfileActivityShowcase from '$lib/components/social/ProfileActivityShowcase.svelte';

  let cropSrc = $state<string | null>(null);
  let avatarCropSrc = $state<string | null>(null);

  let deviceName = $state('…');
  let deviceOs = $state('');
  let fingerprint = $state('');
  let fingerprintError = $state<string | null>(null);
  let signingOut = $state(false);

  let nameDraft = $state('');
  let committedName = $state('');
  let nameError = $state<string | null>(null);
  let savingName = $state(false);

  let usernameDraft = $state('');
  let committedUsername = $state('');
  let usernameError = $state<string | null>(null);
  let savingUsername = $state(false);

  let bioDraft = $state('');
  let committedBio = $state('');
  let savingBio = $state(false);
  let avatarBusy = $state(false);
  let activitySummary = $state<ActivitySummary | null>(null);
  let mediaPickerMode = $state<'avatar' | 'banner' | null>(null);
  let gifPickerOpen = $state<'avatar' | 'banner' | null>(null);
  let savingGradient = $state(false);

  const auth = $derived($authStore);
  const identity = $derived(auth.identity);
  const selectedGradientId = $derived(identity?.profileGradient || 'none');
  const activeProfileGradient = $derived(getProfileGradient(selectedGradientId));

  async function handleSelectGradient(nextId: string | null, label: string) {
    if (!identity || savingGradient) return;
    const currentId = identity.profileGradient || null;
    if (currentId === nextId) return;
    const prev = identity.profileGradient ?? null;
    savingGradient = true;
    authStore.updateIdentity({ profileGradient: nextId });
    try {
      await identityApi.updateProfile({
        displayName: identity.displayName,
        profileGradient: nextId,
        clearProfileGradient: nextId === null,
      });
      toastStore.success(nextId ? `Profil arka planı: ${label}` : 'Profil arka planı varsayılana sıfırlandı.');
    } catch (err) {
      authStore.updateIdentity({ profileGradient: prev });
      toastStore.error(humanizeError(err, 'Profil arka planı kaydedilemedi.'));
    } finally {
      savingGradient = false;
    }
  }
  const trimmedName = $derived(nameDraft.trim());
  const nameUnchanged = $derived(trimmedName === committedName);
  const trimmedUsername = $derived(usernameDraft.trim().toLowerCase());
  const usernameUnchanged = $derived(trimmedUsername === committedUsername.toLowerCase());
  const bioUnchanged = $derived(bioDraft.trim() === committedBio);
  const bioTooLong = $derived(bioDraft.length > 200);
  const devIdRevealed = $derived.by(() => {
    void $revealedSecretsStore;
    return privacyShield.isSecretRevealed('device-id');
  });
  const devIdDisplay = $derived.by(() => {
    void $revealedSecretsStore;
    return privacyShield.formatSecret(identity?.deviceId, 'device-id');
  });
  const fpRevealed = $derived.by(() => {
    void $revealedSecretsStore;
    return privacyShield.isSecretRevealed('fingerprint');
  });

  onMount(async () => {
    void privacyToolsApi.getActivitySummary().then((summary) => { activitySummary = summary; }).catch(() => {});
    try {
      const device = await identityApi.getDeviceInfo();
      deviceName = device.name;
      deviceOs = device.os;
    } catch {
      deviceName = 'Bilinmeyen cihaz';
    }
    try {
      fingerprint = await cryptoApi.fingerprint();
    } catch {
      fingerprintError = 'Parmak izi alınamadı.';
    }
  });

  $effect(() => {
    const display = identity?.displayName ?? '';
    if (display !== committedName) {
      committedName = display;
      nameDraft = display;
    }
    const un = identity?.username ?? '';
    if (un !== committedUsername) {
      committedUsername = un;
      usernameDraft = un;
    }
    const bio = identity?.bio ?? '';
    if (bio !== committedBio) {
      committedBio = bio;
      bioDraft = bio;
    }
  });

  async function saveDisplayName() {
    nameError = null;
    if (!trimmedName) {
      nameError = 'Görünen ad boş olamaz.';
      return;
    }
    if (Array.from(trimmedName).length > 32) {
      nameError = 'Görünen ad en fazla 32 karakter olabilir.';
      return;
    }
    savingName = true;
    try {
      await identityApi.updateProfile({ displayName: trimmedName });
      authStore.updateIdentity({ displayName: trimmedName });
      committedName = trimmedName;
      nameDraft = trimmedName;
      toastStore.success('Görünen ad güncellendi.');
    } catch (err) {
      nameError = humanizeError(err, 'Görünen ad güncellenemedi.');
    } finally {
      savingName = false;
    }
  }

  let checkingUsername = $state(false);
  let usernameAvailable = $state<boolean | null>(null);
  let usernameDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  $effect(() => {
    const un = trimmedUsername;
    usernameAvailable = null;
    if (usernameDebounceTimer) clearTimeout(usernameDebounceTimer);
    if (!un || un === committedUsername || un.length < 3 || !/^[a-z0-9_-]+$/.test(un)) {
      checkingUsername = false;
      return;
    }
    checkingUsername = true;
    usernameDebounceTimer = setTimeout(async () => {
      try {
        const ok = await identityApi.checkUsernameAvailable(un);
        if (trimmedUsername === un) {
          usernameAvailable = ok;
        }
      } catch {
        usernameAvailable = null;
      } finally {
        checkingUsername = false;
      }
    }, 300);
  });

  async function saveUsername() {
    usernameError = null;
    if (!trimmedUsername) {
      usernameError = 'Kullanıcı adı boş olamaz.';
      return;
    }
    if (trimmedUsername.length < 3 || trimmedUsername.length > 32) {
      usernameError = 'Kullanıcı adı 3-32 karakter arasında olmalıdır.';
      return;
    }
    if (!/^[a-z0-9_-]+$/.test(trimmedUsername)) {
      usernameError = 'Kullanıcı adı yalnızca küçük harf, rakam, alt çizgi (_) ve tire (-) içerebilir.';
      return;
    }
    if (usernameAvailable === false) {
      usernameError = 'Bu kullanıcı adı başka birisi tarafından kullanılıyor.';
      return;
    }
    savingUsername = true;
    try {
      await identityApi.updateProfile({
        displayName: identity?.displayName ?? trimmedUsername,
        username: trimmedUsername,
      });
      authStore.updateIdentity({ username: trimmedUsername });
      committedUsername = trimmedUsername;
      usernameDraft = trimmedUsername;
      usernameAvailable = null;
      toastStore.success('Kullanıcı adı güncellendi.');
    } catch (err) {
      usernameError = humanizeError(err, 'Kullanıcı adı güncellenemedi.');
    } finally {
      savingUsername = false;
    }
  }

  async function saveBio() {
    if (bioTooLong || !identity) return;
    savingBio = true;
    try {
      const bio = bioDraft.trim();
      await identityApi.updateProfile({ displayName: identity.displayName, bio: bio || null });
      authStore.updateIdentity({ bio: bio || null });
      committedBio = bio;
      toastStore.success('Hakkında güncellendi.');
    } catch {
      toastStore.error('Hakkında kaydedilemedi.');
    } finally {
      savingBio = false;
    }
  }

  async function changeAvatar() {
    if (avatarBusy) return;
    const selected = await open({
      title: 'Profil fotoğrafı seç',
      multiple: false,
      filters: [{ name: 'Görseller', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
    });
    if (!selected || typeof selected !== 'string') return;
    avatarCropSrc = await readLocalImageAsDataUrl(selected);
  }

  async function handleAvatarCropSave(croppedDataUrl: string) {
    avatarCropSrc = null;
    avatarBusy = true;
    try {
      const hash = await identityApi.setAvatar(croppedDataUrl);
      cacheAvatar(hash, croppedDataUrl);
      if (identity?.id) addRecentMedia(identity.id, 'avatar', hash);
      authStore.updateIdentity({ avatarHash: hash });
      toastStore.success('Profil fotoğrafı güncellendi.');
    } catch {
      toastStore.error('Profil fotoğrafı yüklenemedi.');
    } finally {
      avatarBusy = false;
    }
  }

  async function removeAvatar() {
    if (!identity?.avatarHash) return;
    const ok = await uiStore.confirm('Profil fotoğrafını kaldırmak istiyor musun?', {
      title: 'Fotoğrafı Kaldır',
      confirmLabel: 'Kaldır',
      danger: true,
    });
    if (!ok) return;
    try {
      await identityApi.updateProfile({ displayName: identity.displayName, avatarHash: null });
      authStore.updateIdentity({ avatarHash: null });
      toastStore.success('Profil fotoğrafı kaldırıldı.');
    } catch {
      toastStore.error('Fotoğraf kaldırılamadı.');
    }
  }

  async function applyRecentMedia(target: 'avatar' | 'banner', hash: string) {
    if (!identity || avatarBusy) return;
    avatarBusy = true;
    try {
      if (target === 'avatar') {
        await identityApi.updateProfile({ displayName: identity.displayName, avatarHash: hash });
        addRecentMedia(identity.id, 'avatar', hash);
        authStore.updateIdentity({ avatarHash: hash });
        toastStore.success('Profil fotoğrafı güncellendi.');
      } else {
        await identityApi.updateProfile({ displayName: identity.displayName, bannerHash: hash });
        addRecentMedia(identity.id, 'banner', hash);
        authStore.updateIdentity({ bannerHash: hash });
        toastStore.success('Profil bannerı güncellendi.');
      }
    } catch {
      toastStore.error(
        target === 'avatar' ? 'Profil fotoğrafı güncellenemedi.' : 'Banner güncellenemedi.'
      );
    } finally {
      avatarBusy = false;
    }
  }

  async function handleGifSelect(gif: GiphyGif) {
    const target = gifPickerOpen;
    if (!target || !identity) return;
    gifPickerOpen = null;
    avatarBusy = true;
    try {
      if (target === 'avatar') {
        await identityApi.updateProfile({
          displayName: identity.displayName,
          avatarHash: gif.fullUrl,
        });
        addRecentMedia(identity.id, 'avatar', gif.fullUrl);
        authStore.updateIdentity({ avatarHash: gif.fullUrl });
        toastStore.success('Profil fotoğrafı güncellendi.');
      } else {
        await identityApi.updateProfile({
          displayName: identity.displayName,
          bannerHash: gif.fullUrl,
        });
        addRecentMedia(identity.id, 'banner', gif.fullUrl);
        authStore.updateIdentity({ bannerHash: gif.fullUrl });
        toastStore.success('Profil bannerı güncellendi.');
      }
    } catch {
      toastStore.error(
        target === 'avatar' ? 'Profil fotoğrafı güncellenemedi.' : 'Banner yüklenemedi.'
      );
    } finally {
      avatarBusy = false;
    }
  }

  async function changeBanner() {
    if (avatarBusy) return;
    const selected = await open({
      title: 'Profil bannerı seç',
      multiple: false,
      filters: [{ name: 'Görseller', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
    });
    if (!selected || typeof selected !== 'string') return;
    cropSrc = await readLocalImageAsDataUrl(selected);
  }

  async function handleBannerCropSave(croppedDataUrl: string) {
    cropSrc = null;
    avatarBusy = true;
    try {
      const hash = await identityApi.setBanner(croppedDataUrl);
      cacheBanner(hash, croppedDataUrl);
      if (identity?.id) addRecentMedia(identity.id, 'banner', hash);
      authStore.updateIdentity({ bannerHash: hash });
      toastStore.success('Profil bannerı güncellendi.');
    } catch {
      toastStore.error('Banner yüklenemedi.');
    } finally {
      avatarBusy = false;
    }
  }

  async function removeBanner() {
    if (!identity?.bannerHash) return;
    const ok = await uiStore.confirm('Profil bannerını kaldırmak istiyor musun?', {
      title: 'Bannerı Kaldır',
      confirmLabel: 'Kaldır',
      danger: true,
    });
    if (!ok) return;
    try {
      // Explicit clear flag: a missing bannerHash means "keep", never "remove".
      await identityApi.updateProfile({ displayName: identity.displayName, clearBanner: true });
      removeBannerCache(identity.bannerHash);
      authStore.updateIdentity({ bannerHash: null });
      toastStore.success('Profil bannerı kaldırıldı.');
    } catch {
      toastStore.error('Banner kaldırılamadı.');
    }
  }

  function handleSubmit(event: SubmitEvent) {
    event.preventDefault();
    saveDisplayName();
  }

  async function copyText(text: string, label: string) {
    const success = await copyToClipboard(text);
    if (success) {
      toastStore.success(`${label} kopyalandı.`);
    } else {
      toastStore.error(`${label} kopyalanamadı.`);
    }
  }

  async function signOut() {
    const ok = await uiStore.confirm(
      'Bu cihazda oturumu kapatmak istediğine emin misin? Mesajların cihazında şifreli kalır.',
      { title: 'Oturumu Kapat', confirmLabel: 'Kapat', danger: true }
    );
    if (!ok) return;
    signingOut = true;
    try {
      await authStore.signOut();
      toastStore.success('Oturum kapatıldı.');
    } catch {
      signingOut = false;
      toastStore.error('Oturum kapatılamadı.');
    }
  }
</script>

<section aria-labelledby="hesap-title">
  <h2 class="veil-settings-title" id="hesap-title">Hesap</h2>

  <div class="account-columns">
    <div class="account-edit-col">
  <div
    class="veil-profile-hero"
    class:has-gradient={!!activeProfileGradient}
    class:tone-light={activeProfileGradient?.tone === 'light'}
    style={activeProfileGradient ? `background: ${activeProfileGradient.gradient};` : undefined}
  >
    <div class="veil-profile-hero-banner">
      <BannerImage hash={identity?.bannerHash} alt="" class="veil-profile-hero-banner-img" animate={true} />
      <button
        type="button"
        class="veil-banner-hit"
        aria-label="Bannerı değiştir"
        disabled={avatarBusy}
        onclick={() => { if (!avatarBusy) mediaPickerMode = 'banner'; }}
      ></button>
      <div class="veil-banner-hover-overlay" aria-hidden="true">
        <span class="veil-banner-hover-icon"><Icon name="edit" size={16} /></span>
      </div>
      <div class="veil-banner-actions-overlay">
        <button
          class="btn btn-secondary btn-sm veil-banner-action-btn"
          type="button"
          onclick={() => (mediaPickerMode = 'banner')}
          disabled={avatarBusy}
        >
          <Icon name="edit" size={13} />
          <span>Değiştir</span>
        </button>
        {#if identity?.bannerHash}
          <button class="btn btn-ghost btn-sm veil-banner-action-btn" type="button" onclick={removeBanner} disabled={avatarBusy}>
            Kaldır
          </button>
        {/if}
      </div>
    </div>

    <div class="veil-profile-hero-body">
      <div class="veil-profile-hero-top">
        <div class="veil-avatar-edit" title="Profil fotoğrafını değiştir">
          <Avatar name={identity?.displayName ?? '…'} size="xl" hash={identity?.avatarHash} animate={true} />
          <button
            class="veil-avatar-edit-btn"
            type="button"
            aria-label="Profil fotoğrafını değiştir"
            onclick={() => (mediaPickerMode = 'avatar')}
            disabled={avatarBusy}
          >
            {#if avatarBusy}
              <div class="veil-spinner veil-spinner-sm"></div>
            {:else}
              <Icon name="camera" size={16} />
            {/if}
          </button>
        </div>

        <div class="veil-avatar-actions">
          <button class="btn btn-secondary btn-sm" type="button" onclick={() => (mediaPickerMode = 'avatar')} disabled={avatarBusy}>
            <Icon name="camera" size={13} />
            Değiştir
          </button>
          {#if identity?.avatarHash}
            <button class="btn btn-ghost btn-sm" type="button" onclick={removeAvatar} disabled={avatarBusy}>
              Kaldır
            </button>
          {/if}
        </div>
      </div>

      <div class="veil-profile-info">
        <div class="veil-profile-name">{identity?.displayName ?? '—'}</div>
        <div class="veil-profile-username">@{identity?.username ?? '…'}</div>
      </div>
    </div>
  </div>

  <div class="veil-settings-group" id="account-info">
    <div class="veil-settings-group-label">Profil</div>
    <div class="veil-settings-row veil-settings-row-stack">
      <div class="veil-gradient-head">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Profil Arka Planı (Gradyan)</div>
          <p class="veil-settings-row-desc">Profil kartın için 27 hazır açık veya koyu gradyan temadan birini seç.</p>
        </div>
        <span class="veil-gradient-active-name">
          {activeProfileGradient?.name ?? 'Varsayılan (Standart Koyu)'}
        </span>
      </div>
      <div class="veil-gradient-grid" role="radiogroup" aria-label="Profil arka plan gradyanı">
        <button
          type="button"
          class="veil-gradient-swatch is-default"
          class:selected={selectedGradientId === 'none'}
          disabled={!identity || savingGradient}
          title="Varsayılan (Standart Koyu)"
          aria-label="Varsayılan (Standart Koyu)"
          aria-pressed={selectedGradientId === 'none'}
          onclick={() => void handleSelectGradient(null, 'Varsayılan')}
        >
          {#if selectedGradientId === 'none'}
            <Icon name="check" size={14} />
          {/if}
        </button>
        {#each PROFILE_GRADIENTS as preset (preset.id)}
          {@const isSelected = selectedGradientId === preset.id}
          <button
            type="button"
            class="veil-gradient-swatch"
            class:selected={isSelected}
            class:tone-light={preset.tone === 'light'}
            disabled={!identity || savingGradient}
            style="background: {preset.gradient};"
            title={preset.name}
            aria-label={preset.name}
            aria-pressed={isSelected}
            onclick={() => void handleSelectGradient(preset.id, preset.name)}
          >
            {#if isSelected}
              <Icon name="check" size={14} />
            {/if}
          </button>
        {/each}
      </div>
    </div>
    <div class="veil-settings-row veil-settings-row-stack">
      <div class="veil-settings-row-info">
        <label class="veil-settings-row-label" for="display-name-input">Görünen Ad</label>
        <p class="veil-settings-row-desc">Başkalarının senin için gördüğü ad.</p>
      </div>
      <form class="veil-displayname-form" onsubmit={handleSubmit}>
        <input
          id="display-name-input"
          class="veil-input"
          class:error={!!nameError}
          type="text"
          bind:value={nameDraft}
          placeholder="Görünen ad"
          maxlength={32}
          autocomplete="off"
          required
          disabled={!identity}
        />
        <button
          class="btn btn-primary"
          type="submit"
          disabled={!identity || savingName || nameUnchanged}
        >
          {savingName ? 'Kaydediliyor…' : 'Kaydet'}
        </button>
      </form>
      {#if nameError}<p class="veil-form-error" role="alert">{nameError}</p>{/if}
    </div>
    <div class="veil-settings-row veil-settings-row-stack">
      <div class="veil-settings-row-info">
        <label class="veil-settings-row-label" for="username-input">Benzersiz Kullanıcı Adı (@kullaniciadi)</label>
        <p class="veil-settings-row-desc">Benzersiz kimlik adın (arkadaş ekleme ve etiketlemeler için kullanılır).</p>
      </div>
      <form class="veil-displayname-form" onsubmit={(e) => { e.preventDefault(); saveUsername(); }}>
        <input
          id="username-input"
          class="veil-input"
          class:error={!!usernameError || usernameAvailable === false}
          class:success={usernameAvailable === true && !usernameUnchanged}
          type="text"
          bind:value={usernameDraft}
          placeholder="Kullanıcı adı (ör. aegis)"
          minlength={3}
          maxlength={32}
          autocomplete="off"
          required
          disabled={!identity}
        />
        <button
          class="btn btn-primary"
          type="submit"
          disabled={!identity || savingUsername || usernameUnchanged || usernameAvailable === false || checkingUsername}
        >
          {savingUsername ? 'Kaydediliyor…' : 'Kaydet'}
        </button>
      </form>
      {#if checkingUsername}
        <p class="veil-form-hint veil-checking"><span class="veil-spinner veil-spinner-xs"></span> Kullanıcı adı kontrol ediliyor…</p>
      {:else if usernameAvailable === true && !usernameUnchanged}
        <p class="veil-form-hint veil-available">✓ Bu kullanıcı adı kullanılabilir</p>
      {:else if usernameAvailable === false && !usernameUnchanged}
        <p class="veil-form-error" role="alert">✕ Bu kullanıcı adı başka birisi tarafından kullanılıyor</p>
      {/if}
      {#if usernameError}<p class="veil-form-error" role="alert">{usernameError}</p>{/if}
    </div>
    {#if identity?.username}
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Profil Bağlantısı</div>
          <div class="veil-settings-row-desc">Arkadaşlarınla paylaşarak seni kolayca eklemelerini sağla.</div>
        </div>
        <button
          class="btn btn-secondary btn-sm"
          type="button"
          onclick={() => copyText(`https://ttmadethat.shop/u/${identity.username}`, 'Profil bağlantısı')}
        >
          <Icon name="copy" size={14} />
          ttmadethat.shop/u/{identity.username}
        </button>
      </div>
    {/if}
    <div class="veil-settings-row veil-settings-row-stack">
      <div class="veil-settings-row-info">
        <label class="veil-settings-row-label" for="bio-input">Hakkımda</label>
        <p class="veil-settings-row-desc">Profilinde görünecek kısa bir tanıtım (en fazla 200 karakter).</p>
      </div>
      <textarea
        id="bio-input"
        class="veil-input veil-bio-input"
        bind:value={bioDraft}
        rows={3}
        maxlength={200}
        placeholder="Örn: Gizlilik meraklısı, kahve bağımlısı ☕"
        disabled={!identity}
      ></textarea>
      <div class="veil-bio-actions">
        <span class="veil-bio-count" class:over={bioTooLong}>{bioDraft.length}/200</span>
        <button
          class="btn btn-primary btn-sm"
          type="button"
          onclick={saveBio}
          disabled={!identity || savingBio || bioUnchanged || bioTooLong}
        >
          {savingBio ? 'Kaydediliyor…' : 'Kaydet'}
        </button>
      </div>
    </div>
  </div>
    </div>

    <aside class="account-preview-col">
      <div class="account-preview-label">Önizleme</div>
      <div
        class="account-preview-card"
        data-profile-tone={activeProfileGradient ? (activeProfileGradient.tone === 'light' ? 'light' : 'dark') : undefined}
        class:tone-light={activeProfileGradient?.tone === 'light'}
        style={activeProfileGradient ? `background: ${activeProfileGradient.gradient};` : undefined}
      >
        <div class="account-preview-banner">
          <BannerImage hash={identity?.bannerHash} alt="" animate={true} />
        </div>
        <div class="account-preview-body">
          <div class="account-preview-avatar">
            <Avatar name={nameDraft || identity?.displayName || '…'} size="lg" hash={identity?.avatarHash} animate={true} />
          </div>
          <div class="account-preview-name">{nameDraft || identity?.displayName || 'Görünen Ad'}</div>
          <div class="account-preview-username">@{identity?.username ?? 'kullanıcı'}</div>
          {#if bioDraft}<p class="account-preview-bio">{bioDraft}</p>{/if}
          <ProfileActivityShowcase summary={activitySummary} />
        </div>
      </div>
    </aside>
  </div>

  <details class="veil-accordion" id="account-device" style="margin-bottom: var(--space-5);">
    <summary class="veil-accordion-summary">
      <span>Cihaz &amp; Kimlik Bilgileri</span>
      <span class="veil-accordion-chevron" aria-hidden="true">
        <Icon name="chevron-down" size={16} />
      </span>
    </summary>
    <div class="veil-accordion-body">
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Cihaz adı</div>
          <div class="veil-settings-row-desc veil-mono">{deviceName}</div>
        </div>
      </div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Platform</div>
          <div class="veil-settings-row-desc veil-mono">{deviceOs || '—'}</div>
        </div>
      </div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Cihaz Kimliği</div>
          <div
            class="veil-settings-row-desc veil-mono"
            data-streamer-mask="id"
            data-auto-protect="secret"
            data-revealed={devIdRevealed}
          >
            {devIdDisplay}
          </div>
        </div>
        {#if identity?.deviceId}
          <div style="display:flex;gap:4px;">
            <button
              class="btn-icon"
              type="button"
              title={devIdRevealed ? 'Gizle' : '5 saniyeliğine göster'}
              onclick={() => privacyShield.toggleSecret('device-id', 5)}
            >
              <Icon name={devIdRevealed ? 'eye-off' : 'eye'} size={14} />
            </button>
            <button
              class="btn-icon"
              type="button"
              title="Cihaz kimliğini kopyala"
              aria-label="Cihaz kimliğini kopyala"
              onclick={() => copyText(identity.deviceId, 'Cihaz kimliği')}
            >
              <Icon name="copy" size={14} />
            </button>
          </div>
        {/if}
      </div>

      <div class="veil-settings-row" style="flex-direction:column;align-items:stretch;">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Kimlik parmak izi</div>
          <div class="veil-settings-row-desc">
            Görüşmelerde kimliğini karşı tarafla eşleştirmek için kullanabilirsin.
          </div>
        </div>
        {#if fingerprint}
          <pre
            class="veil-fingerprint"
            aria-label="Kimlik parmak izi"
            data-streamer-mask="id"
            data-auto-protect="secret"
            data-revealed={fpRevealed}
          >{fpRevealed ? formatFingerprint(fingerprint) : ($streamerMode.enabled || $isShieldActive ? '•••• •••• •••• •••• •••• •••• •••• ••••' : formatFingerprint(fingerprint))}</pre>
          <div style="display:flex;gap:8px;margin-top:4px;">
            <button
              class="btn btn-secondary btn-sm"
              type="button"
              onclick={() => privacyShield.toggleSecret('fingerprint', 5)}
            >
              <Icon name={fpRevealed ? 'eye-off' : 'eye'} size={14} />
              {fpRevealed ? 'Gizle' : '5 sn Göster'}
            </button>
            <button
              class="btn btn-secondary btn-sm"
              type="button"
              onclick={() => copyText(fingerprint, 'Parmak izi')}
            >
              <Icon name="copy" size={14} />
              Kopyala
            </button>
          </div>
        {:else if fingerprintError}
          <p class="veil-form-error">{fingerprintError}</p>
        {/if}
      </div>
    </div>
  </details>

  <div class="veil-settings-group" id="account-status">
    <div class="veil-settings-group-label">Oturum</div>
    <button
      class="btn btn-danger"
      onclick={signOut}
      disabled={signingOut}
    >
      {signingOut ? 'Kapatılıyor…' : 'Oturumu Kapat'}
      {#if !signingOut}<Icon name="logout" size={16} />{/if}
    </button>
    <p class="veil-settings-row-desc veil-settings-footnote">
      Oturum kapatmak hesabını silmez; verilerin cihazında güvende kalır.
    </p>
  </div>

  <MediaPickerModal
    open={mediaPickerMode !== null}
    mode={mediaPickerMode ?? 'avatar'}
    userId={identity?.id ?? ''}
    displayName={identity?.displayName ?? identity?.username ?? ''}
    currentHash={mediaPickerMode === 'banner' ? (identity?.bannerHash ?? null) : (identity?.avatarHash ?? null)}
    onUpload={(target) => {
      if (target === 'banner') void changeBanner();
      else void changeAvatar();
    }}
    onPickGif={(target) => {
      gifPickerOpen = target;
    }}
    onSelectRecent={(target, hash) => {
      void applyRecentMedia(target, hash);
    }}
    onClose={() => (mediaPickerMode = null)}
  />

  {#if gifPickerOpen}
    <div class="veil-gif-picker-anchor">
      <GifPicker
        quality={gifPickerOpen}
        onSelect={handleGifSelect}
        onClose={() => (gifPickerOpen = null)}
      />
    </div>
  {/if}

  {#if avatarCropSrc}
    <ImageCropModal
      src={avatarCropSrc}
      shape="circle"
      aspectRatio={1}
      title="Profil Fotoğrafını Ayarla"
      onSave={handleAvatarCropSave}
      onClose={() => { avatarCropSrc = null; }}
    />
  {/if}

  {#if cropSrc}
    <BannerCropModal
      src={cropSrc}
      aspectRatio={3}
      title="Profil Bannerını Ayarla"
      hasAvatarPreview={true}
      avatarName={identity?.displayName ?? identity?.username}
      avatarHash={identity?.avatarHash}
      onSave={handleBannerCropSave}
      onClose={() => { cropSrc = null; }}
    />
  {/if}
</section>

<style>
  .veil-mono { font-family: var(--font-mono); font-size: var(--text-xs); word-break: break-all; }
  .veil-fingerprint {
    margin: var(--space-2) 0;
    padding: var(--space-3);
    background: var(--veil-bg-void);
    border: 1px solid var(--veil-border);
    border-radius: var(--radius-lg);
    font-family: var(--font-mono);
    font-size: var(--text-sm);
    letter-spacing: 0.08em;
    line-height: var(--leading-relaxed);
    user-select: text;
    white-space: pre-wrap;
    word-break: break-all;
  }
  .veil-settings-footnote { margin-top: var(--space-2); }

  .veil-profile-hero {
    position: relative;
    border-radius: var(--radius-2xl);
    overflow: hidden;
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    margin-bottom: var(--space-8);
    box-shadow: var(--shadow-md);
  }
  .veil-profile-hero-banner {
    width: 100%;
    height: 160px;
    aspect-ratio: 3 / 1;
    max-height: 160px;
    position: relative;
    background:
      radial-gradient(120% 160% at 15% 0%, var(--veil-brand-subtle), transparent 55%),
      linear-gradient(160deg, var(--veil-bg-surface), var(--veil-bg-void));
    overflow: hidden;
    display: block;
    cursor: pointer;
  }
  .veil-banner-hit {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border: none;
    padding: 0;
    background: transparent;
    cursor: pointer;
    z-index: var(--z-base);
  }
  .veil-banner-hover-overlay {
    position: absolute;
    inset: 0;
    background: rgba(9, 11, 14, 0.45);
    display: flex;
    align-items: center;
    justify-content: center;
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--t-base);
    z-index: var(--z-base);
  }
  .veil-profile-hero-banner:hover .veil-banner-hover-overlay {
    opacity: 1;
  }
  .veil-banner-hover-icon {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: rgba(17, 20, 26, 0.85);
    border: 1px solid rgba(255, 255, 255, 0.16);
    color: #ffffff;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  :global(.veil-profile-hero-banner-img) {
    width: 100%;
    height: 100%;
    min-height: 160px;
    object-fit: cover;
    object-position: center;
    display: block;
  }
  :global(.veil-profile-hero-banner-img .veil-banner-wrapper) {
    height: 100%;
    min-height: 160px;
  }
  :global(.veil-profile-hero-banner-img img) {
    object-fit: cover;
    object-position: center;
  }
  .veil-banner-actions-overlay {
    position: absolute;
    top: var(--space-3);
    right: var(--space-3);
    display: flex;
    gap: var(--space-2);
    z-index: calc(var(--z-base) + 2);
  }
  .veil-banner-action-btn {
    background: rgba(15, 17, 23, 0.88);
    backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.22);
    color: #fff;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
    font-weight: 500;
  }
  .veil-banner-action-btn:hover {
    background: rgba(15, 17, 23, 0.98);
    border-color: rgba(255, 255, 255, 0.4);
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.45);
  }
  .veil-gif-picker-anchor {
    position: fixed;
    right: var(--space-6);
    bottom: var(--space-6);
    width: 0;
    height: 0;
    z-index: var(--z-modal);
  }
  .veil-profile-hero-body {
    padding: 0 var(--space-6) var(--space-5);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .veil-profile-hero-top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    margin-top: 0;
    padding-top: 0;
    position: relative;
    z-index: var(--z-base);
    gap: var(--space-3);
  }
  .veil-profile-hero-top :global(.veil-avatar) {
    border: 4px solid var(--veil-bg-elevated);
    border-radius: var(--radius-full);
    box-shadow: var(--shadow-lg);
  }
  .veil-avatar-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin-top: 12px;
    margin-bottom: var(--space-1);
    align-self: flex-start;
    position: relative;
    z-index: var(--z-base);
    min-width: 0;
  }
  .veil-profile-info { min-width: 0; }
  .veil-profile-name {
    font-size: var(--text-xl);
    font-weight: 700;
    letter-spacing: var(--tracking-tight);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-profile-username {
    font-family: var(--font-mono);
    font-size: var(--text-sm);
    color: var(--veil-text-muted);
    margin-top: 2px;
  }

  .veil-settings-row-stack { flex-direction: column; align-items: stretch; gap: var(--space-3); }
  .veil-displayname-form { display: flex; gap: var(--space-3); }
  .veil-displayname-form .veil-input { flex: 1; min-width: 0; }
  .veil-input.success { border-color: var(--veil-success); }
  .veil-form-hint.veil-available { color: var(--veil-success); font-size: var(--text-xs); font-weight: 600; margin-top: 2px; }
  .veil-form-hint.veil-checking { color: var(--veil-text-muted); font-size: var(--text-xs); margin-top: 2px; display: inline-flex; align-items: center; gap: 6px; }
  .veil-spinner-xs { width: 12px; height: 12px; border-width: 1.5px; }

  .veil-avatar-edit {
    position: relative;
    z-index: var(--z-sidebar);
    flex-shrink: 0;
    margin-top: -44px;
  }
  .veil-avatar-edit-btn {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: var(--radius-full);
    background: hsl(220 20% 4% / 0.55);
    color: #fff;
    opacity: 0;
    cursor: pointer;
    transition: opacity var(--t-base);
  }
  .veil-avatar-edit:hover .veil-avatar-edit-btn { opacity: 1; }
  .veil-avatar-edit-btn:disabled { cursor: wait; }

  .veil-bio-input { resize: vertical; min-height: 72px; }
  .veil-bio-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
  }
  .veil-bio-count { font-size: var(--text-xs); color: var(--veil-text-muted); font-variant-numeric: tabular-nums; }
  .veil-bio-count.over { color: var(--veil-danger); }

  .veil-profile-hero.has-gradient:not(.tone-light) .veil-profile-hero-top :global(.veil-avatar) {
    border-color: rgba(15, 23, 42, 0.72);
  }
  .veil-profile-hero.tone-light {
    border-color: rgba(17, 24, 39, 0.14);
  }
  .veil-profile-hero.tone-light .veil-profile-hero-top :global(.veil-avatar) {
    border-color: rgba(255, 255, 255, 0.85);
  }
  .veil-profile-hero.tone-light .veil-profile-name {
    color: #111827;
  }
  .veil-profile-hero.tone-light .veil-profile-username {
    color: #374151;
  }
  .veil-profile-hero.tone-light .veil-avatar-actions :global(.btn-secondary),
  .veil-profile-hero.tone-light .veil-avatar-actions :global(.btn-ghost) {
    background: rgba(17, 24, 39, 0.08);
    border-color: rgba(17, 24, 39, 0.16);
    color: #111827;
  }
  .veil-profile-hero.tone-light .veil-avatar-actions :global(.btn-secondary:hover),
  .veil-profile-hero.tone-light .veil-avatar-actions :global(.btn-ghost:hover) {
    background: rgba(17, 24, 39, 0.15);
  }

  .veil-gradient-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    flex-wrap: wrap;
  }
  .veil-gradient-active-name {
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--veil-text-secondary);
    padding: 4px 10px;
    border-radius: var(--radius-full);
    background: var(--veil-bg-surface);
    border: 1px solid var(--veil-border-subtle);
  }
  .veil-gradient-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(38px, 1fr));
    gap: 8px;
  }
  .veil-gradient-swatch {
    width: 100%;
    height: 36px;
    border-radius: var(--radius-lg);
    border: 2px solid rgba(255, 255, 255, 0.14);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #ffffff;
    transition: transform var(--t-fast), border-color var(--t-fast), box-shadow var(--t-fast);
    padding: 0;
  }
  .veil-gradient-swatch.is-default {
    background: linear-gradient(160deg, #1e2028, #111317);
  }
  .veil-gradient-swatch.tone-light {
    color: #111827;
    border-color: rgba(17, 24, 39, 0.18);
  }
  .veil-gradient-swatch:hover {
    transform: translateY(-1px);
    border-color: var(--veil-border-focus);
  }
  .veil-gradient-swatch.selected {
    border-color: var(--veil-brand);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--veil-brand) 45%, transparent);
    transform: scale(1.03);
  }

  .account-columns {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 340px;
    gap: 18px;
    align-items: start;
  }
  .account-edit-col { min-width: 0; }
  .account-preview-col {
    position: sticky;
    top: 16px;
    width: 100%;
    max-width: 340px;
    justify-self: end;
  }
  .account-preview-label {
    margin: 0 0 6px 2px;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: .08em;
    text-transform: uppercase;
    color: var(--veil-text-muted);
  }
  .account-preview-card {
    width: 100%;
    border: 1px solid var(--veil-border-subtle);
    border-radius: 14px;
    background: var(--veil-bg-surface);
    overflow: hidden;
    color: var(--veil-text-primary);
    box-shadow: 0 12px 34px color-mix(in srgb, var(--veil-bg-base) 55%, transparent);
  }
  .account-preview-banner {
    height: 120px;
    background: var(--veil-bg-overlay);
    overflow: hidden;
  }
  .account-preview-banner :global(img) {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .account-preview-body { padding: 0 14px 14px; }
  .account-preview-avatar {
    width: 84px;
    height: 84px;
    margin-top: -42px;
    border-radius: 999px;
    border: 4px solid var(--veil-bg-surface);
    background: var(--veil-bg-surface);
    overflow: hidden;
    position: relative;
    z-index: 1;
  }
  .account-preview-avatar :global(.avatar),
  .account-preview-avatar :global(> *) { width: 100%; height: 100%; }
  .account-preview-name {
    margin-top: 7px;
    font-size: 17px;
    font-weight: 700;
    line-height: 1.25;
    color: var(--veil-text-primary);
    overflow-wrap: anywhere;
  }
  .account-preview-username { margin-top: 1px; font-size: 11px; color: var(--veil-text-muted); }
  .account-preview-bio {
    margin: 8px 0 0;
    font-size: 11.5px;
    line-height: 1.45;
    color: var(--veil-text-secondary);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .account-preview-card.tone-light { color: var(--veil-text-primary); }
  @media (max-width: 900px) {
    .account-columns { grid-template-columns: minmax(0, 1fr); }
    .account-preview-col {
      position: static;
      max-width: 340px;
      width: 100%;
      margin: 0 auto;
      justify-self: center;
    }
  }

  .account-preview-card[data-profile-tone='dark'] {
    --pf-text: rgba(255,255,255,.96); --pf-text-secondary: rgba(255,255,255,.82);
    --pf-label: rgba(255,255,255,.78); --pf-surface: rgba(0,0,0,.28);
    --pf-border: rgba(255,255,255,.10);
  }
  .account-preview-card[data-profile-tone='light'] {
    --pf-text: rgba(15,23,42,.95); --pf-text-secondary: rgba(15,23,42,.78);
    --pf-label: rgba(15,23,42,.72); --pf-surface: rgba(255,255,255,.48);
    --pf-border: rgba(15,23,42,.10);
  }
  .account-preview-card[data-profile-tone] .account-preview-name { color: var(--pf-text); }
  .account-preview-card[data-profile-tone] .account-preview-username,
  .account-preview-card[data-profile-tone] .account-preview-bio { color: var(--pf-text-secondary); }
  .account-preview-card[data-profile-tone] :global(.activity-showcase) {
    margin-top: 10px; padding: 10px; border-radius: 10px;
    background: var(--pf-surface); border: 1px solid var(--pf-border);
    backdrop-filter: blur(8px);
  }
  .account-preview-card[data-profile-tone] :global(.activity-heading) { color: var(--pf-label); font-weight: 700; }
  .account-preview-card[data-profile-tone] :global(.game-name),
  .account-preview-card[data-profile-tone] :global(.track-title) { color: var(--pf-text); }
  .account-preview-card[data-profile-tone] :global(.game-time),
  .account-preview-card[data-profile-tone] :global(.track-artist) { color: var(--pf-text-secondary); }
</style>
