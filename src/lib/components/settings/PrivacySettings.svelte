<script lang="ts">
  import { onMount } from 'svelte';
  import Toggle from '../ui/Toggle.svelte';
  import VeilSelect from '../ui/VeilSelect.svelte';
  import Icon from '../ui/Icon.svelte';
  import {
    settingsApi,
    privacyToolsApi,
    type AppSettings,
    type PresenceVisibility,
    type NotificationPreview,
    type NetworkAsnResult,
    type TorStatusResult,
    type ClockSkewResult,
    type NetworkProxyMode,
    type NetworkPrivacySettings,
    type ProxyTestResult,
    type TorServiceDetectionResult,
    type SystemVpnDetectionResult,
    type WireguardValidationResult,
  } from '$lib/api/tauri';
  import { privacyShield, isShieldActive, isScreenShareActive, revealedMap } from '$lib/stores/privacyShield';
  import { toastStore } from '$lib/stores/notifications';
  import { uiStore } from '$lib/stores/ui';
  import { authStore } from '$lib/stores/auth';

  let settings = $state<AppSettings | null>(null);
  let loading = $state(true);

  /** `AppSettings` in `tauri.ts` gains `showActivity` when the lead wires it. */
  type ActivityAwareSettings = AppSettings & { showActivity?: boolean };


  // ── Network Privacy, Tor & VPN ─────────────────────────────────
  let proxyTestRunning = $state(false);
  let proxyTestResult = $state<ProxyTestResult | null>(null);
  let autoScanRunning = $state(false);
  let systemVpnResult = $state<SystemVpnDetectionResult | null>(null);
  let wireguardInput = $state('');
  let wireguardValidation = $state<WireguardValidationResult | null>(null);
  let wireguardValidating = $state(false);

  // ── Kompakt ağ arayüzü ────────────────────────────────────────
  let advancedOpen = $state(false);
  let detailsOpen = $state(false);
  let connectionBusy = $state(false);
  let ssUri = $state('');
  let ssBusy = $state(false);
  let ssLocalPort = $state(1080);
  let ssParsed = $state<{ server: string; port: number; method: string; password: string } | null>(null);
  let ssError = $state<string | null>(null);

  const NET_LEVELS: Array<{ level: number; name: string; modeLabel: string; mode: NetworkProxyMode }> = [
    { level: 0, name: 'Hiç', modeLabel: 'Doğrudan', mode: 'direct' },
    { level: 1, name: 'Az', modeLabel: 'WARP', mode: 'cloudflare_warp' },
    { level: 2, name: 'Orta', modeLabel: 'Shadowsocks', mode: 'shadowsocks' },
    { level: 3, name: 'Yüksek', modeLabel: 'WireGuard', mode: 'wireguard' },
    { level: 4, name: 'Güçlü', modeLabel: 'Tor', mode: 'tor' },
  ];

  // Demo simulator secret for user testing
  const DEMO_SECRET = 'veilanon-demo-preview-sample-secret';

  // ── Network ASN ────────────────────────────────────────────────
  let asnResult = $state<NetworkAsnResult | null>(null);
  let asnLoading = $state(false);
  let asnError = $state(false);

  // ── Tor Anonymity ──────────────────────────────────────
  let torResult = $state<TorStatusResult | null>(null);
  let torLoading = $state(false);

  // ── Clock Skew ─────────────────────────────────────────────────
  let skewResult = $state<ClockSkewResult | null>(null);
  let skewLoading = $state(false);

  onMount(async () => {
    try {
      settings = await settingsApi.get();
      const ss = settings?.networkPrivacy?.shadowsocks;
      if (ss) {
        ssUri = ss.uri ?? '';
        ssLocalPort = ss.localPort || 1080;
        ssParsed = { server: ss.server, port: ss.port, method: ss.method, password: ss.password };
      }
      if (settings?.networkPrivacy?.wireguardProfile) {
        wireguardInput = settings.networkPrivacy.wireguardProfile;
        validateWireguard(wireguardInput);
      }
    } catch {
      toastStore.error('Gizlilik ayarları yüklenemedi.');
    } finally {
      loading = false;
    }

    // Arka planda tam ağ teşhisini başlat
    void runAllDiagnostics();
  });

  async function runAllDiagnostics() {
    void runAsnLookup();
    void runTorCheck();
    void runSkewCheck();
  }

  async function runFullAutoScan() {
    autoScanRunning = true;
    try {
      const [sysVpn, torStat, asn] = await Promise.all([
        privacyToolsApi.detectSystemVpnServices(),
        privacyToolsApi.checkTorStatus().catch(() => null),
        privacyToolsApi.getNetworkAsnInfo().catch(() => null),
      ]);

      systemVpnResult = sysVpn;
      torResult = torStat;
      if (asn) asnResult = asn;

      if (sysVpn.torStandalone) {
        toastStore.success('Yerel Tor Daemon (9050) tespit edildi!');
      } else if (sysVpn.torBrowser) {
        toastStore.success('Tor Browser SOCKS tüneli (9150) tespit edildi!');
      } else if (sysVpn.cloudflareWarpRunning) {
        toastStore.success('Cloudflare WARP bağlantısı tespit edildi!');
      } else {
        toastStore.info('Ağ taraması tamamlandı: Doğrudan bağlantı aktif.');
      }
    } catch (err) {
      toastStore.error('Ağ taraması sırasında hata oluştu.');
    } finally {
      autoScanRunning = false;
    }
  }

  async function runTorCheck() {
    torLoading = true;
    try {
      torResult = await privacyToolsApi.checkTorStatus();
    } catch {
      torResult = null;
    } finally {
      torLoading = false;
    }
  }

  async function runSkewCheck() {
    skewLoading = true;
    try {
      skewResult = await privacyToolsApi.detectClockSkew();
    } catch {
      skewResult = null;
    } finally {
      skewLoading = false;
    }
  }

  async function runAsnLookup() {
    asnLoading = true;
    asnError = false;
    try {
      asnResult = await privacyToolsApi.getNetworkAsnInfo();
    } catch {
      asnError = true;
    } finally {
      asnLoading = false;
    }
  }

  async function testProxy() {
    proxyTestRunning = true;
    proxyTestResult = null;
    try {
      const res = await privacyToolsApi.testProxyConnection();
      proxyTestResult = res;
      if (res.connected) {
        if (res.isTor) {
          toastStore.success(`Tor bağlantısı doğrulandı! Çıkış IP: ${res.exitIp ?? '—'}`);
        } else {
          toastStore.success(`Tünel bağlantısı başarılı! Çıkış IP: ${res.exitIp ?? '—'}`);
        }
      } else {
        toastStore.error(res.errorMessage || 'Proxy sunucusuna bağlanılamadı.');
      }
    } catch {
      toastStore.error('Bağlantı test çağrısı başarısız oldu.');
    } finally {
      proxyTestRunning = false;
    }
  }

  function validateWireguard(text: string) {
    if (!text.trim()) {
      wireguardValidation = null;
      return;
    }
    wireguardValidating = true;
    try {
      privacyToolsApi.validateWireguardProfile(text).then((res) => {
        wireguardValidation = res;
        wireguardValidating = false;
      });
    } catch {
      wireguardValidation = null;
      wireguardValidating = false;
    }
  }

  function getNetworkPrivacy(): NetworkPrivacySettings {
    return (
      settings?.networkPrivacy || {
        mode: 'direct',
        proxyHost: '127.0.0.1',
        proxyPort: 9050,
        strictMode: false,
        routeAppOnly: true,
        customProxyUrl: null,
        wireguardProfile: null,
        autoStartTor: false,
        verifyExitNode: true,
        torBridgeType: null,
        activePreset: null,
        wireguardEndpoint: null,
        wireguardPublicKey: null,
        wireguardAllowedIps: null,
      }
    );
  }

  function updateNetworkPrivacy(patch: Partial<NetworkPrivacySettings>) {
    const current = getNetworkPrivacy();
    const next = { ...current, ...patch };
    void save({ networkPrivacy: next });
  }

  function levelFromMode(mode: NetworkProxyMode): number {
    if (mode === 'tor') return 4;
    if (mode === 'wireguard') return 3;
    if (mode === 'shadowsocks') return 2;
    if (mode === 'cloudflare_warp') return 1;
    return 0;
  }

  function netLevelLabel(level: number): string {
    switch (level) {
      case 4: return 'Tor Aktif';
      case 3: return 'WireGuard Aktif';
      case 2: return 'Shadowsocks Aktif';
      case 1: return 'WARP Aktif';
      default: return 'Doğrudan';
    }
  }

  function netModeLabel(mode: NetworkProxyMode): string {
    if (mode === 'custom_socks' || mode === 'custom_http') return 'Özel Proxy';
    return netLevelLabel(levelFromMode(mode));
  }

  const NET_PREFLIGHT: Record<string, { port: number; host: string; label: string }> = {
    cloudflare_warp: { port: 40000, host: '127.0.0.1', label: 'WARP (port 40000)' },
    shadowsocks: { port: 1080, host: '127.0.0.1', label: 'Shadowsocks (port 1080)' },
    tor: { port: 9050, host: '127.0.0.1', label: 'Tor (port 9050)' },
  };

  let netChecking = $state(false);
  let netWarning = $state<string | null>(null);

  async function applyNetLevel(level: number) {
    const mode = NET_LEVELS.find((l) => l.level === level)?.mode ?? 'direct';
    if (netChecking) return;
    netWarning = null;

    // Pre-flight: never route traffic into a tunnel that is not running.
    if (mode !== 'direct' && mode !== 'wireguard') {
      const probe = NET_PREFLIGHT[mode];
      if (probe) {
        netChecking = true;
        let reachable = false;
        try {
          reachable = await privacyToolsApi.probeLocalPort(probe.host, probe.port);
        } catch {
          reachable = false;
        } finally {
          netChecking = false;
        }
        if (!reachable) {
          netWarning = `${probe.label} bilgisayarında çalışmıyor. Önce ${probe.label.split(' (')[0]}'ı başlat, sonra tekrar dene.`;
          return;
        }
      }
    }

    const patch: Partial<NetworkPrivacySettings> = { mode };
    if (mode === 'tor') patch.proxyPort = settings?.networkPrivacy?.proxyPort === 9150 ? 9150 : 9050;
    if (mode === 'cloudflare_warp') patch.proxyPort = 40000;
    if (mode === 'shadowsocks') patch.proxyPort = ssLocalPort || 1080;
    updateNetworkPrivacy(patch);
    try {
      await settingsApi.reconnectNetwork();
    } catch { /* reconnect is best effort */ }
  }

  async function applyShadowsocks() {
    ssError = null;
    const uri = ssUri.trim();
    if (!uri) return;
    ssBusy = true;
    try {
      const res = await privacyToolsApi.parseShadowsocksUri(uri);
      if (!res.isValid) {
        ssError = res.errorMessage ?? 'Bağlantı okunamadı.';
        return;
      }
      ssParsed = { server: res.server, port: res.port, method: res.method, password: res.password };
      const localPort = ssLocalPort || 1080;
      ssLocalPort = localPort;
      updateNetworkPrivacy({
        mode: 'shadowsocks',
        proxyPort: localPort,
        shadowsocks: {
          server: res.server,
          port: res.port,
          method: res.method,
          password: res.password,
          uri,
          localPort,
        },
      });
      toastStore.success('Shadowsocks profili kaydedildi.');
    } catch (err) {
      ssError = String(err).replace(/^Error:\s*/, '');
    } finally {
      ssBusy = false;
    }
  }

  async function runConnectionCheck() {
    connectionBusy = true;
    try {
      await Promise.all([runAsnLookup(), runTorCheck(), runSkewCheck(), testProxy()]);
      hasTested = true;
    } finally {
      connectionBusy = false;
    }
  }

  let hasTested = $state(false);

  const censorshipDetected = $derived(
    hasTested && (asnError || (proxyTestResult !== null && !proxyTestResult.connected))
  );

  const connectionPill = $derived.by(() => {
    if (!hasTested && !proxyTestResult && !asnResult) return 'Test edilmedi';
    if (proxyTestResult && !proxyTestResult.connected) return 'Bağlı değil';
    if (levelFromMode(settings?.networkPrivacy?.mode ?? 'direct') > 0) return 'Bağlı (Tünel)';
    return `Bağlı (${asnResult?.country ?? 'Ağ'})`;
  });

  const speedLabel = $derived(
    proxyTestResult && proxyTestResult.latencyMs > 0
      ? `${proxyTestResult.latencyMs} ms`
      : (connectionBusy || asnLoading ? '…' : '—')
  );

  async function save(patch: Partial<AppSettings>) {
    if (!settings) return;
    const previous = settings;
    const next = { ...settings, ...patch };
    settings = next;
    try {
      settings = await settingsApi.update(next);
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
  <h2 class="veil-settings-title" id="gizlilik-title">Gizlilik, Ağ & Güvenlik</h2>

  {#if loading}
    <div class="veil-spinner" style="margin:3rem auto;"></div>
  {:else if settings}
    <!-- ── ZERO-LEAK OTOMATİK EKRAN PAYLAÅIMI KALKANI ──────────────────────── -->
    <div class="veil-settings-group privacy-shield-box">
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
                data-revealed={$revealedMap['demo-test-secret'] > Date.now()}
              >
                {privacyShield.formatSecret(DEMO_SECRET, 'demo-test-secret')}
              </div>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                onclick={() => privacyShield.toggleSecret('demo-test-secret')}
              >
                <Icon name={$revealedMap['demo-test-secret'] > Date.now() ? 'eye-off' : 'eye'} size={14} />
                <span>{$revealedMap['demo-test-secret'] > Date.now() ? 'Gizle' : `${$privacyShield.autoHideTimeoutSeconds > 0 ? `${$privacyShield.autoHideTimeoutSeconds}sn ` : ''}Göster`}</span>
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

    <!-- ── AÄ & BAÄLANTI GİZLİLİÄİ (KOMPAKT) ────────────────────────────── -->
    {@const netPriv = getNetworkPrivacy()}
    {@const netLevel = levelFromMode(netPriv.mode)}
    <div class="veil-settings-group compact-card">
      <div class="compact-head">
        <div class="compact-head-left">
          <Icon name="globe-lock" size={16} />
          <span class="compact-title">Trafik Åifreleme Seviyesi</span>
        </div>
        <span class="compact-state" class:on={netPriv.mode !== 'direct'}>• {netModeLabel(netPriv.mode)}</span>
      </div>

      <div class="level-bar" role="radiogroup" aria-label="Trafik şifreleme seviyesi">
        {#each NET_LEVELS as lvl (lvl.level)}
          <button
            type="button"
            class="level-btn"
            class:active={netLevel === lvl.level}
            disabled={netChecking}
            aria-pressed={netLevel === lvl.level}
            onclick={() => applyNetLevel(lvl.level)}
          >
            <span class="level-name">{lvl.name}</span>
            <span class="level-mode">{lvl.modeLabel}</span>
          </button>
        {/each}
      </div>

      {#if netPriv.mode === 'tor'}
        <div class="compact-sub">
          <div class="compact-split">
            <VeilSelect
              options={[
                { value: '9050', label: 'Tor Daemon (:9050)' },
                { value: '9150', label: 'Tor Browser (:9150)' },
              ]}
              value={String(netPriv.proxyPort === 9150 ? 9150 : 9050)}
              onChange={(v) => updateNetworkPrivacy({ proxyPort: Number(v) })}
            />
            <div class="compact-inline">
              <span>Tünel koparsa bağlantıyı kes</span>
              <Toggle checked={netPriv.strictMode} onChange={(v) => updateNetworkPrivacy({ strictMode: v })} label="Fail-closed" />
            </div>
          </div>
        </div>
      {:else if netPriv.mode === 'cloudflare_warp'}
        <div class="compact-sub">
          <div class="compact-inline">
            <span>Tünel koparsa bağlantıyı kes</span>
            <Toggle checked={netPriv.strictMode} onChange={(v) => updateNetworkPrivacy({ strictMode: v })} label="Fail-closed" />
          </div>
        </div>
      {:else if netPriv.mode === 'wireguard'}
        <div class="compact-sub">
          <textarea
            class="veil-input veil-mono wg-input"
            rows={4}
            placeholder="[Interface] ... [Peer] ..."
            bind:value={wireguardInput}
            oninput={(e) => validateWireguard((e.target as HTMLTextAreaElement).value)}
          ></textarea>
          {#if wireguardValidation}
            <p class="compact-hint" class:err={!wireguardValidation.isValid}>
              {wireguardValidation.isValid
                ? `Profil geçerli • ${wireguardValidation.peerEndpoint ?? '—'}`
                : (wireguardValidation.errorMessage ?? 'Geçersiz profil.')}
            </p>
          {/if}
          <div class="compact-actions">
            <div class="compact-inline">
              <span>Tünel koparsa bağlantıyı kes</span>
              <Toggle checked={netPriv.strictMode} onChange={(v) => updateNetworkPrivacy({ strictMode: v })} label="Fail-closed" />
            </div>
            <button
              class="btn btn-primary btn-sm"
              disabled={!wireguardValidation?.isValid}
              onclick={() => {
                updateNetworkPrivacy({
                  wireguardProfile: wireguardInput,
                  wireguardEndpoint: wireguardValidation?.peerEndpoint,
                  wireguardPublicKey: wireguardValidation?.peerPublicKey,
                  wireguardAllowedIps: wireguardValidation?.allowedIps,
                });
                toastStore.success('WireGuard profili kaydedildi.');
              }}
            >
              Kaydet & Uygula
            </button>
          </div>
        </div>
      {:else if netPriv.mode === 'shadowsocks'}
        <div class="compact-sub">
          <div class="ss-grid">
            <input
              class="veil-input veil-mono ss-uri"
              type="text"
              placeholder="ss://…"
              aria-label="Shadowsocks URI"
              bind:value={ssUri}
              autocomplete="off"
              spellcheck="false"
            />
            <input
              class="veil-input veil-mono"
              type="number"
              min="1"
              max="65535"
              aria-label="Yerel SOCKS5 portu"
              bind:value={ssLocalPort}
            />
          </div>
          {#if ssError}<p class="compact-hint err">{ssError}</p>{/if}
          {#if ssParsed}<p class="compact-hint ok">{ssParsed.method} • {ssParsed.server}:{ssParsed.port}</p>{/if}
          <div class="compact-actions">
            <div class="compact-inline">
              <span>Tünel koparsa bağlantıyı kes</span>
              <Toggle checked={netPriv.strictMode} onChange={(v) => updateNetworkPrivacy({ strictMode: v })} label="Fail-closed" />
            </div>
            <button class="btn btn-primary btn-sm" disabled={ssBusy || !ssUri.trim()} onclick={applyShadowsocks}>
              {ssBusy ? 'Kaydediliyor…' : 'Kaydet & Uygula'}
            </button>
          </div>
          <p class="compact-hint">Yerel <code>ss-local</code> istemcisi 127.0.0.1:{ssLocalPort} üzerinde dinlemeli.</p>
        </div>
      {/if}

      {#if netChecking}
        <p class="compact-hint">Tünel kontrol ediliyor…</p>
      {:else if netWarning}
        <p class="compact-hint err">{netWarning}</p>
      {/if}

      <button type="button" class="compact-link" onclick={() => (advancedOpen = !advancedOpen)}>
        Özel Proxy / Otomatik Tara <Icon name={advancedOpen ? 'chevron-down' : 'chevron-up'} size={14} />
      </button>

      {#if advancedOpen}
        <div class="compact-sub">
          <div class="ss-grid">
            <input
              class="veil-input veil-mono"
              type="text"
              placeholder="Proxy adresi (127.0.0.1)"
              value={netPriv.proxyHost}
              onchange={(e) => updateNetworkPrivacy({ proxyHost: (e.target as HTMLInputElement).value })}
            />
            <input
              class="veil-input veil-mono"
              type="number"
              placeholder="Port"
              value={netPriv.proxyPort}
              onchange={(e) => updateNetworkPrivacy({ proxyPort: Number((e.target as HTMLInputElement).value) || 1080 })}
            />
          </div>
          <div class="compact-split">
            <VeilSelect
              options={[
                { value: 'custom_socks', label: 'Özel SOCKS5h' },
                { value: 'custom_http', label: 'Özel HTTP(S)' },
                { value: 'direct', label: 'Doğrudan' },
              ]}
              value={['custom_socks', 'custom_http', 'direct'].includes(netPriv.mode) ? netPriv.mode : 'custom_socks'}
              onChange={(v) => updateNetworkPrivacy({ mode: v as NetworkProxyMode })}
            />
            <button class="btn btn-secondary btn-sm" disabled={autoScanRunning} onclick={() => { void runFullAutoScan(); }}>
              {autoScanRunning ? 'Taranıyor…' : 'Ağı Otomatik Tara'}
            </button>
          </div>
          {#if systemVpnResult}<p class="compact-hint">{systemVpnResult.details}</p>{/if}
        </div>
      {/if}
    </div>

    <!-- ── BAÄLANTI KONTROLÜ (KOMPAKT) ───────────────────────────────────── -->
    <div class="veil-settings-group compact-card">
      <div class="compact-head">
        <div class="compact-head-left">
          <Icon name="activity" size={16} />
          <span class="compact-title">Bağlantı Kontrolü</span>
        </div>
        <button class="btn btn-secondary btn-xs" disabled={connectionBusy} onclick={() => { void runConnectionCheck(); }}>
          {connectionBusy ? 'Test ediliyor…' : 'Test Et'}
        </button>
      </div>

      <div class="conn-status" class:warn={censorshipDetected}>
        <span class="conn-dot" class:warn={censorshipDetected}></span>
        <span>
          {#if !hasTested && !proxyTestResult && !asnResult}
            Bağlantıyı test etmek için “Test Et” düğmesine bas.
          {:else if censorshipDetected}
            İnternetinde kısıtlama algılandı. Daha stabil bağlantı için Orta (Shadowsocks), Yüksek (WireGuard) veya Güçlü (Tor) modunu seçebilirsin.
          {:else}
            Bağlantın güvenli ve sorunsuz çalışıyor.
          {/if}
        </span>
      </div>

      <div class="conn-pills">
        <span class="conn-pill"><b>Durum</b> {connectionPill}</span>
        <span class="conn-pill"><b>Hız</b> {speedLabel}</span>
        <span class="conn-pill" class:warn={censorshipDetected}><b>Engel</b> {censorshipDetected ? 'Tespit Edildi' : 'Yok'}</span>
      </div>

      <button type="button" class="compact-link" onclick={() => (detailsOpen = !detailsOpen)}>
        Teknik detayları göster <Icon name={detailsOpen ? 'chevron-down' : 'chevron-up'} size={14} />
      </button>

      {#if detailsOpen}
        <div class="conn-details">
          <span>IP: <code>{asnResult?.ip ?? '—'}</code></span>
          <span>ISS: <code>{asnResult?.isp ?? '—'}</code></span>
          <span>Ülke: <code>{asnResult?.country ?? '—'}</code></span>
          <span>TLS: <code>{asnResult?.tlsVersion ?? '—'}</code></span>
          <span>HTTP: <code>{asnResult?.httpVersion ?? '—'}</code></span>
          <span>Tor: <code>{torResult?.isTor ? 'Evet' : 'Hayır'}</code></span>
          <span>Saat: <code>{skewResult ? (skewResult.isSkewed ? `${skewResult.skewSeconds}s sapma` : 'Senkron') : '—'}</code></span>
        </div>
      {/if}
    </div>

    <!-- ── VARLIK (PRESENCE) ─────────────────────────────────────────────── -->
    <div class="veil-settings-group">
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

    <!-- ── MESAJLAR & ETKİLEÅİM ───────────────────────────────────────────── -->
    <div class="veil-settings-group">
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

    <!-- ── MEDYA & BAÄLANTILAR ────────────────────────────────────────────── -->
    <div class="veil-settings-group">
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

  /* ── Network Privacy & Tor ───────────────────────────────────── */

























  @keyframes fadeIn {
    from { opacity: 0; transform: translateY(4px); }
    to { opacity: 1; transform: translateY(0); }
  }





















  /* ── Network Diagnostics ─────────────────────────────────────── */
















  @keyframes shimmer {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }
















  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  .btn-xs {
    padding: 3px 9px;
    font-size: 11px;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border-radius: var(--radius-md);
  }

  /* ── Kompakt ağ kartları ─────────────────────────────────────── */
  .compact-card {
    padding: var(--space-3) var(--space-4);
  }
  .compact-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
  }
  .compact-head-left {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--veil-text-primary);
  }
  .compact-title {
    font-size: var(--text-sm);
    font-weight: 600;
  }
  .compact-state {
    font-size: var(--text-xs);
    color: var(--veil-text-muted);
  }
  .compact-state.on {
    color: #10b981;
    font-weight: 600;
  }
  .level-bar {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 6px;
    margin-top: var(--space-2);
    padding: 4px;
    background: #0b0d11;
    border: 1px solid #1e232d;
    border-radius: var(--radius-lg);
  }
  .level-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
    padding: 6px 4px;
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    background: transparent;
    color: #9ca3af;
    cursor: pointer;
    transition: background var(--t-fast), border-color var(--t-fast), color var(--t-fast);
  }
  .level-btn:hover {
    background: #14181f;
    color: #e5e7eb;
  }
  .level-btn.active {
    background: rgba(16, 185, 129, 0.15);
    border-color: rgba(16, 185, 129, 0.6);
    color: #ffffff;
  }
  .level-name {
    font-size: var(--text-xs);
    font-weight: 600;
  }
  .level-mode {
    font-size: 10px;
    color: #9ca3af;
  }
  .level-btn.active .level-mode {
    color: rgba(255, 255, 255, 0.75);
  }
  .compact-sub {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin-top: var(--space-2);
    padding-top: var(--space-2);
    border-top: 1px solid #1e232d;
  }
  .compact-split {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
  }
  .compact-inline {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-xs);
    color: #9ca3af;
  }
  .compact-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
  }
  .compact-hint {
    margin: 0;
    font-size: var(--text-xs);
    color: #9ca3af;
  }
  .compact-hint.err {
    color: var(--veil-danger);
  }
  .compact-hint.ok {
    color: #10b981;
  }
  .compact-hint code {
    font-family: var(--font-mono);
    font-size: 11px;
  }
  .compact-link {
    margin-top: var(--space-2);
    padding: 0;
    background: none;
    border: 0;
    color: #6b7280;
    font-size: var(--text-xs);
    cursor: pointer;
  }
  .compact-link:hover {
    color: #10b981;
  }
  .wg-input {
    width: 100%;
    resize: vertical;
    font-size: 11px;
  }
  .ss-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 96px;
    gap: var(--space-2);
  }
  .ss-grid .ss-uri {
    grid-column: 1 / -1;
  }
  .conn-status {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    margin-top: var(--space-2);
    font-size: var(--text-xs);
    line-height: 1.5;
    color: #e5e7eb;
  }
  .conn-status.warn {
    color: #fbbf24;
  }
  .conn-dot {
    flex: 0 0 auto;
    width: 8px;
    height: 8px;
    margin-top: 5px;
    border-radius: 999px;
    background: #10b981;
  }
  .conn-dot.warn {
    background: #fbbf24;
  }
  .conn-pills {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--space-2);
    margin-top: var(--space-2);
  }
  .conn-pill {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    background: #14181f;
    border: 1px solid #1e232d;
    border-radius: var(--radius-md);
    font-size: var(--text-xs);
    color: #e5e7eb;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .conn-pill b {
    font-weight: 600;
    color: #9ca3af;
  }
  .conn-pill.warn {
    border-color: rgba(251, 191, 36, 0.5);
    color: #fbbf24;
  }
  .conn-details {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 4px var(--space-3);
    margin-top: var(--space-2);
    padding: var(--space-2);
    background: #0b0d11;
    border: 1px solid #1e232d;
    border-radius: var(--radius-md);
    font-size: 11px;
    color: #9ca3af;
  }
  .conn-details code {
    font-family: var(--font-mono);
    font-size: 11px;
    color: #e5e7eb;
  }
</style>
