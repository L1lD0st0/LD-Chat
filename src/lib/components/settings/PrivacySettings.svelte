<script lang="ts">
  import { onMount } from 'svelte';
  import Toggle from '../ui/Toggle.svelte';
  import VeilSelect from '../ui/VeilSelect.svelte';
  import Icon from '../ui/Icon.svelte';
  import {
    settingsApi,
    type AppSettings,
    type PresenceVisibility,
    type NotificationPreview,
  } from '$lib/api/tauri';
  import { privacyShield, isShieldActive, isScreenShareActive, revealedSecretsStore } from '$lib/stores/privacyShield';
  import { privacySettingsStore } from '$lib/stores/privacySettings';
  import { settingsPrefs, type ProfileDiscoverability } from '$lib/stores/settingsPrefs';
  import { toastStore } from '$lib/stores/notifications';
  import { authStore } from '$lib/stores/auth';

  let settings = $state<AppSettings | null>(null);
  let loading = $state(true);

  /** `AppSettings` in `tauri.ts` gains `showActivity` when the lead wires it. */
  type ActivityAwareSettings = AppSettings & { showActivity?: boolean };

  // Demo simulator secret for user testing
  const DEMO_SECRET = 'ldchat-demo-preview-sample-secret';
  const demoRevealed = $derived.by(() => {
    void $revealedSecretsStore;
    return privacyShield.isSecretRevealed('demo-test-secret');
  });
  const demoSecretDisplay = $derived.by(() => {
    void $revealedSecretsStore;
    return privacyShield.formatSecret(DEMO_SECRET, 'demo-test-secret');
  });

  onMount(async () => {
    try {
      settings = await settingsApi.get();
      privacySettingsStore.sync(settings);
    } catch {
      toastStore.error('Gizlilik ayarları yüklenemedi.');
    } finally {
      loading = false;
    }
  });

  async function save(patch: Partial<AppSettings>) {
    if (!settings) return;
    const previous = settings;
    const next = { ...settings, ...patch };
    settings = next;
    try {
      settings = await settingsApi.update(next);
      privacySettingsStore.sync(settings);
      window.dispatchEvent(new CustomEvent('veilanon:settings-updated'));
      toastStore.success('Ayarlar kaydedildi.');
    } catch {
      settings = previous;
      toastStore.error('Ayarlar kaydedilemedi.');
    }
  }

  function saveActivityVisibility(value: boolean) {
    void save({ showActivity: value } as unknown as Partial<AppSettings>);
    // Aktivite izleyicisi ayarı bu olayla tazeler.
    window.dispatchEvent(new CustomEvent('veilanon:settings-updated'));
  }
</script>

<section aria-labelledby="gizlilik-title">
  <h2 class="veil-settings-title" id="gizlilik-title">Gizlilik & Güvenlik</h2>

  {#if loading}
    <div class="veil-spinner" style="margin:3rem auto;"></div>
  {:else if settings}
    <!-- ── PROFIL GİZLİLİĞİ ─────────────────────────────────────────────── -->
    <div class="veil-settings-group" id="privacy-profile">
      <div class="veil-settings-group-label">Profil Gizliliği</div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Profilimi ve hakkımda kartımı kim görebilir?</div>
          <div class="veil-settings-row-desc">
            Profil kartın, bannerın ve biyografi bilgilerinin kimlere açılacağını belirle.
          </div>
        </div>
        <VeilSelect
          options={[
            { value: 'everyone', label: 'Herkes' },
            { value: 'friends', label: 'Yalnızca Arkadaşlar' },
            { value: 'nobody', label: 'Kimse' },
          ]}
          value={$settingsPrefs.profileDiscoverability}
          label="Profil görünürlüğü"
          onChange={(v) => {
            settingsPrefs.update({ profileDiscoverability: v as ProfileDiscoverability });
            toastStore.success('Profil gizliliği güncellendi.');
          }}
        />
      </div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Sunucularda profil detaylarını göster</div>
          <div class="veil-settings-row-desc">
            Ortak sunuculardaki üyelerin profil kartı üzerinden durum ve rozetlerini görmesine izin ver.
          </div>
        </div>
        <Toggle
          checked={$settingsPrefs.profileActivityShare}
          onChange={(v) => settingsPrefs.update({ profileActivityShare: v })}
          label="Sunucularda profil detaylarını göster"
        />
      </div>
    </div>

    <!-- ── ARAMA UÇTAN UCA ŞİFRELEME ────────────────────────────────────── -->
    <div class="veil-settings-group" id="privacy-call-e2ee">
      <div class="veil-settings-group-label">Arama Uçtan Uca Şifreleme</div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Sesli ve Görüntülü Aramalarda U2EE (SFrame)</div>
          <div class="veil-settings-row-desc">
            Ses, kamera ve ekran paylaşımı akışlarını sunucuya gitmeden istemci tarafında uçtan uca şifreler.
          </div>
        </div>
        <Toggle
          checked={$settingsPrefs.callE2eeEnabled}
          onChange={(v) => settingsPrefs.update({ callE2eeEnabled: v })}
          label="Arama uçtan uca şifreleme"
        />
      </div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Doğrulanmamış katılımcı uyarı rozeti</div>
          <div class="veil-settings-row-desc">
            Şifreleme anahtarı henüz eşleşmemiş veya bot katılımcı bulunduğunda görüşme üst çubuğunda uyarı göster.
          </div>
        </div>
        <Toggle
          checked={$settingsPrefs.callE2eeVerifyPrompt}
          onChange={(v) => settingsPrefs.update({ callE2eeVerifyPrompt: v })}
          label="Doğrulanmamış katılımcı uyarı rozeti"
        />
      </div>
    </div>

    <!-- ── ZERO-LEAK OTOMATİK EKRAN PAYLAŞIMI KALKANI ──────────────────────── -->
    <div class="veil-settings-group privacy-shield-box" id="privacy-shield">
      <div class="veil-settings-group-label shield-header">
        <div class="shield-header-left">
          <Icon name="shield" size={16} />
          <span>Otomatik Ekran Paylaşımı & Canlı Yayın Kalkanı</span>
        </div>
        {#if $isScreenShareActive}
          <span class="screen-share-shield-badge">
            <span class="pulse-dot"></span>
            Canlı Yayın Koruması Devrede
          </span>
        {/if}
      </div>

      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">
            Hassas Bilgileri Otomatik Sansürle (Varsayılan Açık)
          </div>
          <div class="veil-settings-row-desc">
            Ekran paylaşımı veya yayın sırasında e-posta, parola, kurtarma anahtarları, cihaz kimlikleri ve köprü tokenlarını otomatik maskeler.
          </div>
        </div>
        <Toggle
          checked={$privacyShield.autoShieldEnabled}
          onChange={(v) => {
            privacyShield.setMasterToggle(v);
            if (v) {
              toastStore.success('Otomatik ekran paylaşımı koruması etkinleştirildi.');
            } else {
              toastStore.info('Otomatik koruma kapatıldı. Bilgiler standart düz metin olarak gösterilecektir.');
            }
          }}
          label="Otomatik Ekran Paylaşımı Koruması"
        />
      </div>

      {#if $privacyShield.autoShieldEnabled}
        <!-- Alt İnce Ayarlar -->
        <div class="shield-sub-settings">
          <div class="veil-settings-row">
            <div class="veil-settings-row-info">
              <div class="veil-settings-row-label">E-posta ve Cihaz Kimliklerini Koru</div>
              <div class="veil-settings-row-desc">Hesap e-postası ve donanım kimliklerini sansürler.</div>
            </div>
            <Toggle
              checked={$privacyShield.protectEmailsAndIds}
              onChange={(v) => privacyShield.updateConfig('protectEmailsAndIds', v)}
              label="E-postaları koru"
            />
          </div>

          <div class="veil-settings-row">
            <div class="veil-settings-row-info">
              <div class="veil-settings-row-label">Parola ve Kurtarma Anahtarlarını Koru</div>
              <div class="veil-settings-row-desc">Kurtarma kelimelerini ve şifreleme anahtarlarını sansürler.</div>
            </div>
            <Toggle
              checked={$privacyShield.protectPasswordsAndKeys}
              onChange={(v) => privacyShield.updateConfig('protectPasswordsAndKeys', v)}
              label="Parolaları koru"
            />
          </div>

          <div class="veil-settings-row">
            <div class="veil-settings-row-info">
              <div class="veil-settings-row-label">Davet ve Özel Topluluk Bağlantılarını Koru</div>
              <div class="veil-settings-row-desc">Sunucu davet kodları ve özel bağlantıları yayınlarda gizler.</div>
            </div>
            <Toggle
              checked={$privacyShield.protectInvites}
              onChange={(v) => privacyShield.updateConfig('protectInvites', v)}
              label="Davetleri koru"
            />
          </div>

          <div class="veil-settings-row">
            <div class="veil-settings-row-info">
              <div class="veil-settings-row-label">Ekran Paylaşımında Medyaları Bulanıklaştır</div>
              <div class="veil-settings-row-desc">Kanallardaki resim ve video eklerini yayın esnasında fareyle üzerine gelinene kadar bulanık tutar.</div>
            </div>
            <Toggle
              checked={$privacyShield.blurMediaOnShare}
              onChange={(v) => privacyShield.updateConfig('blurMediaOnShare', v)}
              label="Medyaları Bulanıklaştır"
            />
          </div>

          <div class="veil-settings-row">
            <div class="veil-settings-row-info">
              <div class="veil-settings-row-label">Açılan Parolaları Otomatik Yeniden Kilitleme Süresi</div>
              <div class="veil-settings-row-desc">
                Görünür yapılan parolaları unutulmaya karşı otomatik olarak yeniden kilitler.
              </div>
            </div>
            <VeilSelect
              options={[
                { value: '0', label: 'Zamanlayıcı Yok (Manuel)' },
                { value: '3', label: '3 saniye' },
                { value: '5', label: '5 saniye (Önerilen)' },
                { value: '10', label: '10 saniye' },
                { value: '15', label: '15 saniye' },
                { value: '30', label: '30 saniye' },
              ]}
              value={String($privacyShield.autoHideTimeoutSeconds)}
              onChange={(v) => privacyShield.updateConfig('autoHideTimeoutSeconds', Number(v))}
            />
          </div>

          <div class="veil-settings-row">
            <div class="veil-settings-row-info">
              <div class="veil-settings-row-label">Sansür Maskeleme Stili</div>
              <div class="veil-settings-row-desc">Hassas metinlerin sansürlenme biçimini seçin.</div>
            </div>
            <VeilSelect
              options={[
                { value: 'bullets', label: '•••••••• (Noktalar - Önerilen)' },
                { value: 'asterisks', label: '******** (Yıldızlar)' },
                { value: 'hidden', label: '[GİZLENDİ] (Etiket)' },
                { value: 'blur', label: 'Bulanıklaştırma (Blur)' },
              ]}
              value={$privacyShield.maskStyle}
              onChange={(v) => privacyShield.updateConfig('maskStyle', v as any)}
            />
          </div>

          <!-- Canlı Önizleme & Test Kutusu -->
          <div class="shield-preview-card">
            <div class="preview-head">
              <span class="preview-title">Canlı Kalkan Önizlemesi</span>
              <span class="preview-hint">Göz simgesine tıklayarak otomatik kilidi test edin:</span>
            </div>
            <div class="preview-secret-row">
              <div
                class="preview-secret-value veil-mono"
                data-auto-protect="secret"
                data-revealed={demoRevealed}
              >
                {demoSecretDisplay}
              </div>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                onclick={() => privacyShield.toggleSecret('demo-test-secret')}
              >
                <Icon name={demoRevealed ? 'eye-off' : 'eye'} size={14} />
                <span>{demoRevealed ? 'Gizle' : `${$privacyShield.autoHideTimeoutSeconds > 0 ? `${$privacyShield.autoHideTimeoutSeconds}sn ` : ''}Göster`}</span>
              </button>
            </div>
          </div>
        </div>
      {:else}
        <div class="shield-disabled-notice">
          <Icon name="info" size={15} />
          <span>Otomatik kalkan kapalı. Tüm kimlik, parola ve bağlantılar standart açık metin olarak görüntülenir.</span>
        </div>
      {/if}
    </div>

    <!-- ── VARLIK (PRESENCE) ─────────────────────────────────────────────── -->
    <div class="veil-settings-group" id="privacy-presence">
      <div class="veil-settings-group-label">Varlık (Presence)</div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Çevrimiçi durumunu kim görebilir?</div>
          <div class="veil-settings-row-desc">Varlık bilgisi meta veridir — mesaj şifrelemesini etkilemez.</div>
        </div>
        <VeilSelect
          options={[
            { value: 'everyone', label: 'Herkes' },
            { value: 'contacts_only', label: 'Yalnızca arkadaşlar' },
            { value: 'nobody', label: 'Kimse' },
          ]}
          value={settings.presenceVisibility}
          onChange={(v) => save({ presenceVisibility: v as PresenceVisibility })}
        />
      </div>
    </div>

    <!-- ── MESAJLAR & ETKİLEŞİM ───────────────────────────────────────────── -->
    <div class="veil-settings-group" id="privacy-messages">
      <div class="veil-settings-group-label">Mesajlar & Etkileşim</div>
      
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Direkt Mesaj Gizliliği</div>
          <div class="veil-settings-row-desc">Kimler size DM atabilir?</div>
        </div>
        <VeilSelect
          options={[
            { value: 'everyone', label: 'Herkes' },
            { value: 'friends', label: 'Yalnızca Arkadaşlar' },
            { value: 'same_server', label: 'Aynı Sunucudakiler' },
            { value: 'nobody', label: 'Kimse' },
          ]}
          value={$authStore.dmPrivacy || 'everyone'}
          onChange={(v) => authStore.setDmPrivacy(v as any)}
        />
      </div>

      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Okundu bildirimleri</div>
          <div class="veil-settings-row-desc">Karşı taraf mesajını okuduğunda bilgi gönder.</div>
        </div>
        <Toggle checked={settings.showReadReceipts} onChange={(v) => save({ showReadReceipts: v })} label="Okundu bildirimleri" />
      </div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Yazıyor göstergesi</div>
          <div class="veil-settings-row-desc">Yazarken karşı tarafa durumunu göster.</div>
        </div>
        <Toggle checked={settings.showTypingIndicator} onChange={(v) => save({ showTypingIndicator: v })} label="Yazıyor göstergesi" />
      </div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Oyun &amp; Müzik Aktivitemi Göster</div>
          <div class="veil-settings-row-desc">Şu an dinlediğin şarkı veya oynadığın oyun; profilin ve üye listesinde görünsün.</div>
        </div>
        <Toggle
          checked={(settings as ActivityAwareSettings).showActivity !== false}
          onChange={saveActivityVisibility}
          label="Oyun & Müzik Aktivitemi Göster"
        />
      </div>
    </div>

    <!-- ── MEDYA & BAĞLANTILAR ────────────────────────────────────────────── -->
    <div class="veil-settings-group" id="privacy-media">
      <div class="veil-settings-group-label">Medya & Bağlantılar</div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Medyayı otomatik indir</div>
          <div class="veil-settings-row-desc">Kanal açıldığında ekleri otomatik indir.</div>
        </div>
        <Toggle checked={settings.autoDownloadMedia} onChange={(v) => save({ autoDownloadMedia: v })} label="Medyayı otomatik indir" />
      </div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Bağlantı önizlemeleri</div>
          <div class="veil-settings-row-desc">Mesajlardaki bağlantılar için güvenli SSRF korumalı önizleme getir.</div>
        </div>
        <Toggle checked={settings.linkPreviews} onChange={(v) => save({ linkPreviews: v })} label="Bağlantı önizlemeleri" />
      </div>
      <div class="veil-settings-row">
        <div class="veil-settings-row-info">
          <div class="veil-settings-row-label">Bildirim önizlemesi</div>
          <div class="veil-settings-row-desc">Bildirimlerde mesaj içeriği nasıl gösterilsin?</div>
        </div>
        <VeilSelect
          options={[
            { value: 'full', label: 'Tam içerik' },
            { value: 'sender', label: 'Yalnızca gönderen' },
            { value: 'none', label: 'Gizli' },
          ]}
          value={settings.notificationPreview}
          onChange={(v) => save({ notificationPreview: v as NotificationPreview })}
        />
      </div>
    </div>
  {/if}
</section>

<style>
  .shield-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .shield-header-left {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .privacy-shield-box {
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-xl);
    padding: var(--space-4);
  }

  .shield-sub-settings {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin-top: var(--space-3);
    padding-left: var(--space-3);
    border-left: 2px solid var(--veil-border-subtle);
  }

  .shield-preview-card {
    margin-top: var(--space-3);
    padding: var(--space-3);
    background: var(--veil-bg-void);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-lg);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .preview-head {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .preview-title {
    font-size: var(--text-xs);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: var(--tracking-wider);
    color: var(--veil-text-secondary);
  }

  .preview-hint {
    font-size: var(--text-xs);
    color: var(--veil-text-muted);
  }

  .preview-secret-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    background: var(--veil-bg-surface);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    border: 1px solid var(--veil-border-subtle);
  }

  .preview-secret-value {
    font-size: var(--text-sm);
    color: var(--veil-text-primary);
    user-select: none;
  }

  .shield-disabled-notice {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-top: var(--space-2);
    padding: var(--space-2) var(--space-3);
    background: rgba(255, 255, 255, 0.03);
    border-radius: var(--radius-md);
    font-size: var(--text-xs);
    color: var(--veil-text-muted);
  }

  .screen-share-shield-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 10px;
    background: color-mix(in srgb, var(--veil-brand) 15%, transparent);
    border: 1px solid color-mix(in srgb, var(--veil-brand) 30%, transparent);
    border-radius: var(--radius-full);
    font-size: 11px;
    font-weight: 600;
    color: var(--veil-brand);
  }

  .pulse-dot {
    width: 6px;
    height: 6px;
    border-radius: var(--radius-full);
    background: currentColor;
    box-shadow: 0 0 8px currentColor;
    display: inline-block;
  }

  </style>
