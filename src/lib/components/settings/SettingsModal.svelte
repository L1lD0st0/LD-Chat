<script lang="ts">
  import { tick } from 'svelte';
  import { uiStore } from '$lib/stores/ui';
  import { createFocusTrap, handleEscape } from '$lib/utils/accessibility';
  import Icon, { type IconName } from '$lib/components/ui/Icon.svelte';
  import AccountSettings from './AccountSettings.svelte';
  import PrivacySettings from './PrivacySettings.svelte';
  import AudioVideoSettings from './AudioVideoSettings.svelte';
  import KeybindsSettings from './KeybindsSettings.svelte';
  import NotificationSettings from './NotificationSettings.svelte';
  import WindowsSettings from './WindowsSettings.svelte';
  import SecuritySettings from './SecuritySettings.svelte';
  import StreamerSettings from './StreamerSettings.svelte';
  import DeveloperSettings from './DeveloperSettings.svelte';
  import AboutSettings from './AboutSettings.svelte';

  const ui = $derived($uiStore);

  const tabs: Array<{ id: string; label: string; icon: IconName; keywords: string[] }> = [
    { id: 'account', label: 'Hesap', icon: 'user', keywords: ['hesap', 'profil', 'avatar', 'banner', 'ad', 'kullanıcı', 'username', 'görünür ad', 'kullanıcı adı', 'fotoğraf', 'bio', 'isim', 'ad soyad'] },
    { id: 'privacy', label: 'Gizlilik & Güvenlik', icon: 'globe-lock', keywords: ['gizlilik', 'güvenlik', 'şifreleme', 'kalkan', 'dm', 'mesajlaşma', 'varlık', 'çevrimiçi', 'okundu', 'bildirim', 'medya', 'indirme', 'bağlantı', 'ekran paylaşımı'] },
    { id: 'streamer', label: 'Yayıncı Modu', icon: 'broadcast', keywords: ['yayıncı', 'yayın', 'streamer', 'sansür', 'ekran paylaşımı', 'bulanıklaştırma', 'gizleme', 'canlı', 'live', 'stream', 'mask', 'maskeleme'] },
    { id: 'audio-video', label: 'Ses & Görüntü', icon: 'mic', keywords: ['ses', 'görüntü', 'mikrofon', 'kamera', 'kulaklık', 'cihaz', 'bas-konuş', 'girişi', 'çıkışı', 'susturma', 'yankı', 'gürültü', 'audio', 'video', 'device', 'input', 'output', 'push to talk', 'ptt'] },
    { id: 'keybinds', label: 'Tuş Atamaları', icon: 'key', keywords: ['tuş', 'kısayol', 'keybind', 'atama', 'sustur', 'sağırlaştır', 'bas konuş', 'ptt', 'global', 'shortcut'] },
    { id: 'notifications', label: 'Bildirimler', icon: 'bell', keywords: ['bildirim', 'ses', 'masaüstü', 'mesaj', 'bahsetme', 'susturma', 'gece', 'notification', 'sound', 'alert', 'dnd', 'rahatsız etmeyin'] },
    { id: 'windows', label: 'Windows Ayarları', icon: 'settings', keywords: ['windows', 'otomatik başlat', 'autostart', 'başlangıç', 'tepsi', 'tray', 'sistem'] },
    { id: 'security', label: 'Güvenlik', icon: 'shield', keywords: ['güvenlik', 'parola', 'oturum', 'cihaz', 'şifreleme', 'kurtarma', 'security', 'password', 'session', 'device', 'recovery', 'lock', 'kilit'] },
    { id: 'developer', label: 'Geliştirici', icon: 'terminal', keywords: ['geliştirici', 'developer', 'bot', 'botlar', 'api', 'token', 'entegrasyon', 'terminal', 'env', 'sunucu id', 'kullanıcı id'] },
    { id: 'about', label: 'Hakkında', icon: 'info', keywords: ['hakkında', 'sürüm', 'lisans', 'versiyon', 'geliştirici', 'aegissoft', 'github', 'destek', 'about', 'version', 'license', 'developer', 'update', 'güncelleme'] },
  ];

  interface DeepSettingOption {
    tabId: string;
    tabLabel: string;
    tabIcon: IconName;
    title: string;
    description: string;
    keywords: string[];
  }

  const ALL_SUB_SETTINGS: DeepSettingOption[] = [
    // Account
    { tabId: 'account', tabLabel: 'Hesap', tabIcon: 'user', title: 'Görünür İsim & Kullanıcı Adı', description: 'Profilinizde diğer kullanıcılara görünen adınızı ve benzersiz @kullanıcı_adınızı belirleyin.', keywords: ['ad', 'isim', 'username', 'kullanıcı adı', 'display name', 'hesap', 'profil'] },
    { tabId: 'account', tabLabel: 'Hesap', tabIcon: 'user', title: 'Profil Fotoğrafı (Avatar)', description: 'Yerel cihazınızdan avatar yükleyin veya kaldırın.', keywords: ['avatar', 'resim', 'fotoğraf', 'profil resmi', 'görsel', 'foto'] },
    { tabId: 'account', tabLabel: 'Hesap', tabIcon: 'user', title: 'Profil Banner Görseli', description: 'Profil sayfanızın üst kısmında yer alan özel arka plan görselini belirleyin.', keywords: ['banner', 'afiş', 'kapak fotoğrafı', 'arka plan', 'resim'] },
    { tabId: 'account', tabLabel: 'Hesap', tabIcon: 'user', title: 'Hakkımda / Biyografi (Bio)', description: 'Uçtan uca şifreli olarak saklanan kişisel profil biyografiniz.', keywords: ['bio', 'hakkımda', 'biyografi', 'açıklama', 'metin'] },
    
    // Privacy & Security
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', title: 'Ekran Paylaşımı & Canlı Yayın Kalkanı', description: 'Ekran paylaşımı sırasında e-posta, parola, kurtarma anahtarları ve hassas bilgileri otomatik gizler.', keywords: ['ekran paylaşımı', 'kalkan', 'shield', 'gizleme', 'screen share', 'sansür'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', title: 'Çevrimiçi Durum Gizliliği (Varlık)', description: 'Çevrimiçi durumunuzu kimlerin görebileceğini seçin: Herkes, Yalnızca Arkadaşlar veya Kimse.', keywords: ['varlık', 'presence', 'çevrimiçi', 'durum', 'kim görebilir'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', title: 'Direkt Mesaj (DM) Gizliliği', description: 'Kimlerin size özel mesaj gönderebileceğini belirleyin: Herkes, Aynı Sunucudakiler, Arkadaşlar veya Kimse.', keywords: ['dm', 'direkt mesaj', 'mesaj izni', 'kimler mesaj atabilir', 'özel mesaj', 'izin'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', title: 'Okundu Bilgisi (Read Receipts)', description: 'Mesajları okuduğunuzda karşı tarafa iletilen okundu bildirimi.', keywords: ['okundu', 'çift tik', 'görüldü', 'read receipts', 'tik'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', title: 'Yazıyor Göstergesi (Typing Indicator)', description: 'Mesaj yazarken kanalda veya DM odasında yazıyor ibaresini gösterir.', keywords: ['yazıyor', 'yazma göstergesi', 'typing', 'yazı'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', title: 'Oyun & Müzik Aktivitemi Göster', description: 'Şu an dinlediğiniz şarkı veya oynadığınız oyunun profilinizde ve üye listesinde görünmesini kontrol eder.', keywords: ['aktivite', 'oyun', 'müzik', 'spotify', 'dinliyor', 'oynuyor'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', title: 'Otomatik Medya İndirme', description: 'Görsellerin ve ses dosyalarının şifresi çözülüp otomatik olarak indirilmesini sağlar.', keywords: ['medya indirme', 'otomatik yükle', 'dosya kaydet', 'indirme'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', title: 'Bağlantı Önizleme (Link Preview)', description: 'Mesajlardaki web bağlantıları için güvenli SSRF korumalı önizleme oluşturur.', keywords: ['bağlantı', 'link preview', 'önizleme', 'url', 'metadata'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', title: 'Bildirim Önizleme Gizliliği', description: 'Sistem bildirimlerinde mesaj içeriğinin görünüp görünmeyeceğini ayarlar.', keywords: ['bildirim', 'önizleme', 'notification preview', 'gizlilik', 'içerik'] },

    // Streamer Mode
    { tabId: 'streamer', tabLabel: 'Yayıncı Modu', tabIcon: 'broadcast', title: 'Yayıncı Modu (Streamer Mode)', description: 'Ekran paylaşımı ve yayın esnasında hassas kimlik, kullanıcı ID ve bildirimleri otomatik sansürler.', keywords: ['yayıncı modu', 'streamer', 'sansür', 'ekran gizleme', 'live', 'yayın'] },
    { tabId: 'streamer', tabLabel: 'Yayıncı Modu', tabIcon: 'broadcast', title: 'Ekran Paylaşımında Otomatik Etkinleştir', description: 'Ekran paylaşımı başlatıldığında yayıncı modunu otomatik olarak aktif eder.', keywords: ['otomatik etkinleştir', 'auto enable', 'ekran paylaşımı', 'screen share'] },
    { tabId: 'streamer', tabLabel: 'Yayıncı Modu', tabIcon: 'broadcast', title: 'Ekran Paylaşımı Bitince Otomatik Kapat', description: 'Ekran paylaşımı sona erdiğinde yayıncı modunu otomatik olarak devre dışı bırakır.', keywords: ['otomatik kapat', 'auto disable', 'ekran paylaşımı', 'screen share'] },
    { tabId: 'streamer', tabLabel: 'Yayıncı Modu', tabIcon: 'broadcast', title: 'Hesap, Kullanıcı ID ve Davetleri Gizle', description: 'E-posta, cihaz kimliği, davet linkleri ve DM içeriklerini canlı yayında maskeler.', keywords: ['id maskele', 'davet', 'dm sansür', 'gizle', 'mask'] },
    { tabId: 'streamer', tabLabel: 'Yayıncı Modu', tabIcon: 'broadcast', title: 'Ses Katılımcıları, Bildirim & Medya Koruması', description: 'Ses kanalı katılımcılarını, bildirim seslerini/balonlarını, medyaları ve sistem log yollarını gizler.', keywords: ['ses kanalı', 'bildirim', 'medya', 'bulanıklaştır', 'log'] },
    { tabId: 'streamer', tabLabel: 'Yayıncı Modu', tabIcon: 'broadcast', title: 'Maske Stili', description: 'Sansürleme için kullanılacak görsel maske stilini seçin: bulanık, yıldızlar veya gizlendi etiketi.', keywords: ['maske stili', 'mask style', 'bulanık', 'yıldız', 'gizlendi'] },

    // Windows
    { tabId: 'windows', tabLabel: 'Windows Ayarları', tabIcon: 'settings', title: 'Windows ile Otomatik Başlat', description: 'Bilgisayar açıldığında LD Chat uygulamasının otomatik olarak başlatılmasını sağlar.', keywords: ['windows', 'otomatik başlat', 'autostart', 'başlangıç', 'sistem açılış', 'boot'] },
    { tabId: 'windows', tabLabel: 'Windows Ayarları', tabIcon: 'settings', title: 'Kapatınca Sistem Tepsisine Küçült', description: 'Pencere kapatıldığında uygulamanın sistem tepsisinde çalışmaya devam etmesini sağlar.', keywords: ['tepsi', 'tray', 'küçült', 'arka plan'] },
    // Keybinds
    { tabId: 'keybinds', tabLabel: 'Tuş Atamaları', tabIcon: 'key', title: 'Global Susturma / Sağırlaştırma / Bas-Konuş', description: 'Oyun içindeyken veya arka planda çalışan global kısayollar atayın.', keywords: ['tuş atama', 'kısayol', 'keybind', 'global', 'sustur', 'sağırlaştır', 'bas konuş', 'ptt'] },
    // Audio / Video
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', title: 'Giriş & Çıkış Cihazı (Mikrofon / Hoparlör)', description: 'Sesli görüşmelerde kullanılacak mikrofon ve hoparlör/kulaklık aygıtı.', keywords: ['mikrofon', 'hoparlör', 'kulaklık', 'giriş cihazı', 'çıkış cihazı', 'ses aygıtı', 'mic'] },
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', title: 'Kamera Aygıtı & Aynalama', description: 'Görüntülü aramalarda kullanılacak kamera donanımı ve ayna modu tercihi.', keywords: ['kamera', 'video', 'ayna', 'mirror', 'webcam', 'görüntü', 'camera'] },
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', title: 'Ekran Paylaşımı Kalitesi', description: 'Varsayılan yayın çözünürlüğünü ve kare hızını ayarlayın (Kaynak/1080p/720p, 30/60 FPS).', keywords: ['ekran paylaşımı', 'çözünürlük', 'kalite', 'kare hızı', 'fps', '1080p', '720p'] },
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', title: 'Yapay Zeka Gürültü Engelleme', description: 'Arka plan gürültülerini, klavye ve fan seslerini filtreler.', keywords: ['gürültü engelleme', 'noise suppression', 'filtre', 'rnnoise', 'temizleme'] },
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', title: 'Yankı Engelleme (Echo Cancellation)', description: 'Hoparlörden mikrofona geri dönen ses döngüsünü engeller.', keywords: ['yankı engelleme', 'echo', 'eko', 'döngü'] },
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', title: 'Bas-Konuş (Push to Talk)', description: 'Yalnızca belirlenen kısayol tuşuna basıldığında mikrofonu açar.', keywords: ['bas konuş', 'ptt', 'push to talk', 'tuş', 'kısayol'] },

    // Notifications
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', title: 'Masaüstü Bildirimleri', description: 'Uygulama arka plandayken işletim sistemi bildirimlerini gösterir.', keywords: ['masaüstü bildirim', 'desktop notification', 'açılır pencere', 'uyarı'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', title: 'Sadece Bahsetmeler (Mention Only)', description: 'Yalnızca doğrudan bahsetildiğinizde bildirim gösterir.', keywords: ['bahsetme', 'mention only', 'sadece mention', 'bildirim'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', title: 'Sesli Uyarılar (Mesaj & Bahsetme)', description: 'Yeni mesaj veya etiketleme geldiğinde hafif ses efektleri çalar.', keywords: ['sesli uyarı', 'mesaj sesi', 'bahsetme sesi', 'notification sound', 'ses'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', title: 'Rahatsız Etme Modunda Sessize Al', description: 'DND durumundayken bildirim seslerini ve açılır pencereleri bastırır.', keywords: ['dnd', 'rahatsız etme', 'sessiz', 'do not disturb'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', title: 'Mesaj Sesi Seviyesi', description: 'Yeni mesaj bildirimlerini ne kadar sesli alacağınızı ayarlayın.', keywords: ['ses seviyesi', 'volume', 'mesaj sesi', 'sound level'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', title: 'Bahsetme Sesi Seviyesi', description: 'Etiketlendiğinizde duyulacak bildirim sesi seviyesi.', keywords: ['bahsetme sesi', 'mention sound', 'ses seviyesi'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', title: 'Arkadaşlık İsteği Sesi', description: 'Yeni arkadaşlık isteklerinde duyulacak bildirim sesi.', keywords: ['arkadaşlık isteği', 'friend request', 'ses'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', title: 'Arama Bildirimi Sesi', description: 'Gelen ses veya görüntü aramasında duyulacak bildirim sesi.', keywords: ['arama', 'call', 'ses', 'bildirim'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', title: 'Genel Ses Seviyesi', description: 'Tüm bildirim seslerinin genel ses seviyesi ayarı.', keywords: ['ses seviyesi', 'volume', 'genel ses', 'master'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', title: 'Test Bildirimi', description: 'Bildirim ayarlarınızın doğru çalıştığını test etmek için örnek bildirim gönderir.', keywords: ['test', 'deneme', 'örnek bildirim', 'test notification'] },

    // Security
    { tabId: 'security', tabLabel: 'Güvenlik', tabIcon: 'shield', title: 'Parola Değiştirme', description: 'Hesap anahtar kasanızın şifreleme parolasını güncelleyin.', keywords: ['parola', 'şifre değiştir', 'password', 'güvenlik', 'kasa'] },
    { tabId: 'security', tabLabel: 'Güvenlik', tabIcon: 'shield', title: 'Kurtarma Kodu (Emergency Kit)', description: 'Cihaz kayıplarında hesabınızı geri yüklemek için gerekli kurtarma kodu.', keywords: ['kurtarma kodu', 'recovery code', 'yedek', 'emergency', 'kelimeler'] },
    { tabId: 'security', tabLabel: 'Güvenlik', tabIcon: 'shield', title: 'Parola Sızıntısı Kontrolü', description: 'Parolanızın bilinen veri sızıntılarında yer alıp almadığını k-anonymity ile kontrol eder.', keywords: ['parola sızıntısı', 'password leak', 'haveibeenpwned', 'sızıntı kontrolü'] },
    { tabId: 'security', tabLabel: 'Güvenlik', tabIcon: 'shield', title: 'Aktif Cihazlar & Oturumlar', description: 'Hesabınızın açık olduğu tüm bağlı cihazları görüntüleyin ve oturumlarını sonlandırın.', keywords: ['cihazlar', 'oturumlar', 'sessions', 'bağlı aygıtlar', 'çıkış'] },
    { tabId: 'security', tabLabel: 'Güvenlik', tabIcon: 'shield', title: 'Otomatik Kilit Açma (Auto Unlock)', description: 'Bu cihazda güvenli depolama ile parola sormadan anında giriş yapın.', keywords: ['otomatik giriş', 'auto unlock', 'parola sorma', 'hızlı'] },
    { tabId: 'security', tabLabel: 'Güvenlik', tabIcon: 'shield', title: 'Güvenilir Alan Adları', description: 'Harici bağlantıları sormadan veya uyarıyla açma davranışını yönetin.', keywords: ['güvenilir alan', 'trusted domain', 'bağlantı yönlendirme'] },
    { tabId: 'security', tabLabel: 'Güvenlik', tabIcon: 'shield', title: 'Verileri Dışa Aktar', description: 'Mesaj geçmişinizi ve hesap verilerinizi şifreli olarak dışa aktarın.', keywords: ['dışa aktar', 'export', 'veri aktarım', 'yedekleme'] },
    { tabId: 'security', tabLabel: 'Güvenlik', tabIcon: 'shield', title: 'Verileri İçe Aktar', description: 'Daha önce dışa aktarılmış şifreli veri yedeklerini geri yükleyin.', keywords: ['içe aktar', 'import', 'geri yükle', 'yedek geri yükleme'] },
    { tabId: 'security', tabLabel: 'Güvenlik', tabIcon: 'shield', title: 'Tüm Verileri Temizle', description: 'Yerel depolanan tüm mesaj geçmişini, anahtarları ve önbelleği kalıcı olarak siler.', keywords: ['temizle', 'clear', 'sil', 'veri temizleme', 'sifırla'] },

    // About
    { tabId: 'about', tabLabel: 'Hakkında', tabIcon: 'info', title: 'LD Chat Sürümü & Güncellemeler', description: 'Tek tıkla güncelleme, otomatik denetim, sürüm notları ve lisans bilgileri.', keywords: ['sürüm', 'güncelleme', 'update', 'güncelle ve kur', 'otomatik denetim', 'sürüm notu', 'hakkında', 'lisans', 'versiyon'] },

    // Developer
    { tabId: 'developer', tabLabel: 'Geliştirici', tabIcon: 'terminal', title: 'Geliştirici Modu', description: 'Bot panelini ve sağ tık menülerindeki "ID kopyala" seçeneklerini açar.', keywords: ['geliştirici modu', 'dev mode', 'developer', 'id kopyala', 'terminal'] },
    { tabId: 'developer', tabLabel: 'Geliştirici', tabIcon: 'terminal', title: 'Bot Yönetimi', description: 'Bot oluştur, token yenile, .env kopyala, sunucuya ekle veya botu sil.', keywords: ['bot', 'bot oluştur', 'token', 'env', '.env', 'bot id', 'davet', 'api', 'entegrasyon'] },
  ];

  let searchQuery = $state('');

  const deepSearchResults = $derived(
    searchQuery.trim()
      ? (() => {
          const q = searchQuery.toLowerCase().trim();
          const qWords = q.split(/\s+/).filter(w => w.length > 0);
          return ALL_SUB_SETTINGS.filter(item => {
            const text = `${item.title} ${item.description} ${item.keywords.join(' ')} ${item.tabLabel}`.toLowerCase();
            return qWords.every(w => text.includes(w));
          });
        })()
      : []
  );

  const GROUPS: Array<{ label: string; ids: string[] }> = [
    { label: 'Profil', ids: ['account'] },
    { label: 'Tercihler', ids: ['privacy', 'streamer', 'audio-video', 'keybinds', 'notifications'] },
    { label: 'Sistem', ids: ['windows', 'security', 'developer', 'about'] },
  ];

  let overlayEl = $state<HTMLDivElement | null>(null);
  let cleanupTrap: (() => void) | null = null;
  let cleanupEsc: (() => void) | null = null;

  $effect(() => {
    if (!ui.openModal) return;
    cleanupTrap?.();
    cleanupTrap = null;
    cleanupEsc?.();
    cleanupEsc = null;
    const overlay = overlayEl;
    if (!overlay) return;
    tick().then(() => {
      cleanupTrap?.();
      cleanupTrap = createFocusTrap(overlay);
    });
    cleanupEsc = handleEscape(() => uiStore.closeModal());
    return () => {
      cleanupTrap?.();
      cleanupTrap = null;
      cleanupEsc?.();
      cleanupEsc = null;
    };
  });

  function onOverlayClick(e: MouseEvent) {
    if (e.target === overlayEl) uiStore.closeModal();
  }

  function jumpToSetting(tabId: string) {
    uiStore.setSettingsTab(tabId);
    searchQuery = '';
  }
</script>

<div
  class="veil-overlay"
  bind:this={overlayEl}
  role="presentation"
  onclick={onOverlayClick}
>
  <div
    class="veil-modal veil-modal-lg veil-settings-modal"
    role="dialog"
    aria-modal="true"
    aria-label="Ayarlar"
  >
    <div class="veil-settings">
      <nav class="veil-settings-nav" aria-label="Ayarlar sekmeleri">
        <div class="veil-settings-search">
          <Icon name="search" size={14} />
          <input
            type="text"
            class="veil-settings-search-input"
            placeholder="Seçenek veya ayar ara…"
            aria-label="Ayarlarda ara"
            bind:value={searchQuery}
          />
          {#if searchQuery}
            <button
              type="button"
              class="btn-icon"
              style="width: 20px; height: 20px;"
              title="Aramayı temizle"
              onclick={() => (searchQuery = '')}
            >
              <Icon name="x" size={12} />
            </button>
          {/if}
        </div>

        {#each GROUPS as group (group.label)}
          <div class="veil-settings-section-label">{group.label}</div>
          {#each tabs.filter(t => group.ids.includes(t.id)) as tab (tab.id)}
            {@const matchCount = deepSearchResults.filter(r => r.tabId === tab.id).length}
            {@const hasMatches = !searchQuery.trim() || matchCount > 0}
            <button
              class="veil-settings-nav-item"
              class:active={!searchQuery && ui.settingsTab === tab.id}
              class:dimmed={searchQuery.trim() && !hasMatches}
              aria-current={!searchQuery && ui.settingsTab === tab.id ? 'page' : undefined}
              onclick={() => { searchQuery = ''; uiStore.setSettingsTab(tab.id); }}
            >
              <span class="veil-settings-nav-icon" aria-hidden="true"><Icon name={tab.icon} size={18} /></span>
              <span class="veil-settings-nav-label">{tab.label}</span>
              {#if searchQuery.trim() && matchCount > 0}
                <span class="veil-nav-match-pill">{matchCount}</span>
              {/if}
            </button>
          {/each}
        {/each}
      </nav>

      <div class="veil-settings-content" tabindex="-1">
        <button
          type="button"
          class="btn-icon veil-settings-close-btn"
          aria-label="Ayarları kapat"
          title="Kapat (ESC)"
          onclick={() => uiStore.closeModal()}
        >
          <Icon name="x" size={16} />
        </button>
        {#if searchQuery.trim()}
          <div class="veil-settings-search-results">
            <div class="veil-search-res-header">
              <h3>"{searchQuery}" için Arama Sonuçları</h3>
              <span class="badge">{deepSearchResults.length} seçenek bulundu</span>
            </div>

            {#if deepSearchResults.length === 0}
              <div class="veil-search-empty">
                <Icon name="search" size={32} class="text-muted" />
                <p>Aradığınız kelimeye uygun bir ayar veya seçenek bulunamadı.</p>
              </div>
            {:else}
              <div class="veil-search-results-list">
                {#each deepSearchResults as res}
                  <div class="veil-search-result-card">
                    <div class="veil-search-card-meta">
                      <span class="veil-search-tab-pill">
                        <Icon name={res.tabIcon} size={12} />
                        {res.tabLabel}
                      </span>
                      <h4 class="veil-search-card-title">{res.title}</h4>
                      <p class="veil-search-card-desc">{res.description}</p>
                    </div>
                    <button
                      type="button"
                      class="btn btn-secondary btn-sm"
                      onclick={() => jumpToSetting(res.tabId)}
                    >
                      <span>Ayara Git</span>
                      <Icon name="arrow-right" size={14} />
                    </button>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {:else if ui.settingsTab === 'account'}
          <AccountSettings />
        {:else if ui.settingsTab === 'privacy'}
          <PrivacySettings />
        {:else if ui.settingsTab === 'streamer'}
          <StreamerSettings />
        {:else if ui.settingsTab === 'audio-video'}
          <AudioVideoSettings />
        {:else if ui.settingsTab === 'keybinds'}
          <KeybindsSettings />
        {:else if ui.settingsTab === 'notifications'}
          <NotificationSettings />
        {:else if ui.settingsTab === 'windows'}
          <WindowsSettings />
        {:else if ui.settingsTab === 'security'}
          <SecuritySettings />
        {:else if ui.settingsTab === 'developer'}
          <DeveloperSettings />
        {:else if ui.settingsTab === 'about'}
          <AboutSettings />
        {:else}
          <AccountSettings />
        {/if}
      </div>
    </div>
  </div>
</div>

<style>
  .veil-settings-modal {
    max-width: 920px;
    height: min(700px, 86dvh);
  }
  .veil-settings-modal :global(.veil-modal-body) { display: none; }
  .veil-settings-content {
    position: relative;
  }
  .veil-settings-close-btn {
    position: sticky;
    top: 0;
    float: right;
    z-index: 4;
    width: 30px;
    height: 30px;
    border-radius: var(--radius-md);
    border: 1px solid var(--veil-border-subtle);
    background: var(--veil-bg-elevated);
    color: var(--veil-text-secondary);
  }
  .veil-settings-close-btn:hover {
    color: var(--veil-text-primary);
    border-color: var(--veil-border-default);
  }
  .veil-settings-nav-item {
    height: 40px;
    padding: 0 var(--space-3);
    display: flex;
    align-items: center;
    gap: var(--space-3);
    width: 100%;
    border: none;
    background: transparent;
    border-radius: var(--radius-lg);
    cursor: pointer;
    font-size: var(--text-base);
    font-family: var(--font-sans);
    color: var(--veil-text-secondary);
    transition: background var(--t-fast), color var(--t-fast), transform var(--t-fast);
    margin-bottom: 2px;
    position: relative;
    text-align: left;
  }
  .veil-settings-nav-item:hover {
    background: var(--veil-bg-surface);
    color: var(--veil-text-primary);
  }
  .veil-settings-nav-item.dimmed {
    opacity: 0.45;
  }
  .veil-nav-match-pill {
    font-size: 10px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: var(--radius-full);
    background: var(--veil-brand);
    color: #fff;
  }
  .veil-settings-nav-icon {
    width: 26px;
    height: 26px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    border-radius: var(--radius-md);
    background: transparent;
    transition: background var(--t-fast);
  }
  .veil-settings-nav-item.active .veil-settings-nav-icon {
    background: var(--veil-brand);
    color: #fff;
  }
  .veil-settings-nav-label {
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .veil-settings-section-label {
    padding-top: var(--space-4);
    padding-bottom: var(--space-2);
  }
  .veil-settings-section-label:first-child { padding-top: 0; }

  .veil-settings-search {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: 0 var(--space-3);
    margin-bottom: var(--space-2);
    background: var(--veil-bg-surface);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-lg);
    color: var(--veil-text-muted);
    transition: border-color var(--t-fast);
  }
  .veil-settings-search:focus-within {
    border-color: var(--veil-brand);
  }
  .veil-settings-search-input {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    color: var(--veil-text-primary);
    font-size: var(--text-sm);
    font-family: var(--font-sans);
    padding: var(--space-2) 0;
    outline: none;
  }
  .veil-settings-search-input::placeholder {
    color: var(--veil-text-disabled);
  }

  .veil-settings-search-results {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }

  .veil-search-res-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-bottom: var(--space-3);
    border-bottom: 1px solid var(--veil-border-subtle);
  }

  .veil-search-res-header h3 {
    font-size: 1.1rem;
    font-weight: 700;
    color: var(--veil-text-primary);
    margin: 0;
  }

  .veil-search-results-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  .veil-search-result-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    padding: var(--space-4);
    background: var(--veil-bg-surface);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-xl);
    transition: all 0.15s ease;
  }

  .veil-search-result-card:hover {
    border-color: var(--veil-brand-border, rgba(88, 101, 242, 0.4));
    background: var(--veil-bg-elevated);
  }

  .veil-search-card-meta {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .veil-search-tab-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    font-weight: 700;
    color: var(--veil-brand);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .veil-search-card-title {
    font-size: 14px;
    font-weight: 700;
    color: var(--veil-text-primary);
    margin: 0;
  }

  .veil-search-card-desc {
    font-size: 12px;
    color: var(--veil-text-secondary);
    line-height: 1.4;
    margin: 0;
  }

  .veil-search-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: var(--space-8);
    text-align: center;
    gap: var(--space-3);
    color: var(--veil-text-muted);
  }
</style>
