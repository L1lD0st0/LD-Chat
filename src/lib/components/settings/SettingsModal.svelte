<script lang="ts">
  import { tick } from 'svelte';
  import { uiStore } from '$lib/stores/ui';
  import { createFocusTrap, handleEscape } from '$lib/utils/accessibility';
  import Icon, { type IconName } from '$lib/components/ui/Icon.svelte';
  import AccountSettings from './AccountSettings.svelte';
  import AppearanceSettings from './AppearanceSettings.svelte';
  import PrivacySettings from './PrivacySettings.svelte';
  import MessagingPermissionsSettings from './MessagingPermissionsSettings.svelte';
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
    { id: 'account', label: 'Hesap', icon: 'user', keywords: ['hesap', 'profil', 'avatar', 'banner', 'ad', 'kullanıcı', 'username', 'görünür ad', 'kullanıcı adı', 'fotoğraf', 'bio', 'cihaz', 'parmak izi', 'hesap durumu'] },
    { id: 'appearance', label: 'Görünüm', icon: 'palette', keywords: ['görünüm', 'tema', 'renk', 'koyu', 'açık', 'oled', 'nordik', 'okyanus', 'zümrüt', 'ametist', 'kehribar', 'sakura', 'gündüz', 'pastel', 'appearance', 'theme'] },
    { id: 'privacy', label: 'Gizlilik & Güvenlik', icon: 'globe-lock', keywords: ['gizlilik', 'güvenlik', 'şifreleme', 'u2ee', 'arama', 'profil gizliliği', 'kalkan', 'dm', 'varlık', 'çevrimiçi', 'okundu', 'yazıyor', 'medya', 'bağlantı', 'ekran paylaşımı'] },
    { id: 'messaging-permissions', label: 'Mesajlaşma İzinleri', icon: 'chat', keywords: ['mesajlaşma', 'izin', 'içerik filtresi', 'spam', 'direkt mesaj', 'arkadaşlık isteği', 'bağlı oyunlar', 'yoksay', 'engelle'] },
    { id: 'streamer', label: 'Yayıncı Modu', icon: 'broadcast', keywords: ['yayıncı', 'yayın', 'streamer', 'sansür', 'ekran paylaşımı', 'bulanıklaştırma', 'gizleme', 'canlı', 'live', 'stream', 'mask', 'maskeleme'] },
    { id: 'audio-video', label: 'Ses & Görüntü', icon: 'mic', keywords: ['ses', 'görüntü', 'mikrofon', 'kamera', 'kulaklık', 'cihaz', 'bas-konuş', 'giriş profili', 'ses izolasyonu', 'stüdyo', 'ses paneli', 'soundboard', 'yayın', 'aec', 'agc', 'rnnoise'] },
    { id: 'keybinds', label: 'Tuş Atamaları', icon: 'key', keywords: ['tuş', 'kısayol', 'keybind', 'atama', 'özel tuş', 'varsayılan kısayollar', 'sustur', 'sağırlaştır', 'bas konuş', 'ptt', 'global', 'shortcut'] },
    { id: 'notifications', label: 'Bildirimler', icon: 'bell', keywords: ['bildirim', 'ses', 'masaüstü', 'mesaj', 'bahsetme', 'rozet', 'e-posta', 'gelişmiş', 'dnd', 'rahatsız etmeyin', 'tepki', 'görev çubuğu'] },
    { id: 'windows', label: 'Windows Ayarları', icon: 'settings', keywords: ['windows', 'otomatik başlat', 'autostart', 'başlangıç', 'tepsi', 'tray', 'sistem'] },
    { id: 'security', label: 'Güvenlik', icon: 'shield', keywords: ['güvenlik', 'parola', 'oturum', 'cihaz', 'şifreleme', 'kurtarma', 'security', 'password', 'session', 'device', 'recovery', 'lock', 'kilit'] },
    { id: 'developer', label: 'Geliştirici', icon: 'terminal', keywords: ['geliştirici', 'developer', 'bot', 'botlar', 'api', 'token', 'entegrasyon', 'terminal', 'env', 'sunucu id', 'kullanıcı id'] },
    { id: 'about', label: 'Hakkında', icon: 'info', keywords: ['hakkında', 'sürüm', 'lisans', 'versiyon', 'geliştirici', 'aegissoft', 'github', 'destek', 'about', 'version', 'license', 'developer', 'update', 'güncelleme'] },
  ];

  const TAB_SUBSECTIONS: Record<string, Array<{ id: string; label: string }>> = {
    account: [
      { id: 'account-info', label: 'Hesap Bilgileri' },
      { id: 'account-device', label: 'Cihaz & Kimlik' },
      { id: 'account-security', label: 'Güvenlik ve Kimlik' },
      { id: 'account-status', label: 'Hesap Durumu' },
    ],
    appearance: [
      { id: 'appearance-themes', label: 'Uygulama Temaları' },
      { id: 'appearance-profile-bg', label: 'Profil Arka Planı' },
    ],
    privacy: [
      { id: 'privacy-profile', label: 'Profil Gizliliği' },
      { id: 'privacy-call-e2ee', label: 'Arama Uçtan Uca Şifreleme' },
      { id: 'privacy-shield', label: 'Ekran Paylaşımı Kalkanı' },
      { id: 'privacy-presence', label: 'Varlık' },
      { id: 'privacy-messages', label: 'Mesajlar & Etkileşim' },
      { id: 'privacy-media', label: 'Medya & Bağlantılar' },
    ],
    'messaging-permissions': [
      { id: 'mp-content', label: 'İçerik Filtreleri' },
      { id: 'mp-spam', label: 'Spam Filtreleri' },
      { id: 'mp-dm', label: 'Direkt Mesajlar' },
      { id: 'mp-friends', label: 'Arkadaşlık İstekleri' },
      { id: 'mp-games', label: 'Bağlı Oyunlar' },
      { id: 'mp-blocked', label: 'Yoksay ve Engelle' },
    ],
    'audio-video': [
      { id: 'av-voice', label: 'Ses' },
      { id: 'av-camera', label: 'Kamera' },
      { id: 'av-stream', label: 'Yayın' },
      { id: 'av-sounds', label: 'Sesler' },
      { id: 'av-soundboard', label: 'Ses Paneli' },
      { id: 'av-advanced', label: 'Gelişmiş' },
    ],
    notifications: [
      { id: 'notif-overview', label: 'Genel Görünüm' },
      { id: 'notif-sounds', label: 'Sesler' },
      { id: 'notif-badges', label: 'Rozetler' },
      { id: 'notif-email', label: 'E-posta' },
      { id: 'notif-advanced', label: 'Gelişmiş' },
    ],
    keybinds: [
      { id: 'kb-global', label: 'Global Ses Kısayolları' },
      { id: 'kb-custom', label: 'Özel Tuş Atamaları' },
      { id: 'kb-defaults', label: 'Varsayılan Kısayollar' },
    ],
  };

  interface DeepSettingOption {
    tabId: string;
    tabLabel: string;
    tabIcon: IconName;
    sectionId?: string;
    title: string;
    description: string;
    keywords: string[];
  }

  const ALL_SUB_SETTINGS: DeepSettingOption[] = [
    // Account
    { tabId: 'account', tabLabel: 'Hesap', tabIcon: 'user', sectionId: 'account-info', title: 'Görünen Ad & Benzersiz Kullanıcı Adı', description: 'Profilinizde diğer kullanıcılara görünen adınızı, benzersiz @kullanıcı_adınızı ve profil bağlantınızı yönetin.', keywords: ['görünen ad', 'benzersiz kullanıcı adı', 'profil bağlantısı', 'username', 'display name', 'hesap bilgileri'] },
    { tabId: 'account', tabLabel: 'Hesap', tabIcon: 'user', sectionId: 'account-info', title: 'Profil Fotoğrafı & Banner Görseli', description: 'Hareketli GIF veya görsel avatar ve profil arka plan bannerı yükleyin.', keywords: ['avatar', 'banner', 'afiş', 'fotoğraf', 'gif', 'arka plan'] },
    { tabId: 'account', tabLabel: 'Hesap', tabIcon: 'user', sectionId: 'account-info', title: 'Profil Arka Planı (Gradyan)', description: '27 hazır açık ve koyu gradyan tema ile profil kartınızın arka planını özelleştirin.', keywords: ['profil arka planı', 'gradyan', 'gradient', 'tema', 'renk', 'buzul nane', 'kuzey ışıkları', 'volkanik kül', 'kuzey sisleri', 'gece menekşesi'] },
    { tabId: 'appearance', tabLabel: 'Görünüm', tabIcon: 'palette', sectionId: 'appearance-themes', title: 'Uygulama Temaları (10 Tam Tema)', description: 'LD Obsidian, OLED Siyah, Gece Okyanusu, Nordik Buz, Zümrüt Orman, Ametist Gece, Kehribar Espresso, Sakura Koyu, Temiz Gündüz ve Arktik Pastel temaları.', keywords: ['görünüm', 'tema', 'uygulama teması', 'oled siyah', 'gece okyanusu', 'nordik buz', 'zümrüt orman', 'ametist gece', 'kehribar espresso', 'sakura koyu', 'temiz gündüz', 'arktik pastel', 'açık tema', 'koyu tema'] },
    { tabId: 'account', tabLabel: 'Hesap', tabIcon: 'user', sectionId: 'account-info', title: 'Hakkımda / Biyografi', description: 'Uçtan uca şifreli olarak saklanan kişisel profil tanıtımınız.', keywords: ['bio', 'hakkımda', 'biyografi', 'açıklama'] },
    { tabId: 'account', tabLabel: 'Hesap', tabIcon: 'user', sectionId: 'account-device', title: 'Cihaz Adı, Platform & Cihaz Kimliği', description: 'Mevcut cihaz bilgileri, platform ve tek tıkla kopyalanabilir cihaz kimliği.', keywords: ['cihaz adı', 'platform', 'cihaz kimliği', 'device id', '5 sn göster', 'kopyala'] },
    { tabId: 'account', tabLabel: 'Hesap', tabIcon: 'user', sectionId: 'account-security', title: 'Kimlik Parmak İzi & Beni Hatırla', description: '5 sn göster / kopyala destekli kimlik parmak izi doğrulama ve otomatik kilit açma.', keywords: ['kimlik parmak izi', 'fingerprint', '5 sn göster', 'beni hatırla', 'auto unlock', 'oturumu kapat'] },
    { tabId: 'account', tabLabel: 'Hesap', tabIcon: 'user', sectionId: 'account-status', title: 'Hesap Durumu & Oturum', description: 'Hesap ve uçtan uca şifreleme durumu özeti ile güvenli oturum kapatma.', keywords: ['hesap durumu', 'oturumu kapat', 'güvenlik durumu'] },

    // Privacy & Security
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', sectionId: 'privacy-profile', title: 'Profil Gizliliği', description: 'Profilinizi ve sunucu içi detaylarınızı kimlerin görebileceğini ayarlayın.', keywords: ['profil gizliliği', 'görünürlük', 'sunucu profili', 'kim görebilir'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', sectionId: 'privacy-call-e2ee', title: 'Arama Uçtan Uca Şifreleme (SFrame)', description: 'Sesli ve görüntülü aramalar için SFrame uçtan uca medya şifrelemesi ve doğrulama rozeti.', keywords: ['arama uçtan uca şifreleme', 'u2ee', 'e2ee', 'sframe', 'sesli arama', 'görüntülü arama'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', sectionId: 'privacy-shield', title: 'Otomatik Ekran Paylaşımı & Canlı Yayın Kalkanı', description: 'Hassas bilgileri, e-posta/cihaz kimliklerini, parolaları, davetleri ve medyaları otomatik sansürler ve yeniden kilitler.', keywords: ['ekran paylaşımı', 'kalkan', 'shield', 'hassas bilgiler', 'e-posta', 'parola', 'kurtarma anahtarları', 'davet', 'medyaları bulanıklaştır', 'yeniden kilitleme', 'sansür maskeleme stili', 'canlı kalkan önizlemesi'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', sectionId: 'privacy-presence', title: 'Varlık (Çevrimiçi Durum Gizliliği)', description: 'Çevrimiçi durumunuzu kimlerin görebileceğini seçin: Herkes, Yalnızca Arkadaşlar veya Kimse.', keywords: ['varlık', 'presence', 'çevrimiçi durumumu kim görebilir', 'durum'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', sectionId: 'privacy-messages', title: 'Direkt Mesaj Gizliliği, Okundu & Yazıyor & Aktivite', description: 'DM gizliliği, okundu bildirimleri, yazıyor göstergesi ve oyun/müzik aktivite görünürlüğü.', keywords: ['direkt mesaj gizliliği', 'okundu bildirimleri', 'yazıyor göstergesi', 'oyun & müzik aktivitemi göster'] },
    { tabId: 'privacy', tabLabel: 'Gizlilik & Güvenlik', tabIcon: 'globe-lock', sectionId: 'privacy-media', title: 'Medya & Bağlantı Önizlemeleri', description: 'Medyayı otomatik indir, SSRF korumalı bağlantı önizlemeleri ve bildirim önizlemesi.', keywords: ['medyayı otomatik indir', 'bağlantı önizlemeleri', 'bildirim önizlemesi'] },

    // Messaging Permissions
    { tabId: 'messaging-permissions', tabLabel: 'Mesajlaşma İzinleri', tabIcon: 'chat', sectionId: 'mp-content', title: 'İçerik Filtreleri & Yaş Sınırlı DM Komutları', description: 'Arkadaşlardan gelen DM, başkalarından gelen DM ve sunucu kanalları için görünürlük/engelleme ve komut filtreleri.', keywords: ['içerik filtreleri', 'dm filtre', 'sunucu kanalları', 'yaş sınırlı', 'uygulama komutları'] },
    { tabId: 'messaging-permissions', tabLabel: 'Mesajlaşma İzinleri', tabIcon: 'chat', sectionId: 'mp-spam', title: 'Spam Filtreleri', description: 'Tüm spam içeriklerini, arkadaş olmayanlardan gelenleri filtreleme veya kapatma.', keywords: ['spam filtreleri', 'tüm spam', 'arkadaş olmayan', 'istenmeyen mesaj'] },
    { tabId: 'messaging-permissions', tabLabel: 'Mesajlaşma İzinleri', tabIcon: 'chat', sectionId: 'mp-dm', title: 'Direkt Mesajlar & Mesaj İstekleri', description: 'Sunucu bazlı Direkt Mesajlar ve mesaj istekleri izinleri.', keywords: ['direkt mesajlar', 'mesaj istekleri', 'sunucu kapsamı', 'dm izinleri'] },
    { tabId: 'messaging-permissions', tabLabel: 'Mesajlaşma İzinleri', tabIcon: 'chat', sectionId: 'mp-friends', title: 'Arkadaşlık İsteği İzinleri', description: 'Herkes, arkadaşların arkadaşları, sunucu üyeleri ve kişiselleştirilmiş mesaj seçenekleri.', keywords: ['arkadaşlık istekleri', 'herkes', 'arkadaşların arkadaşları', 'sunucu üyeleri', 'kişiselleştirilmiş mesajlar'] },
    { tabId: 'messaging-permissions', tabLabel: 'Mesajlaşma İzinleri', tabIcon: 'chat', sectionId: 'mp-games', title: 'Bağlı Oyunlarda Mesajlaşma', description: 'Oyun içi arkadaş DM/davetleri ve aynı oyunu oynayanlardan DM filtreleme.', keywords: ['bağlı oyunlar', 'oyun içi dm', 'sadece oyunu oynayan', 'oyun daveti'] },
    { tabId: 'messaging-permissions', tabLabel: 'Mesajlaşma İzinleri', tabIcon: 'chat', sectionId: 'mp-blocked', title: 'Yoksay ve Engelle Listesi', description: 'Engellenmiş ve yok sayılmış kullanıcıları yönetin veya engeli kaldırın.', keywords: ['yoksay', 'engelle', 'engelli kullanıcılar', 'yok saymayı kaldır'] },

    // Streamer Mode
    { tabId: 'streamer', tabLabel: 'Yayıncı Modu', tabIcon: 'broadcast', title: 'Yayıncı Modu & Ekran Paylaşımı Otomasyonu', description: 'Ekran paylaşımında otomatik başlat/kapat, gizlilik profilleri, canlı önizleme ve sansür stili.', keywords: ['yayıncı modu', 'streamer', 'sansür stili', 'bulanıklaştırma', 'canlı önizleme', 'ses katılımcıları', 'medya'] },

    // Audio / Video
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', sectionId: 'av-voice', title: 'Mikrofon, Hoparlör, Giriş Profili & Hassasiyet', description: 'Ses İzolasyonu, Stüdyo ve Özel profilleri, otomatik/manuel giriş hassasiyeti, bas-konuş ve mikrofon testi.', keywords: ['mikrofon', 'hoparlör', 'giriş profili', 'ses izolasyonu', 'stüdyo', 'özel', 'giriş duyarlılığı', 'bas-konuş', 'mikrofon testi'] },
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', sectionId: 'av-voice', title: 'Yapay Zeka Gürültü Bastırma, AEC & AGC', description: 'DeepFilterNet3 / RNNoise AI gürültü bastırma, yankı iptali (AEC) ve otomatik ses seviyesi (AGC).', keywords: ['gürültü bastırma', 'rnnoise', 'deepfilternet', 'aec', 'yankı iptali', 'agc', 'otomatik ses seviyesi'] },
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', sectionId: 'av-camera', title: 'Kamera, Kalite, Aynalama & Önizleme', description: 'Kamera seçimi, uyarlanabilir kalite profilleri, yatay aynalama ve canlı kamera testi.', keywords: ['kamera', 'kamera kalitesi', 'aynala', 'önizleme', 'webcam'] },
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', sectionId: 'av-stream', title: 'Varsayılan Yayın Kalitesi', description: 'Ekran paylaşımı çözünürlük ve FPS seçimi (Kaynak/1080p/720p, 30/60 FPS).', keywords: ['yayın', 'ekran paylaşımı', 'varsayılan yayın kalitesi', '1080p', '60 fps'] },
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', sectionId: 'av-sounds', title: 'Ses Efektleri & Efekt Test Düğmeleri', description: 'Katıl, Ayrıl, Taşın, Sustur, Aç, Sağırlaş, Duy, Yayın Başla/Durdur ve Mesaj ses efektlerini test edin.', keywords: ['ses efektleri', 'efekt test', 'katıl', 'ayrıl', 'taşın', 'sustur', 'sağırlaş', 'yayın başla'] },
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', sectionId: 'av-soundboard', title: 'Ses Paneli & Kanal Giriş Sesleri', description: 'Gelen ses paneli ses seviyesi, sunucu seçici ve kanal giriş sesi (Yok dahil).', keywords: ['ses paneli', 'soundboard', 'kanal giriş sesi', 'giriş sesi'] },
    { tabId: 'audio-video', tabLabel: 'Ses & Görüntü', tabIcon: 'mic', sectionId: 'av-advanced', title: 'Gelişmiş Ses & Ayarları Sıfırla', description: 'Zayıflatma, donanım hızlandırma, tanılama, ses alt sistemi ve tüm ses/görüntü ayarlarını sıfırlama.', keywords: ['gelişmiş', 'zayıflatma', 'donanım hızlandırma', 'sıfırla', 'hata bulma'] },

    // Keybinds
    { tabId: 'keybinds', tabLabel: 'Tuş Atamaları', tabIcon: 'key', sectionId: 'kb-global', title: 'Global Ses Kısayolları', description: 'Mikrofonu Sustur / Aç, Sağırlaştır / Aç ve Bas-Konuş (Push-to-Talk) global kısayolları.', keywords: ['global', 'sustur', 'sağırlaştır', 'bas-konuş', 'ptt', 'tuş atama'] },
    { tabId: 'keybinds', tabLabel: 'Tuş Atamaları', tabIcon: 'key', sectionId: 'kb-custom', title: 'Özel Tuş Atamaları (+ Bir Tuş Ata)', description: 'Kendi eylem ve tuş kombinasyonlarınızı ekleyin, açıp kapatın veya silin.', keywords: ['özel tuş atamaları', 'bir tuş ata', 'kısayol ekle', 'kombinasyon'] },
    { tabId: 'keybinds', tabLabel: 'Tuş Atamaları', tabIcon: 'key', sectionId: 'kb-defaults', title: 'Varsayılan Klavye Kısayolları Rehberi', description: 'Genel, Mesajlar, Gezinme, Sohbet ve Ses & Görüntü için yerleşik uygulama kısayolları.', keywords: ['varsayılan kısayollar', 'genel', 'mesajlar', 'gezinme', 'sohbet', 'klavye'] },

    // Notifications
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', sectionId: 'notif-overview', title: 'Genel Görünüm & Masaüstü Bildirimleri', description: 'Bildirim önizlemesi, masaüstü bildirimleri, @mention filtresi, DND susturma, görev çubuğu yanıp sönme, yayın, arkadaş ve tepki bildirimleri.', keywords: ['genel görünüm', 'masaüstü bildirim', 'önizleme', 'mention', 'dnd', 'görev çubuğu', 'yayın başlangıcı', 'çevrimiçi arkadaşlar', 'etkinlikler', 'tepki'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', sectionId: 'notif-sounds', title: 'Bildirim Sesleri & Tonları', description: 'Tüm sesleri kapatma, ana bildirim sesi, seviye, okunan kanal mesajı, gelen çaldırma ve tek tek Dinle testleri.', keywords: ['sesler', 'ana bildirim sesi', 'ses seviyesi', 'dinle', 'okunan kanal', 'çaldırma sesi', 'tüm bildirim seslerini kapat'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', sectionId: 'notif-badges', title: 'Okunmamış Mesaj Rozetleri', description: 'Sunucu, kanal ve uygulama simgesi üzerindeki okunmamış mesaj sayısı rozetleri.', keywords: ['rozetler', 'okunmamış mesaj rozeti', 'sayaç', 'badge'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', sectionId: 'notif-email', title: 'E-posta Bildirim Tercihleri', description: 'Kaçırılan mesaj özetleri, güvenlik uyarıları ve ürün güncellemeleri.', keywords: ['e-posta', 'email', 'özet', 'güvenlik uyarıları'] },
    { tabId: 'notifications', tabLabel: 'Bildirimler', tabIcon: 'bell', sectionId: 'notif-advanced', title: 'Gelişmiş Bildirimler & Örnek Bildirim', description: 'Bekleme süresi, alt başlık yanıtları ve Örnek Bildirim Gönder testi.', keywords: ['gelişmiş', 'örnek bildirim gönder', 'bekleme süresi', 'thread'] },

    // Windows, Security, Developer, About
    { tabId: 'windows', tabLabel: 'Windows Ayarları', tabIcon: 'settings', title: 'Windows ile Otomatik Başlat & Sistem Tepsisi', description: 'Bilgisayar açılışında başlatma ve kapatınca sistem tepsisine küçültme.', keywords: ['windows', 'otomatik başlat', 'autostart', 'tepsi', 'tray'] },
    { tabId: 'security', tabLabel: 'Güvenlik', tabIcon: 'shield', title: 'Parola, Kurtarma Kodu, Aktif Oturumlar & Yedekleme', description: 'Parola değiştirme, sızıntı kontrolü, kurtarma kodu, bağlı cihazlar, dışa/içe aktarma ve veri temizleme.', keywords: ['parola', 'kurtarma kodu', 'sızıntı', 'oturumlar', 'cihazlar', 'güvenilir alan adları', 'dışa aktar', 'içe aktar'] },
    { tabId: 'developer', tabLabel: 'Geliştirici', tabIcon: 'terminal', title: 'Geliştirici Modu & Bot Yönetimi', description: 'Geliştirici modu, bot oluşturma, token ve entegrasyon yönetimi.', keywords: ['geliştirici', 'bot', 'token', 'api', 'id kopyala'] },
    { tabId: 'about', tabLabel: 'Hakkında', tabIcon: 'info', title: 'LD Chat Sürümü, Güncellemeler & Lisans', description: 'Uygulama sürümü, tek tıkla güncelleme ve açık kaynak lisans bilgileri.', keywords: ['hakkında', 'sürüm', 'güncelleme', 'lisans'] },
  ];

  let searchQuery = $state('');
  let activeSectionId = $state<string | null>(null);
  let contentEl = $state<HTMLDivElement | null>(null);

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
    { label: 'Tercihler', ids: ['appearance', 'privacy', 'messaging-permissions', 'streamer', 'audio-video', 'keybinds', 'notifications'] },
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

  async function scrollToSection(sectionId: string) {
    activeSectionId = sectionId;
    await tick();
    const target = contentEl?.querySelector(`#${CSS.escape(sectionId)}`) as HTMLElement | null;
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function selectTab(tabId: string) {
    searchQuery = '';
    const subs = TAB_SUBSECTIONS[tabId];
    activeSectionId = subs?.[0]?.id ?? null;
    uiStore.setSettingsTab(tabId);
    if (contentEl) contentEl.scrollTop = 0;
  }

  async function jumpToSetting(tabId: string, sectionId?: string) {
    uiStore.setSettingsTab(tabId);
    searchQuery = '';
    if (sectionId) {
      await tick();
      await scrollToSection(sectionId);
    } else {
      activeSectionId = TAB_SUBSECTIONS[tabId]?.[0]?.id ?? null;
      if (contentEl) contentEl.scrollTop = 0;
    }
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
            {@const isActiveTab = !searchQuery && ui.settingsTab === tab.id}
            {@const subs = TAB_SUBSECTIONS[tab.id]}
            <button
              type="button"
              class="veil-settings-nav-item"
              class:active={isActiveTab}
              class:dimmed={searchQuery.trim() && !hasMatches}
              aria-current={isActiveTab ? 'page' : undefined}
              onclick={() => selectTab(tab.id)}
            >
              <span class="veil-settings-nav-icon" aria-hidden="true"><Icon name={tab.icon} size={17} /></span>
              <span class="veil-settings-nav-label">{tab.label}</span>
              {#if searchQuery.trim() && matchCount > 0}
                <span class="veil-nav-match-pill">{matchCount}</span>
              {/if}
            </button>

            {#if isActiveTab && subs && subs.length > 0}
              <div class="veil-settings-subnav" role="group" aria-label="{tab.label} alt bölümleri">
                {#each subs as sub (sub.id)}
                  <button
                    type="button"
                    class="veil-settings-subnav-item"
                    class:active={activeSectionId === sub.id}
                    onclick={() => void scrollToSection(sub.id)}
                  >
                    <span class="veil-subnav-dot" aria-hidden="true"></span>
                    <span>{sub.label}</span>
                  </button>
                {/each}
              </div>
            {/if}
          {/each}
        {/each}
      </nav>

      <div class="veil-settings-content" bind:this={contentEl} tabindex="-1">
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
                {#each deepSearchResults as res (res.tabId + res.title)}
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
                      onclick={() => void jumpToSetting(res.tabId, res.sectionId)}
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
        {:else if ui.settingsTab === 'appearance'}
          <AppearanceSettings />
        {:else if ui.settingsTab === 'privacy'}
          <PrivacySettings />
        {:else if ui.settingsTab === 'messaging-permissions'}
          <MessagingPermissionsSettings />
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
    max-width: 1020px;
    height: min(760px, 88dvh);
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
    width: 32px;
    height: 32px;
    border-radius: var(--radius-full);
    border: 1px solid var(--veil-border-subtle);
    background: var(--veil-bg-elevated);
    color: var(--veil-text-secondary);
  }
  .veil-settings-close-btn:hover {
    color: var(--veil-text-primary);
    border-color: var(--veil-border-default);
  }
  .veil-settings-nav-item {
    height: 36px;
    padding: 0 var(--space-3);
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    border: none;
    background: transparent;
    border-radius: var(--radius-md);
    cursor: pointer;
    font-size: var(--text-sm);
    font-weight: 500;
    font-family: var(--font-sans);
    color: var(--veil-text-secondary);
    transition: background var(--t-fast), color var(--t-fast);
    margin-bottom: 2px;
    position: relative;
    text-align: left;
  }
  .veil-settings-nav-item:hover {
    background: var(--veil-bg-elevated);
    color: var(--veil-text-primary);
  }
  .veil-settings-nav-item.active {
    background: var(--veil-brand-subtle);
    color: var(--veil-text-primary);
    font-weight: 600;
  }
  .veil-settings-nav-item.dimmed {
    opacity: 0.45;
  }
  .veil-settings-subnav {
    display: flex;
    flex-direction: column;
    gap: 1px;
    margin: 2px 0 6px 14px;
    padding-left: 10px;
    border-left: 1px solid var(--veil-border-subtle);
  }
  .veil-settings-subnav-item {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    padding: 5px 8px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--veil-text-muted);
    font-size: 12px;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: background var(--t-fast), color var(--t-fast);
  }
  .veil-settings-subnav-item:hover {
    background: rgba(255, 255, 255, 0.04);
    color: var(--veil-text-primary);
  }
  .veil-settings-subnav-item.active {
    color: var(--veil-brand);
    background: color-mix(in srgb, var(--veil-brand) 10%, transparent);
    font-weight: 600;
  }
  .veil-subnav-dot {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.7;
    flex-shrink: 0;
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
    width: 24px;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    transition: background var(--t-fast), color var(--t-fast);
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
    padding-top: var(--space-3);
    padding-bottom: var(--space-1);
    font-size: 10.5px;
    letter-spacing: 0.08em;
  }
  .veil-settings-section-label:first-child { padding-top: 0; }

  .veil-settings-search {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: 0 var(--space-3);
    margin-bottom: var(--space-2);
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-md);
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
    padding: 7px 0;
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
    background: var(--veil-bg-elevated);
    border: 1px solid var(--veil-border-subtle);
    border-radius: var(--radius-lg);
    transition: all 0.15s ease;
  }

  .veil-search-result-card:hover {
    border-color: var(--veil-brand);
    background: var(--veil-bg-surface);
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
