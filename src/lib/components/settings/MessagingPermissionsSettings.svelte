<script lang="ts">
  import { onMount } from 'svelte';
  import Toggle from '../ui/Toggle.svelte';
  import VeilSelect from '../ui/VeilSelect.svelte';
  import Icon from '../ui/Icon.svelte';
  import { authStore } from '$lib/stores/auth';
  import { spaceStore } from '$lib/stores/spaces';
  import { friendsStore } from '$lib/stores/friends';
  import { toastStore } from '$lib/stores/notifications';
  import {
    settingsPrefs,
    type ContentFilterLevel,
    type InGameDmFilter,
    type SpamFilterMode,
  } from '$lib/stores/settingsPrefs';

  const CONTENT_FILTER_OPTIONS: Array<{ value: ContentFilterLevel; label: string }> = [
    { value: 'show', label: 'Göster' },
    { value: 'blur', label: 'Bulanıklaştır' },
    { value: 'block', label: 'Engelle' },
  ];

  const SPAM_OPTIONS: Array<{ value: SpamFilterMode; title: string; desc: string }> = [
    {
      value: 'all',
      title: 'Tüm spam içeriklerini filtrele',
      desc: 'Kimden geldiğine bakılmaksızın şüpheli ve istenmeyen mesajları otomatik gizler.',
    },
    {
      value: 'non_friends',
      title: 'Arkadaş olmayan kişilerden gelen mesajları filtrele (Önerilen)',
      desc: 'Arkadaş listende yer almayan kullanıcılardan gelen istenmeyen mesajları filtreler.',
    },
    {
      value: 'none',
      title: 'Spam içeriklerini filtreleme',
      desc: 'Hiçbir spam filtresi uygulanmaz; tüm gelen mesajlar doğrudan gösterilir.',
    },
  ];

  const GAME_DM_OPTIONS: Array<{ value: InGameDmFilter; title: string; desc: string }> = [
    {
      value: 'all',
      title: "Tüm DM'leri göster",
      desc: 'Oyun içi katman açıkken tüm direkt mesajları normal şekilde göster.',
    },
    {
      value: 'same_game',
      title: "Sadece oyunu oynayan insanlardan gelen DM'leri göster",
      desc: 'Oyun oturumu sırasında yalnızca aynı oyunu oynayan arkadaşların mesajlarını ilet.',
    },
    {
      value: 'none',
      title: 'Hiçbir DM gösterme',
      desc: 'Oyun sırasında tüm direkt mesaj bildirimlerini ve içeriklerini gizle.',
    },
  ];

  const spaceOptions = $derived([
    { value: 'all', label: 'Tüm Sunucular' },
    ...$spaceStore.spaces.map((s) => ({ value: s.id, label: s.name })),
  ]);

  const blockedUsers = $derived(
    $friendsStore.friends.filter((f) => f.status === 'blocked')
  );

  const ignoredUsers = $derived($settingsPrefs.ignoredUsers);

  const dmPrivacyValue = $derived($authStore.dmPrivacy || 'everyone');
  const dmEnabled = $derived(dmPrivacyValue !== 'nobody');

  let unblockingId = $state<string | null>(null);

  onMount(() => {
    void friendsStore.load().catch(() => {});
  });

  function toggleServerDms(enabled: boolean) {
    authStore.setDmPrivacy(enabled ? 'everyone' : 'nobody');
    toastStore.success(
      enabled
        ? 'Sunucu üyelerinden direkt mesajlar açıldı.'
        : 'Yeni direkt mesajlar engellendi.'
    );
  }

  async function unblockUser(userId: string, name: string) {
    if (unblockingId) return;
    unblockingId = userId;
    try {
      await friendsStore.unblock(userId);
      toastStore.success(`${name} engeli kaldırıldı.`);
    } catch {
      toastStore.error('Engel kaldırılamadı.');
    } finally {
      unblockingId = null;
    }
  }
</script>

<section aria-labelledby="mesajlasma-izinleri-title">
  <h2 class="veil-settings-title" id="mesajlasma-izinleri-title">Mesajlaşma İzinleri</h2>

  <!-- ── İÇERİK FİLTRELERİ ───────────────────────────────────────────── -->
  <div class="veil-settings-group" id="mp-content">
    <div class="veil-settings-group-label">İçerik Filtreleri</div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Arkadaşlardan gelen direkt mesajlar</div>
        <div class="veil-settings-row-desc">
          Arkadaş listendeki kişilerden gelen medya ve hassas içeriklerin nasıl gösterileceğini seç.
        </div>
      </div>
      <VeilSelect
        options={CONTENT_FILTER_OPTIONS}
        value={$settingsPrefs.dmFilterFriends}
        label="Arkadaşlardan gelen direkt mesajlar"
        onChange={(v) => settingsPrefs.update({ dmFilterFriends: v as ContentFilterLevel })}
      />
    </div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Başkalarından gelen direkt mesajlar</div>
        <div class="veil-settings-row-desc">
          Arkadaşın olmayan kullanıcılardan gelen mesaj ve medya içerikleri için filtre seviyesi.
        </div>
      </div>
      <VeilSelect
        options={CONTENT_FILTER_OPTIONS}
        value={$settingsPrefs.dmFilterOthers}
        label="Başkalarından gelen direkt mesajlar"
        onChange={(v) => settingsPrefs.update({ dmFilterOthers: v as ContentFilterLevel })}
      />
    </div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Sunucu kanallarındaki mesajlar</div>
        <div class="veil-settings-row-desc">
          Topluluk sohbet kanallarında paylaşılan hassas medya ve ekler için görünürlük tercihi.
        </div>
      </div>
      <VeilSelect
        options={CONTENT_FILTER_OPTIONS}
        value={$settingsPrefs.serverChannelFilter}
        label="Sunucu kanallarındaki mesajlar"
        onChange={(v) => settingsPrefs.update({ serverChannelFilter: v as ContentFilterLevel })}
      />
    </div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Yaş sınırlı DM uygulama komutlarına izin ver</div>
        <div class="veil-settings-row-desc">
          Direkt mesajlarda yaş kısıtlaması olan bot ve uygulama komutlarının çalışmasına izin ver.
        </div>
      </div>
      <Toggle
        checked={$settingsPrefs.ageRestrictedDmCommands}
        onChange={(v) => settingsPrefs.update({ ageRestrictedDmCommands: v })}
        label="Yaş sınırlı DM uygulama komutlarına izin ver"
      />
    </div>
  </div>

  <!-- ── SPAM FİLTRELERİ ─────────────────────────────────────────────── -->
  <div class="veil-settings-group" id="mp-spam">
    <div class="veil-settings-group-label">Spam Filtreleri</div>
    <div class="veil-radio-stack" role="radiogroup" aria-label="Spam filtre seçenekleri">
      {#each SPAM_OPTIONS as opt (opt.value)}
        {@const active = $settingsPrefs.spamFilterMode === opt.value}
        <button
          type="button"
          class="veil-radio-card"
          class:active={active}
          role="radio"
          aria-checked={active}
          onclick={() => settingsPrefs.update({ spamFilterMode: opt.value })}
        >
          <span class="veil-radio-circle" class:active={active} aria-hidden="true">
            {#if active}<span class="veil-radio-dot"></span>{/if}
          </span>
          <div class="veil-radio-body">
            <div class="veil-settings-row-label">{opt.title}</div>
            <div class="veil-settings-row-desc">{opt.desc}</div>
          </div>
        </button>
      {/each}
    </div>
  </div>

  <!-- ── DİREKT MESAJ İZİNLERİ ───────────────────────────────────────── -->
  <div class="veil-settings-group" id="mp-dm">
    <div class="veil-settings-group-label">Direkt Mesajlar</div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Sunucu kapsamı</div>
        <div class="veil-settings-row-desc">
          Direkt mesaj izinlerini tüm sunucular veya belirli bir sunucu bazında görüntüle.
        </div>
      </div>
      <VeilSelect
        options={spaceOptions}
        value={$settingsPrefs.dmScopeSpaceId}
        label="Sunucu kapsamı"
        onChange={(v) => settingsPrefs.update({ dmScopeSpaceId: v })}
      />
    </div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Direkt Mesajlar</div>
        <div class="veil-settings-row-desc">
          Sunucu üyelerinden doğrudan mesaj al ({dmPrivacyValue === 'everyone' ? 'Herkes' : dmPrivacyValue === 'friends' ? 'Yalnızca Arkadaşlar' : dmPrivacyValue === 'same_server' ? 'Aynı Sunucu' : 'Kapalı'}).
        </div>
      </div>
      <Toggle
        checked={dmEnabled}
        onChange={toggleServerDms}
        label="Direkt Mesajlar"
      />
    </div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Mesaj istekleri</div>
        <div class="veil-settings-row-desc">
          Tanımadığın kişilerden gelen mesajları doğrudan sohbet listesi yerine mesaj isteği olarak tut.
        </div>
      </div>
      <Toggle
        checked={$settingsPrefs.allowMessageRequests}
        onChange={(v) => settingsPrefs.update({ allowMessageRequests: v })}
        label="Mesaj istekleri"
      />
    </div>
  </div>

  <!-- ── ARKADAŞLIK İSTEKLERİ ────────────────────────────────────────── -->
  <div class="veil-settings-group" id="mp-friends">
    <div class="veil-settings-group-label">Arkadaşlık İstekleri</div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Herkes</div>
        <div class="veil-settings-row-desc">Kullanıcı adını bilen herkes sana arkadaşlık isteği gönderebilir.</div>
      </div>
      <Toggle
        checked={$settingsPrefs.friendReqEveryone}
        onChange={(v) => settingsPrefs.update({ friendReqEveryone: v })}
        label="Herkes arkadaşlık isteği gönderebilsin"
      />
    </div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Arkadaşların arkadaşları</div>
        <div class="veil-settings-row-desc">En az bir ortak arkadaşın bulunan kişiler istek gönderebilir.</div>
      </div>
      <Toggle
        checked={$settingsPrefs.friendReqMutualFriends}
        onChange={(v) => settingsPrefs.update({ friendReqMutualFriends: v })}
        label="Arkadaşların arkadaşları"
      />
    </div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Sunucu üyeleri</div>
        <div class="veil-settings-row-desc">Aynı sunucuda bulunduğun üyeler sana arkadaşlık isteği gönderebilir.</div>
      </div>
      <Toggle
        checked={$settingsPrefs.friendReqServerMembers}
        onChange={(v) => settingsPrefs.update({ friendReqServerMembers: v })}
        label="Sunucu üyeleri"
      />
    </div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Kişiselleştirilmiş mesajları göster</div>
        <div class="veil-settings-row-desc">Arkadaşlık isteklerine eklenen kısa tanıtım notlarını görüntüle.</div>
      </div>
      <Toggle
        checked={$settingsPrefs.friendReqCustomMessage}
        onChange={(v) => settingsPrefs.update({ friendReqCustomMessage: v })}
        label="Kişiselleştirilmiş mesajları göster"
      />
    </div>
  </div>

  <!-- ── BAĞLI OYUNLAR ───────────────────────────────────────────────── -->
  <div class="veil-settings-group" id="mp-games">
    <div class="veil-settings-group-label">Bağlı Oyunlarda Mesajlaşma</div>

    <div class="veil-settings-row">
      <div class="veil-settings-row-info">
        <div class="veil-settings-row-label">Oyun içi arkadaş DM ve davetlerine izin ver</div>
        <div class="veil-settings-row-desc">Aktif bir oyun algılandığında arkadaşlarından gelen oyun davetleri ve mesajlar iletilsin.</div>
      </div>
      <Toggle
        checked={$settingsPrefs.inGameDmEnabled}
        onChange={(v) => settingsPrefs.update({ inGameDmEnabled: v })}
        label="Oyun içi arkadaş DM ve davetleri"
      />
    </div>

    <div class="veil-radio-stack" role="radiogroup" aria-label="Bağlı oyunlarda DM filtreleri">
      {#each GAME_DM_OPTIONS as opt (opt.value)}
        {@const active = $settingsPrefs.inGameDmFilter === opt.value}
        <button
          type="button"
          class="veil-radio-card"
          class:active={active}
          role="radio"
          aria-checked={active}
          onclick={() => settingsPrefs.update({ inGameDmFilter: opt.value })}
        >
          <span class="veil-radio-circle" class:active={active} aria-hidden="true">
            {#if active}<span class="veil-radio-dot"></span>{/if}
          </span>
          <div class="veil-radio-body">
            <div class="veil-settings-row-label">{opt.title}</div>
            <div class="veil-settings-row-desc">{opt.desc}</div>
          </div>
        </button>
      {/each}
    </div>
  </div>

  <!-- ── YOKSAY VE ENGELLE ───────────────────────────────────────────── -->
  <div class="veil-settings-group" id="mp-blocked">
    <div class="veil-settings-group-label">Yoksay ve Engelle</div>

    {#if blockedUsers.length === 0 && ignoredUsers.length === 0}
      <div class="veil-empty-list-card">
        <Icon name="shield" size={18} />
        <span>Şu anda engellenmiş veya yok sayılmış kullanıcı bulunmuyor.</span>
      </div>
    {:else}
      {#each blockedUsers as user (user.userId)}
        <div class="veil-settings-row">
          <div class="veil-settings-row-info">
            <div class="veil-settings-row-label">{user.displayName || user.username}</div>
            <div class="veil-settings-row-desc">@{user.username} · Engellendi</div>
          </div>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            disabled={unblockingId === user.userId}
            onclick={() => void unblockUser(user.userId, user.displayName || user.username)}
          >
            Engeli Kaldır
          </button>
        </div>
      {/each}

      {#each ignoredUsers as user (user.userId)}
        <div class="veil-settings-row">
          <div class="veil-settings-row-info">
            <div class="veil-settings-row-label">{user.displayName || user.username}</div>
            <div class="veil-settings-row-desc">@{user.username} · Yok sayıldı</div>
          </div>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            onclick={() => {
              settingsPrefs.removeIgnoredUser(user.userId);
              toastStore.info(`${user.displayName || user.username} yok sayma listesinden çıkarıldı.`);
            }}
          >
            Yok Saymayı Kaldır
          </button>
        </div>
      {/each}
    {/if}
  </div>
</section>

<style>
  .veil-radio-stack {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin-top: var(--space-2);
  }
  .veil-radio-card {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    width: 100%;
    padding: 12px var(--space-4);
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-lg);
    text-align: left;
    cursor: pointer;
    transition: border-color var(--t-fast), background var(--t-fast);
  }
  .veil-radio-card:hover {
    border-color: var(--veil-border);
    background: var(--veil-bg-surface);
  }
  .veil-radio-card.active {
    border-color: var(--veil-brand);
    background: color-mix(in srgb, var(--veil-brand) 7%, var(--veil-bg-elevated));
  }
  .veil-radio-circle {
    width: 18px;
    height: 18px;
    margin-top: 2px;
    border-radius: 50%;
    border: 2px solid var(--veil-border-default);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .veil-radio-circle.active {
    border-color: var(--veil-brand);
  }
  .veil-radio-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--veil-brand);
  }
  .veil-radio-body {
    flex: 1;
    min-width: 0;
  }
  .veil-empty-list-card {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-4);
    border-radius: var(--radius-lg);
    border: 1px dashed var(--veil-border-subtle);
    background: var(--veil-bg-elevated);
    color: var(--veil-text-muted);
    font-size: var(--text-sm);
  }
</style>
