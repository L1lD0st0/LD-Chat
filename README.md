<div align="center">
  <img src="static/brand/ldchat-128.png" alt="LD Chat Logo" width="108" height="108" />

  # LD Chat

  <p>
    <strong>Gizlilik Öncelikli, Yüksek Performanslı, Açık Kaynaklı Masaüstü İletişim Platformu</strong><br />
    <strong>Privacy-First, High-Performance Open-Source Desktop Communication Platform</strong>
  </p>

  <p>
    <a href="https://github.com/L1lD0st0/LD-Chat/releases/tag/v1.0.12"><img src="https://img.shields.io/badge/release-v1.0.12-10b981?style=flat-square&logo=github" alt="Release v1.0.12" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-10b981?style=flat-square" alt="License AGPL-3.0-or-later" /></a>
    <a href="https://v2.tauri.app"><img src="https://img.shields.io/badge/Tauri-v2-f97316?style=flat-square&logo=tauri" alt="Tauri v2" /></a>
    <a href="https://www.rust-lang.org"><img src="https://img.shields.io/badge/Rust-stable-dea584?style=flat-square&logo=rust" alt="Rust" /></a>
    <a href="https://svelte.dev"><img src="https://img.shields.io/badge/Svelte-5-ff3e00?style=flat-square&logo=svelte" alt="Svelte 5" /></a>
    <a href="https://github.com/MrSpy00/veilanon"><img src="https://img.shields.io/badge/based%20on-veilanon-6366f1?style=flat-square&logo=github" alt="Based on veilanon" /></a>
  </p>

  <p>
    <a href="#turkce"><strong>Türkçe</strong></a>
    &nbsp;&nbsp;•&nbsp;&nbsp;
    <a href="#english"><strong>English</strong></a>
    &nbsp;&nbsp;•&nbsp;&nbsp;
    <a href="https://ttmadethat.shop/ldchat/"><strong>Web Sitesi</strong></a>
    &nbsp;&nbsp;•&nbsp;&nbsp;
    <a href="https://github.com/L1lD0st0/LD-Chat/releases"><strong>Releases</strong></a>
  </p>
</div>

---

<a id="turkce"></a>
## 🇹🇷 Türkçe

### ⚡ Genel Bakış

**LD Chat**, **Tauri 2**, **Rust** ve **Svelte 5 / SvelteKit** üzerine inşa edilmiş; modern masaüstü iletişim deneyimini uçtan uca şifreli güvenlik mimarisiyle birleştiren açık kaynaklı bir istemcidir.

- **Sıfır-Bilgi (Zero-Knowledge) Kriptografi:** Birebir sohbetlerde **Double Ratchet**, sunucu kanallarında **OpenMLS (RFC 9420)** ile iletim öncesinde cihazda şifreleme.
- **Kör Zarf Yönlendirme:** Kontrol düzlemi ve sunucular yalnızca opak şifreli zarfları taşır; mesaj içeriklerine veya anahtarlara erişemez.
- **Yerel Güvenlik:** Yerel SQLite veritabanı ve kimlik anahtarları **AES-256-GCM** + **Argon2id** anahtar türetimiyle korunur.
- **Açık Kaynak Fork:** **[MrSpy00/veilanon](https://github.com/MrSpy00/veilanon)** (`Copyright (C) 2026 aegisSoft`) temel alınarak **L1lD0st0** tarafından geliştirilmektedir.

---

### 🚀 LD Chat v1.0.12 Öne Çıkan Yenilikler
- **Saf OLED Siyah Konuşma Sahnesi & Profil Gradyanlı Katılımcı Kartları (`VideoCall.svelte`, `ParticipantTile.svelte`, `ChatView.svelte`)**: Tüm 10 temada (açık temalar dahil) ses kanalları ve DM arama sahneleri `#000000` OLED siyahına alındı; dock ve üst bar yüksek kontrastlı koyu cam/slate stil ile ayrıştırıldı. Kamerası kapalı kartlara kullanıcının seçtiği profil gradyanı (`profileGradients.ts`) veya `#131720` varsayılan yüzey uygulandı; açık tonlu gradyanlarda dahi isim rozeti ve konuşma/sessiz simgeleri yüksek okunurlukla korundu.
- **16:9 Katılımcı Kartı & Birlikte İzle Sahne Düzeltmesi (`ParticipantGrid.svelte`, `WatchTogether.svelte`)**: Tekli katılımcı kartı, filmstrip şeridi ve Birlikte İzle video/iframe alanı container-tabanlı yükseklik öncelikli `16:9` oranıyla orantılı ölçeklendi; dikeyde dar DM aramalarında yatay ezilme giderildi.
- **İnce & Net Discord Tarzı Üye Listesi Tipografisi (`MemberList.svelte`)**: Üye isimleri `'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif` fontu, `14.5px` boyut ve `font-weight: 400` (`-webkit-font-smoothing: antialiased`) ile keskinleştirildi.

### 📦 LD Chat v1.0.11 Öne Çıkan Yenilikler
- **Daha Belirgin İnce Sol Ayırıcı (`app.css`)**: Sunucu şeridi ile kanal listesi arasındaki `1px` dikey ayırıcı tüm 10 temada net görünecek `--veil-rail-divider` token'ına geçirildi (koyu temalarda `rgba(255, 255, 255, 0.09)`, OLED `0.11`, açık temalarda `rgba(15, 23, 42, 0.11)`) ve altta `BottomUserBar` üstünde temiz sonlanır.
- **`@everyone` Gizli Kanallar İçin Discord Tarzı Kilit Rozeti (`ChannelList.svelte`, `permissions.ts`)**: `isChannelPrivate` kontrolü güçlendirildi; `@everyone` rolünün `view_channel` / `read_messages` izni reddedildiğinde metin, duyuru ve ses kanalı ikonlarının sağ üst köşesinde arka plan kesimli kompakt kilit rozeti sayfa yenilemeden anında güncellenir.

### 📦 LD Chat v1.0.10 Öne Çıkan Yenilikler
- **Discord Tipografisinde Sade Üye Listesi (`MemberList.svelte`)**: Rol kategori başlıkları (`12px`, `font-weight: 500`, doğal yazım) nötr `var(--veil-text-muted)` rengine geçirildi; üye adları rol rengini korurken `font-weight: 500` ile sadeleştirildi ve çevrimdışı tonu tüm 10 temaya uyarlandı.
- **Esnek DM Arama Sahnesi & Sürüklenebilir Yükseklik Ayırıcı (`ChatView.svelte`, `VideoCall.svelte`, `ParticipantGrid.svelte`)**: DM arama sahnesindeki ezilme/sıkışma hataları giderildi, arka plan/kontrol yüzeyleri tema değişkenlerine bağlandı ve arama ile sohbet arasına `min 220px (%25)` – `max %75` (`sohbet min 180px`, çift tık `%50`, `localStorage` kalıcılık) sınırlı sürüklenebilir ayırıcı eklendi.

### 📦 LD Chat v1.0.9 Öne Çıkan Yenilikler
- **İnce Sol Dikey Ayırıcı & Tema Uyumlu Arkadaşlar Görünümü**: Sunucu şeridi ile kanal listesi arasına alt dock barın hemen üzerinde biten `1px solid var(--veil-border-subtle)` ayırıcı çizgisi geri eklendi; `FriendList.svelte` ve `Home.svelte` içindeki tüm sabit koyu renkler aktif temanın CSS değişkenlerine bağlandı.
- **Tekrarsız, Sadeleştirilmiş 9 Sekmeli Ayarlar**: `SettingsModal.svelte` 3 net gruba (`KULLANICI`, `UYGULAMA`, `SİSTEM`) ve 9 sekmeye sadeleştirildi; mükerrer ayarlar birleştirildi ve ikincil detaylar kapalı açılır kutulara (akordeon) toplandı.

### 📦 LD Chat v1.0.8 Öne Çıkan Yenilikler
- **Discord Tarzı Bütünleşik Sol Blok (10 Tema)**: Tüm 10 uygulama temasında (`app.css`) sunucu şeridi (`--veil-sidebar-bg`) ve kanal listesi (`--veil-channel-bg`) aynı yüzey tonuna eşitlendi; iki sütun arasındaki sert dikey kenarlık kaldırıldı ve `Sidebar.svelte` bildirim rozeti sınırı dinamik token'a bağlandı.
- **Tam Genişlikte Sol Alt Kullanıcı & Ses Dock Barı (`BottomUserBar.svelte`)**: Sol alt profil ve ses bağlantı kartı artık sunucu şeridi + kanal listesinin toplam genişliğine yayılan yuvarlatılmış tek parça bir dock olarak konumlandırıldı; üst satır dinamik esnediği için ses paneli açıldığında dahi listeleri örtmez.

### 📦 LD Chat v1.0.7 Öne Çıkan Yenilikler
- **10 Tam Uyumlu Uygulama Teması (`Görünüm` Sekmesi)**: `appThemes.ts`, `AppearanceSettings.svelte` ve semantik CSS tema token'ları ile tüm arayüz yüzeylerini uyumlu şekilde dönüştüren 10 tam uygulama teması, canlı önizleme ve sıfır FOUC (`app.html` + `+layout.svelte`) başlangıç desteği.
- **7 Yeni Profil Arka Planı Gradyanı (Toplam 27)**: `profileGradients.ts` içine eklenen `volcanic-ash`, `glacier-tulip`, `deep-emerald-steel`, `nordic-fog`, `copper-night`, `lemon-blossom` ve `night-violet` gradyanları.

### 📦 LD Chat v1.0.6 Öne Çıkan Yenilikler

- **20 Hazır Gradyan Profil Arka Planı & Otomatik Kontrast:** Profil ayarlarına canlı önizlemeli 20 açık/koyu gradyan arka plan seçici (`Varsayılan` dahil) eklendi; açık tonlu gradyanlarda profil kartı metinleri, çerçeveler ve rozetler otomatik yüksek kontrastlı koyu tonlara geçer.
- **Discord Tarzı Yenilenen Ayarlar & Mesajlaşma İzinleri:** Sol menüde alt kırılım gezintisi ve tam arama destekli yeni `Mesajlaşma İzinleri` sekmesi (`İçerik Filtreleri`, `Spam Filtreleri`, `Direkt Mesajlar`, `Arkadaşlık İstekleri`, `Bağlı Oyunlar`, `Yoksay ve Engelle`), `Profil Gizliliği` & `Arama Uçtan Uca Şifreleme (SFrame)`, `Bildirimler` (`Genel Görünüm / Sesler / Rozetler / E-posta / Gelişmiş`), `Ses & Görüntü` (`Giriş Profilleri`, `Ses Paneli`, `Gelişmiş` + sıfırlama), `Tuş Atamaları` (`+ Bir Tuş Ata` + `Varsayılan Kısayollar`) ve `Yayıncı Modu` cilaları eklendi.
- **Profil Banner GIF Oynatma Düzeltmesi:** Profil kartındaki CSS konum çakışması ve `BannerImage.svelte` durağan kare kilidi giderildi; Hesap Ayarları önizlemesi canlı animasyonlu hale getirildi ve kırpma modalında animasyon koruma birincil aksiyon yapıldı.

### 📦 LD Chat v1.0.5 Öne Çıkan Yenilikler

- **Sade Ok İşaretli (Chevron) Katılımcı Şeridi:** Odak/sahne görünümünde metinli "Diğerlerini Gizle / Katılımcıları Göster" ve göz butonları kaldırıldı; yerine katılımcı şeridini açıp kapatan tek ve sade bir ok işareti (`chevron`) yerleştirildi.
- **Kenarsız Gerçek Tam Ekran & Yüzen Kontroller:** Odak/tam ekran modunda `requestFullscreen()` ve kenarsız `fixed inset-0` yerleşimiyle kenar boşlukları kaldırıldı; üst bar ve kontrol tuşları sahnenin üzerinde yüzen katman (`overlay`) olarak konumlandırıldı.
- **1.5 sn Fare Hareketsizliğinde Otomatik Gizlenme:** Tam ekran modunda `1500 ms` hareketsizlikte üst/alt kontrol barları, sahne butonları, ok işareti ve imleç otomatik gizlenir; fare hareketinde anında görünür ve tam ekrandan çıkışta zamanlayıcı güvenle temizlenir.

### 📦 LD Chat v1.0.4 Öne Çıkan Yenilikler

- **Ses Girişi Reaktif Döngü & UI Donma Düzeltmesi:** `FloatingVideoPiP.svelte` içindeki `trackRev += 1` okumalı `$effect` döngüsü (`effect_update_depth_exceeded`) kaldırılarak ses kanalına katılımda arayüzün kilitlenmesi ve spinner'ın takılı kalması tamamen giderildi.
- **Ses Çıkışında `isLocal` Çökmesi & Teardown Koruması:** `ParticipantGrid.svelte` ve `VideoCall.svelte` içinde ses kanalından çıkarken `stageTiles` boşalırken tetiklenen `Cannot read properties of undefined/null (reading 'isLocal')` hatası `soloTile` / `focusedTile?.participant` güvenli kontrolleriyle çözüldü.
- **Unmount `derived_inert`, Kanal Geçiş Spinner'ı & Üye Listesi CSS:** `MemberList.svelte` ve `ChannelList.svelte` unmount sonrası `listen()`/`setTimeout` kaynaklı `derived_inert` uyarıları durduruldu; kanal geçişi sırasında spinner'ın erken sıfırlanması düzeltildi, `VideoCall.svelte` co-viewing `$effect`'ine `untrack` koruması eklendi ve `MemberList.svelte` sağ kenar taşma sorunu (`min-width: 0` / `overflow-x: hidden`) giderildi.

### 📦 LD Chat v1.0.3 Öne Çıkan Yenilikler

- **Ses Bağlantısı, "Bağlanıyor" Spinner'ı & UI Tıklanmama Düzeltmeleri:** `r.connect()`, `ensureRoomE2ee()` ve mikrofon açılışı süre sınırlarına bağlandı, `r.startAudio()` non-blocking yapıldı; `ChannelList` içindeki `joiningChannelId` spinner'ı için güvenlik zamanlayıcısı ve otomatik temizleme eklendi. Kanal/üye sürükleme eşiği `10px` yapılarak yanlışlıkla tıklama yutulması giderildi, tam ekran ses popover arka planı ve kenar çubuğu pointer capture takılmaları koruma altına alındı.
- **Erken Oda Olayları, PiP & Uzak Kamera Senkronizasyonu:** `room` referansı `r.connect()` öncesinde bağlanarak ilk katılımcı/track olaylarının yutulması önlendi; `FloatingVideoPiP` bağlantı hazır olur olmaz oda olaylarına abone olacak şekilde güncellendi; `ParticipantTile` video abonelik denemesi 3 aşamalı backoff ile güçlendirildi ve `latencyProbe` çakışma koruması eklendi.
- **`isDeafened`, `speak` & İzin Tutarlılığı:** `ParticipantInfo.isDeafened` alanı `voice_presence` üzerinden senkronize edildi, `remoteVoiceUsers` sağ tık menüsüne kanal ID'si bağlanarak "Taşı" aksiyonu düzeltildi, sunucu değiştirince aktif ses kanalındaki `speak` kısıtının yanlışlıkla sıfırlanması önlendi ve bot E2EE bypass ön eki (`bot-` / `bot:`) uyumlu hale getirildi.
- **Uyarlanabilir Kamera Profilleri & Rich Presence İyileştirmeleri:** Kamera kalite profilleri (`auto`/`high`/`balanced`/`low`) ve Rich Presence (yerel aktivite görünürlüğü, canlı oynama süresi, kapak görseli ve SMTC zaman damgası titremesini önleyen imzalama + yeni çevrimiçi eşlere anında yayın) tamamlandı.

### 📦 LD Chat v1.0.2 Öne Çıkan Yenilikler

- **Ses Bağlantısı ve Kamera Katılımcı Senkronizasyonu:** Ses kanalına bağlandıktan sonra kanal listesinde "Bağlanıyor" durumunun takılı kalması düzeltildi; oda bağlantı durumu ve uzaktan kamera/yayın katılımcı track olayları (`TrackPublished`, `TrackUnpublished`, `ParticipantMetadataChanged`) gerçek zamanlı senkronize edildi.
- **Uyarlanabilir Kamera Kalitesi Ön Ayarları:** Ağ ve cihaz durumuna göre otomatik (`auto`), yüksek (`high`), dengeli (`balanced`) ve düşük bant genişliği (`low`) kamera kalite profilleri eklendi.
- **Rich Presence Aktivite Görünürlüğü ve Süre Sayacı:** Yerel kullanıcının kendi oynadığı oyun/aktivite durumu anında üye listesinde ve profilde görünür hale getirildi, canlı oynama süresi sayacı (`dk/sa` ve profil zamanlayıcısı) ve tıklandığında Steam/iTunes kapak görseli çekme desteği eklendi.

### 📦 LD Chat v1.0.1 Öne Çıkan Yenilikler

- **5 Adımlı Discord İzin Motoru & Rol Hiyerarşisi:** Sunucu sahibi/Admin bypass, `@everyone`, rol ve üye overwrite öncelik sırası tüm Rust, Svelte ve `livekit-token` Edge Function katmanlarında birleştirildi; rol pozisyon hiyerarşisi ve kategori izin devri/senkronizasyonu eklendi.
- **Gizli Kanallar & Ses Moderasyonu:** Özel metin/ses kanallarında kilit rozeti, `connect_voice` / `speak` kapıları, ses kanalları arası sürükle-bırak üye taşıma ve sağ-tık menüsü (`Sunucuda Sustur`, `Sağırlaştır`, `Taşı`, `Bağlantıyı Kes`).
- **Yüzen Video Penceresi (`In-App PiP`) & Kamera Netliği:** Ses kanalından metin/DM görünümüne geçildiğinde sürüklenebilir, 4 köşeye yapışan mini video penceresi; kamera yayınlarında `720p / 1.2 Mbps` çözünürlük ve simulcast kapalı net aktarım.
- **Anlık Birlikte İzle & Katman/Performans İyileştirmeleri:** `sessionId` + `revision` + gecikme kompanzasyonu ile anlık açılış/kapanış ve senkronizasyon, `Soundboard` popover `z-index` düzeltmesi ve N+1 izin sorgu yükünün giderilmesi.

### 📦 LD Chat v1.0.0 Temel Yenilikler

- **Global Tuş Atamaları (Oyun İçi & Arka Plan):** Ayarlar altındaki **Tuş Atamaları** sekmesinden *Mikrofonu Sustur/Aç*, *Sağırlaştır/Aç* ve basılı tutarak çalışan *Bas-Konuş (Push-to-Talk)* kısayolları atayın (`Ctrl+Shift+M`, `F9`, `Alt+D` vb.).
- **Windows ile Otomatik Başlat & Hafifletilmiş Paket:** **Windows Ayarları** altında gerçek `HKCU\...\Run` kayıt defteri entegrasyonu ve sistem tepsisine küçültme tercihi; ~21 MB gereksiz statik yük ve 9.700+ satır ölü kod temizliğiyle çok daha küçük ve hızlı kurulum paketi.

- **Birlikte İzle (Watch Together) & Yan Yana Mod:** YouTube, Twitch, HLS (`.m3u8`) ve doğrudan video bağlantıları için iki taraflı oynat/duraklat/sar kontrolü, açılır hız ve kalite seçici, geç katılanlar için otomatik senkron (`WATCH_SYNC_REQUEST`), host ayrıldığında kesintisiz devir ve ekran paylaşımıyla aynı anda bölünmüş **Yan Yana (Split View)** sahnesi.
- **Bağımsız Ekran Paylaşımı Ses Kontrolü:** Ekran paylaşımı kartlarına sağ tıklandığında açılan menü üzerinden mikrofon sesinden tamamen bağımsız `%0 – %200` yayın sesi ayarı ve tek tıkla susturma rozeti.
- **Özel Ses Motoru (`soundEngine`):** `AudioBuffer` önbelleği ve çıkış cihazı yönlendirmesiyle 13 özel `.mp3` ses efekti (susturma, sağırlaştırma, odaya katılma/ayrılma, kanal geçişi, ekran paylaşımı başlatma/durdurma, bildirim ve döngülü gelen/giden arama zil sesleri).
- **Modern Arayüz & Ergonomi:** Sürüklenerek boyutlandırılabilen sol kanal ve sağ üye panelleri, tam yükseklikte hizalı sunucu afişleri (banner), metin ve ses kanallarında varsayılan açık üye listesi, kompakt dairesel karakter sayacı, tutarlı SVG ikon seti ve yenilenen DM profil paneli.
- **Doğal Türkçe Hata Katmanı & Kararlılık:** Teknik hata kodlarını anlaşılır Türkçe uyarılarla sunan merkezi katman, temiz LiveKit oda/dinleyici sonlandırma ve çoklu kullanıcı güvenilirlik iyileştirmeleri.

---

### ✨ Özellik Matrisi

#### 🔒 Kriptografi & Gizlilik Motoru
- **1:1 DM (Double Ratchet):** `HKDF-SHA256` tabanlı anahtar zinciri ile her mesajda iletim gizliliği (PFS) ve oturum kurtarma (PCS).
- **Sunucu Kanalları (MLS RFC 9420):** Ağaç tabanlı grup anahtar uzlaşması, `KeyPackage` ve otomatik `Welcome` eşleştirmesi.
- **Yerel Kasa (SQLite + AES-256-GCM + Argon2id):** Uygulama katmanında AES-256-GCM ile şifrelenen yerel SQLite veritabanı, Argon2id anahtar türetimi ve işletim sistemi anahtarlık (OS keyring) desteği.
- **Şifreli Dosya Kasası (ChaCha20-Poly1305):** Yükleme öncesi istemci tarafında `ChaCha20-Poly1305` ile şifrelenen medya ve dosya ekleri.

#### 🎙️ Ses, Video, Ekran Paylaşımı & Birlikte İzle
- **LiveKit SFU & Medya E2EE:** Düşük gecikmeli HD ses, kamera, `720p / 1080p / Kaynak (Source)` çözünürlükte `30/60 FPS` ekran paylaşımı ve istemci tarafı WebRTC SFrame Medya E2EE (bot yayınları hariç).
- **Bağımsız Yayın Sesi:** `Track.Source.ScreenShareAudio` için `GainNode` tabanlı `%0 – %200` ses artırma ve ayrı susturma.
- **Split View & Odak Sahnesi:** Birlikte İzle ve aktif ekran paylaşımını oynatmayı kesmeden Yan Yana / Tek Ekran modlarında yönetme.

#### 💬 Sosyal & Topluluk Deneyimi
- **Roller & İzinler:** Sunucu sahibi, yönetici ve kanal bazlı ince ayarlı yetki denetimi.
- **Satır İçi Düzenleme & Zengin Medya:** Anlık mesaj düzenleme, tepkiler, yanıtlar, GIF/ses tahtası ve özelleştirilebilir tema/arka plan.
- **Sürüklenebilir Masaüstü Düzeni:** Kalıcı genişlik ayarlı kenar panelleri ve sistem tepsisi entegrasyonu.

---

### 🏛️ Mimari Yapı

```text
+-----------------------------------------------------------------------+
|                    Svelte 5 / SvelteKit Arayüzü                       |
|   ChatView · WatchTogether · VideoCall · ChannelList · MemberList     |
+-----------------------------------+-----------------------------------+
                                    | Tauri v2 IPC (invoke / events)
                                    v
+-----------------------------------------------------------------------+
|                       Rust Çekirdek Katmanı                           |
|  Auth & Keys · Double Ratchet · OpenMLS · Vault (SQLite) · Updater    |
+-------------------+-------------------------------+-------------------+
                    |                               |
                    v                               v
+-----------------------------------+ +---------------------------------+
|   Kontrol & Şifreli Depolama      | |     Gerçek Zamanlı Medya        |
|   Supabase (Zarf / Realtime) · R2 | |     LiveKit SFU (WebRTC E2EE)   |
+-----------------------------------+ +---------------------------------+
```

| Belge | Açıklama |
| :--- | :--- |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Genel sistem katmanları, IPC köprüsü ve veri akışı |
| [CRYPTO_DECISIONS.md](docs/CRYPTO_DECISIONS.md) | Double Ratchet, OpenMLS ve yerel anahtar türetme kararları |
| [THREAT_MODEL.md](docs/THREAT_MODEL.md) | Tehdit modeli, güven sınırları ve saldırı yüzeyi analizi |
| [DATA_INVENTORY.md](docs/DATA_INVENTORY.md) | Sunucu ve istemcide tutulan şifreli/yerel veri envanteri |
| [PRIVACY_SCOPE.md](docs/PRIVACY_SCOPE.md) | Gizlilik kapsamı, telemetri yokluğu ve ağ çağrısı ilkeleri |
| [SUPABASE_SETUP.md](docs/SUPABASE_SETUP.md) | Self-hosting için Supabase şeması, RLS ve edge kurulumu |
| [BOT_API.md](docs/BOT_API.md) | Sunucu bot entegrasyonu ve slash komut API uçları |
| [ROADMAP.md](docs/ROADMAP.md) | Sürüm yol haritası ve planlanan geliştirmeler |

---

### 🛠️ Kurulum, Geliştirme ve Derleme

#### Gereksinimler
- **Rust:** `stable` toolchain (`edition = "2021"`)
- **Node.js:** `22+` (CI derleme ortamı)
- **Platform SDK'ları:** [Tauri v2 Ön Koşulları](https://v2.tauri.app/start/prerequisites/) (Windows WebView2 & MSVC Build Tools / Linux `libwebkit2gtk-4.1-dev` / macOS Xcode CLT)

> **Windows Kurulum Paketi & Kaynak Kodu:** Hazır Windows kurulum paketini (`.exe`) **[https://ttmadethat.shop/ldchat/](https://ttmadethat.shop/ldchat/)** üzerinden, kaynak kodu arşivlerini ise **[GitHub Releases](https://github.com/L1lD0st0/LD-Chat/releases)** üzerinden indirebilirsiniz (GitHub Releases şu an yalnızca kaynak kodu arşivi içerir).

#### Yerel Geliştirme & Self-Hosting

```bash
# 1. Depoyu klonlayın
git clone https://github.com/L1lD0st0/LD-Chat.git
cd LD-Chat

# 2. Frontend bağımlılıklarını yükleyin
npm install

# 3. Ortam şablonunu kopyalayıp kendi Supabase / LiveKit değerlerinizi girin
cp .env.example .env

# 4. Masaüstü geliştirme modunda başlatın
npm run tauri:dev
```

#### Doğrulama & Üretim Derlemesi

```bash
# Tip ve şablon denetimi (0 hata / 0 uyarı hedefi)
npm run check

# Rust derleme doğrulaması
cargo check --manifest-path src-tauri/Cargo.toml

# Üretim masaüstü paketi oluşturma
npm run tauri:build
```

---

### 📜 Gizlilik Taahhüdü

1. **İçerikler Cihazda Şifrelenir:** Metinler ve ekler ağa çıkmadan önce yerel cihazda şifrelenir.
2. **Sıfır Analitik / Reklam İzleme:** Yerleşik kullanım analitiği veya reklam kimliği içermez; isteğe bağlı Sentry hata raporlaması (`VEILANON_SENTRY_DSN`) yalnızca self-host ortamında açıkça tanımlanırsa etkinleşir.
3. **Kendi Altyapını Kullan (Self-Host):** `.env.example` üzerinden tamamen kendi Supabase ve LiveKit sunucularınızla çalışır.
4. **Yerel Kasa Koruması:** İstemci veritabanı Argon2id + AES-256-GCM ile şifrelenir.
5. **Şeffaf Dış Bağlantılar:** Birlikte İzle (YouTube/Twitch/HLS), GIF araması (Tenor/Giphy) veya isteğe bağlı ses/görüntü araçları yalnızca kullanıcı açıkça başlattığında ilgili dış servise bağlanır.
6. **Denetlenebilir Kaynak Kodu:** Tüm istemci ve Rust çekirdeği açık kaynaklıdır.
7. **Güçlü Lisans Koruması:** AGPLv3 kapsamında yapılan türev geliştirmeler de açık kalır.

---

### ⚖️ Lisans & Atıf (AGPLv3)

- Bu proje **[MrSpy00/veilanon](https://github.com/MrSpy00/veilanon)** (`Copyright (C) 2026 aegisSoft`) temel alınarak **L1lD0st0** tarafından **2026** yılında değiştirilmiş bir sürümdür (fork).
- Projenin tamamı **[GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)](LICENSE)** lisansı altında dağıtılmaktadır.
- Bu yazılım faydalı olması umuduyla ancak **HİÇBİR GARANTİ OLMAKSIZIN ("AS IS")**, ticari elverişlilik veya belirli bir amaca uygunluk zımni garantileri dahil olmaksızın sunulmaktadır. Ayrıntılar için [LICENSE](LICENSE) dosyasına bakın.

---

<a id="english"></a>
## 🇬🇧 English

### ⚡ Overview

**LD Chat** is an open-source desktop communication client built on **Tauri 2**, **Rust**, and **Svelte 5 / SvelteKit**, combining a fast desktop interface with end-to-end encrypted messaging and media.

- **Zero-Knowledge Cryptography:** Client-side encryption before network transit using **Double Ratchet** for 1:1 DMs and **OpenMLS (RFC 9420)** for server channels.
- **Blind Envelope Relaying:** The control plane routes opaque encrypted envelopes without access to plaintext content or keys.
- **Encrypted Local Vault:** Local SQLite storage and key material protected with **AES-256-GCM** and **Argon2id**.
- **Open-Source Fork:** Based on **[MrSpy00/veilanon](https://github.com/MrSpy00/veilanon)** (`Copyright (C) 2026 aegisSoft`), modified and maintained by **L1lD0st0**.

---

### 🚀 LD Chat v1.0.12 Highlights
- **Pure OLED Black Call Stage & Profile-Gradient Participant Cards (`VideoCall.svelte`, `ParticipantTile.svelte`, `ChatView.svelte`)**: Standardized server voice and DM call stages to `#000000` OLED black across all 10 app themes with high-contrast dark-slate dock/header controls; rendered each participant's selected profile gradient (`profileGradients.ts`) or `#131720` fallback on camera-off tiles with high-contrast dark name/status pills even over light gradients.
- **Proportional 16:9 Cards & Watch Together Stage Sizing (`ParticipantGrid.svelte`, `WatchTogether.svelte`)**: Fixed horizontal over-stretching in solo DM split calls and tight stages using container-query `16:9` media/tile boxes (`100cqw`/`100cqh`) and centered Watch Together empty setup layout.
- **Crisp Discord-Style Member Nicknames (`MemberList.svelte`)**: Switched `.veil-member-name` to `'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif`, `14.5px`, `font-weight: 400`, `-webkit-font-smoothing: antialiased`.

### 📦 LD Chat v1.0.11 Highlights
- **Crisper Left Vertical Rail Divider (`app.css`)**: Added `--veil-rail-divider` across all 10 themes (`rgba(255, 255, 255, 0.09)` dark, `0.11` OLED, `rgba(15, 23, 42, 0.11)` light) on `.veil-sidebar` while ending cleanly above `BottomUserBar`.
- **Discord-Style Lock Badge for `@everyone`-Restricted Channels (`ChannelList.svelte`, `permissions.ts`)**: Hardened `isChannelPrivate` `@everyone` `view_channel` / `read_messages` detection and rendered a compact solid padlock overlay with theme-aware background cutout (`--veil-lock-cutout`) on text, announcement, and voice channel icons that reacts immediately on permission updates.

### 📦 LD Chat v1.0.10 Highlights
- **Discord-Style Member List Typography (`MemberList.svelte`)**: Switched role group headings to neutral `var(--veil-text-muted)`, `12px`, `font-weight: 500` without forced uppercase; standardized member usernames to `font-weight: 500` preserving role colors and legible theme-aware offline dimming across all 10 themes.
- **Flexible Theme-Aware DM Call Stage & Draggable Vertical Resizer (`ChatView.svelte`, `VideoCall.svelte`, `ParticipantGrid.svelte`)**: Fixed vertical compression of Watch Together, screen share, and filmstrip tiles inside DM calls, replaced hardcoded dark surfaces with theme CSS tokens, and added a `row-resize` splitter between call and chat (`220px / 25%` min, `75%` max, `180px` min chat guard, double-click `50%` reset, `localStorage` persistence).

### 📦 LD Chat v1.0.9 Highlights
- **Subtle Left Rail Divider & Theme-Reactive Friends View**: Restored a crisp `1px solid var(--veil-border-subtle)` divider between server rail and channel list stopping cleanly above `BottomUserBar`; replaced all hardcoded dark hex surfaces in `FriendList.svelte` and `Home.svelte` with theme CSS variables across all 10 themes.
- **Streamlined 9-Tab Settings Architecture**: Consolidated `SettingsModal.svelte` into 3 clean groups (`KULLANICI`, `UYGULAMA`, `SİSTEM`) and 9 non-redundant tabs with closed-by-default accordions for secondary details.

### 📦 LD Chat v1.0.8 Highlights
- **Discord-Style Seamless Left Block (All 10 Themes)**: Equalized `--veil-sidebar-bg` and `--veil-channel-bg` across all 10 app themes (`app.css`), removed the hard vertical divider between the server rail and channel list, and aligned badge outlines in `Sidebar.svelte`.
- **Full-Width Bottom-Left User & Voice Dock (`BottomUserBar.svelte`)**: Spanned the bottom-left user/voice control dock across the full width of the server rail + channel list (`"bottom-user bottom-user main"`), with automatic `minmax(0, 1fr)` row sizing so scrollable lists are never covered when voice controls expand.

### 📦 LD Chat v1.0.7 Highlights
- **10 Full-App Themes (`Appearance` Tab)**: 10 harmonious end-to-end application themes across all UI surfaces (`appThemes.ts`, `AppearanceSettings.svelte`, semantic CSS tokens) with live preview and zero-FOUC startup initialization (`app.html` + `+layout.svelte`).
- **7 New Profile Background Gradients (27 Total)**: Added `volcanic-ash`, `glacier-tulip`, `deep-emerald-steel`, `nordic-fog`, `copper-night`, `lemon-blossom`, and `night-violet` presets to `profileGradients.ts`.

### 📦 LD Chat v1.0.6 Highlights

- **20 Preset Gradient Profile Backgrounds & Auto-Contrast:** Added a live-preview 20-preset light/dark gradient picker (plus `Default`) in Account Settings; light-tone gradients automatically switch profile card text, badges, borders, and dividers to high-contrast dark tones.
- **Discord-Style Settings Overhaul & Messaging Permissions:** Added sidebar sub-navigation and deep search across all tabs alongside the new `Messaging Permissions` tab (`Content Filters`, `Spam Filters`, `Direct Messages`, `Friend Requests`, `Connected Games`, `Ignored & Blocked`), `Profile Privacy` & `Call E2EE (SFrame)`, expanded `Notifications`, `Voice & Video` input profiles / soundboard / reset controls, custom `+ Add Keybind` + default shortcuts guide, and `Streamer Mode` polish.
- **Animated Profile Banner GIF Fix:** Fixed CSS positioning collision in `UserProfile.svelte` and `BannerImage.svelte` still-frame lock, enabled live animation in Account Settings previews, and promoted "Keep Animation" to the primary crop modal action.

### 📦 LD Chat v1.0.5 Highlights

- **Minimal Chevron Participant Strip Toggle:** Removed text-based "Hide Others / Show Participants" and eye toggle buttons from focused stage views, leaving a single clean Discord-style chevron button centered to expand or collapse the bottom participant strip.
- **Edge-to-Edge True Fullscreen & Floating Overlay Controls:** Switched focused/fullscreen stages to seamless `requestFullscreen()` and edge-to-edge `fixed inset-0` rendering with zero outer margins, floating top/bottom control bars directly over the stage.
- **1.5s Mouse-Idle Auto-Hide:** Control bars, stage overlays, the chevron toggle, and the cursor automatically fade out after `1500 ms` of mouse inactivity in fullscreen, reappear immediately on pointer movement, and clear the idle timer cleanly on fullscreen exit.

### 📦 LD Chat v1.0.4 Highlights

- **Voice Join Reactive Loop & UI Freeze Fix:** Fixed the self-triggering `$effect` loop (`trackRev += 1`, `effect_update_depth_exceeded`) in `FloatingVideoPiP.svelte` that crashed Svelte 5 scheduling and left the voice channel spinner and UI interactions frozen after joining voice.
- **Voice Leave `isLocal` Teardown Crash Fix:** Resolved `Cannot read properties of undefined/null (reading 'isLocal')` in `ParticipantGrid.svelte` and `VideoCall.svelte` using `soloTile` and null-safe `focusedTile?.participant` guards during branch teardown.
- **`derived_inert` Unmount Fixes, Switch Spinner & Member List Overflow:** Prevented post-unmount listener/timer callbacks from firing `derived_inert` warnings in `MemberList.svelte` and `ChannelList.svelte`, fixed premature spinner resets during voice channel switches, guarded `VideoCall.svelte` co-viewing effects with `untrack`, and fixed right-edge clipping/overflow in `MemberList.svelte`.

### 📦 LD Chat v1.0.3 Highlights

- **Voice Connection, Stuck Spinner & UI Click-Block Fixes:** Added bounded timeouts to `r.connect()`, `ensureRoomE2ee()`, and mic setup while making `r.startAudio()` non-blocking; added safety timer and reliable cleanup for `ChannelList` `joiningChannelId` spinner. Raised pointer drag thresholds to `10px` to stop swallowing clicks, guarded full-screen audio popover backdrops on call exit, and added `onlostpointercapture` to sidebar resize handles.
- **Early Room Events, PiP & Remote Video Sync:** Bound `room` prior to `r.connect()` so initial participant and track events are never dropped; updated `FloatingVideoPiP` to re-subscribe once the room connects; added bounded 3-step video subscription retries in `ParticipantTile` and overlap protection in `startLatencyProbe()`.
- **`isDeafened`, `speak` & Permission Consistency:** Populated `ParticipantInfo.isDeafened` from `voice_presence`, passed channel context to `remoteVoiceUsers` context menu for "Move Member", prevented space switches from resetting active voice `speak` restrictions, and aligned bot E2EE bypass prefixes (`bot-` / `bot:`).
- **Adaptive Camera Profiles & Rich Presence Polish:** Complete `auto`/`high`/`balanced`/`low` camera presets alongside Rich Presence local visibility, live playtime counters, Steam/iTunes artwork lookup, SMTC jitter-free signatures, and prompt rebroadcast on peer online events.

### 📦 LD Chat v1.0.2 Highlights

- **Voice Connection & Camera Participant Sync:** Fixed the "Connecting" spinner getting stuck in the channel list after joining voice; room connection state and remote camera/stream track events (`TrackPublished`, `TrackUnpublished`, `ParticipantMetadataChanged`) now synchronize reliably in real time.
- **Adaptive Camera Quality Profiles:** Added camera quality presets (`auto`, `high`, `balanced`, `low`) in Audio & Video settings for smoother video across varying network conditions.
- **Rich Presence Local Visibility, Elapsed Timer & Artwork:** Fixed local user's own playing activity visibility in the member list and profile, added live elapsed playtime indicators, and added Steam/iTunes artwork lookup on click.

### 📦 LD Chat v1.0.1 Highlights

- **5-Step Discord Permission Engine & Role Hierarchy:** Unified Discord-exact permission precedence (`Owner/Admin bypass -> Base roles -> @everyone -> Role overwrites -> Member overwrite`) across Rust, Svelte, and the `livekit-token` Edge Function, plus strict role rank hierarchy and one-click category permission sync.
- **Private Channel Locks & Voice Moderation:** Lock badges for private text/voice channels, `connect_voice` & `speak` enforcement, admin drag-and-drop member move across voice channels, and right-click voice controls (`Server Mute`, `Server Deafen`, `Move`, `Disconnect`).
- **Floating In-App Video PiP & Crisp Camera:** Draggable 4-corner snapping Picture-in-Picture mini player when browsing text/DMs during a call, plus crisp `720p / 1.2 Mbps` camera streaming without simulcast degradation.
- **Instant Watch Together & Layer/Perf Fixes:** `sessionId`- and `revision`-tracked Watch Together with latency compensation and reliable close broadcast, Soundboard popover z-index fix above video controls, and eliminated N+1 permission queries.

### 📦 LD Chat v1.0.0 Highlights

- **Global Keybinds (In-Game & Background):** Assign system-wide shortcuts for *Toggle Mute*, *Toggle Deafen*, and hold-to-talk *Push-to-Talk* (`Ctrl+Shift+M`, `F9`, `Alt+D`, etc.) from the **Keybinds** tab in Settings.
- **Windows Autostart & Leaner Footprint:** Native Windows `HKCU\...\Run` startup toggle + tray minimization in **Windows Settings**, alongside ~21 MB of unused static assets and 9,700+ lines of dead code removed.

- **Watch Together & Split View:** Two-way play/pause/seek sync across YouTube, Twitch, HLS (`.m3u8`), and direct URLs, popover speed/quality selectors, automatic late-joiner sync (`WATCH_SYNC_REQUEST`), deterministic host failover, and seamless **Split View** co-viewing alongside active screen shares.
- **Independent Screen Share Audio Control:** Right-click any screen share tile to adjust stream volume (`0% – 200%`) independently of the sharer's microphone and toggle quick mute badges.
- **Custom Sound Engine (`soundEngine`):** Low-latency `AudioBuffer`-cached playback for 13 bundled `.mp3` cues (mute, deafen, join/leave, channel move, screen share start/stop, notifications, and looping incoming/outgoing call ringtones) with output device routing (`setSinkId`).
- **Desktop Ergonomics & UI Overhaul:** Resizable channel/member sidebars, full-height server banner headers, member list open by default in text & voice channels, compact circular composer counter, consistent SVG icons, and a Discord-style DM profile panel.
- **Reliability & Error Layer:** Humanized error reporting, hardened LiveKit listener/track cleanup, and multi-user stability optimizations.

---

### ✨ Feature Matrix

#### 🔒 Cryptography & Privacy Engine
- **1:1 Direct Messages (Double Ratchet):** Forward secrecy and post-compromise security per message (`HKDF-SHA256`).
- **Server Channels (MLS RFC 9420):** Tree-based group key agreement with `KeyPackage` and `Welcome` handshakes.
- **Local Vault (SQLite + AES-256-GCM + Argon2id):** Local SQLite database with application-layer AES-256-GCM encryption, Argon2id key derivation, and OS keyring integration.
- **Encrypted File Vault (ChaCha20-Poly1305):** File and media attachments encrypted client-side with `ChaCha20-Poly1305` before upload.

#### 🎙️ Voice, Video, Screen Share & Watch Together
- **LiveKit SFU & Media E2EE:** Low-latency voice, camera, `720p / 1080p / Source (native)` screen sharing at `30/60 FPS`, and client-side WebRTC SFrame Media E2EE (excluding bot streams).
- **Per-Stream Audio Boost:** Separate `GainNode` gain control (`0% – 200%`) for `Track.Source.ScreenShareAudio`.
- **Co-Viewing Stage:** Switch between Watch Together, Split View, and focused Screen Share without unmounting playback.

#### 💬 Social & Community Experience
- **Roles & Permissions:** Owner, admin, and per-channel permission enforcement.
- **Inline Editing & Rich Media:** Inline message editing, reactions, replies, GIF/soundboard integration, and custom themes.
- **Desktop Integration:** Persistent resizable panels and clean system tray controls.

---

### 🏛️ Architecture

```text
+-----------------------------------------------------------------------+
|                    Svelte 5 / SvelteKit Frontend                      |
|   ChatView · WatchTogether · VideoCall · ChannelList · MemberList     |
+-----------------------------------+-----------------------------------+
                                    | Tauri v2 IPC (invoke / events)
                                    v
+-----------------------------------------------------------------------+
|                         Rust Core Layer                               |
|  Auth & Keys · Double Ratchet · OpenMLS · Vault (SQLite) · Updater    |
+-------------------+-------------------------------+-------------------+
                    |                               |
                    v                               v
+-----------------------------------+ +---------------------------------+
|   Control Plane & Blob Storage    | |     Real-Time Media             |
|   Supabase (Envelopes/RT) · R2    | |     LiveKit SFU (WebRTC E2EE)   |
+-----------------------------------+ +---------------------------------+
```

| Document | Summary |
| :--- | :--- |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | System layers, IPC bridge, and data flow |
| [CRYPTO_DECISIONS.md](docs/CRYPTO_DECISIONS.md) | Double Ratchet, OpenMLS, and key derivation design |
| [THREAT_MODEL.md](docs/THREAT_MODEL.md) | Threat model, trust boundaries, and mitigations |
| [DATA_INVENTORY.md](docs/DATA_INVENTORY.md) | Inventory of encrypted server envelopes and local state |
| [PRIVACY_SCOPE.md](docs/PRIVACY_SCOPE.md) | Privacy boundaries, zero-telemetry stance, and network rules |
| [SUPABASE_SETUP.md](docs/SUPABASE_SETUP.md) | Supabase schema, RLS policies, and edge setup for self-hosting |
| [BOT_API.md](docs/BOT_API.md) | Server bot API endpoints and slash-command integration |
| [ROADMAP.md](docs/ROADMAP.md) | Planned features and upcoming milestones |

---

### 🛠️ Setup, Development & Build

#### Prerequisites
- **Rust:** `stable` toolchain (`edition = "2021"`)
- **Node.js:** `22+` (CI build environment)
- **Platform SDKs:** [Tauri v2 Prerequisites](https://v2.tauri.app/start/prerequisites/)

> **Windows Installer & Source Code:** Download the ready-to-use Windows installer (`.exe`) from **[https://ttmadethat.shop/ldchat/](https://ttmadethat.shop/ldchat/)**. **[GitHub Releases](https://github.com/L1lD0st0/LD-Chat/releases)** currently provides source code archives only (no prebuilt `.exe` binaries attached).

#### Local Setup & Self-Hosting

```bash
# 1. Clone the repository
git clone https://github.com/L1lD0st0/LD-Chat.git
cd LD-Chat

# 2. Install frontend dependencies
npm install

# 3. Configure your own Supabase / LiveKit endpoints
cp .env.example .env

# 4. Run in desktop development mode
npm run tauri:dev
```

#### Verification & Production Build

```bash
npm run check
cargo check --manifest-path src-tauri/Cargo.toml
npm run tauri:build
```

---

### 📜 Privacy Commitments

1. **Client-Side Encryption:** Message content and attachments are encrypted before leaving the device.
2. **Zero Analytics / Ad Tracking:** No built-in usage analytics or ad identifiers; optional Sentry crash reporting (`VEILANON_SENTRY_DSN`) remains disabled unless explicitly configured by a self-hoster.
3. **Self-Hostable Control Plane:** Works with your own Supabase and LiveKit instances via `.env.example`.
4. **Encrypted Local Vault:** Local SQLite storage protected by Argon2id + AES-256-GCM.
5. **Explicit Third-Party Integrations:** Optional features such as Watch Together (YouTube/Twitch/HLS), GIF search (Tenor/Giphy), or media effects only connect to external services when explicitly triggered by the user.
6. **Auditable Codebase:** Full frontend and Rust backend sources are publicly inspectable.
7. **Copyleft Protection:** AGPLv3 ensures derivative network deployments remain open source.

---

### ⚖️ License & Attribution (AGPLv3)

- This project is a modified fork of **[MrSpy00/veilanon](https://github.com/MrSpy00/veilanon)** (`Copyright (C) 2026 aegisSoft`), modified by **L1lD0st0** in **2026**.
- The entire project is licensed under the **[GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)](LICENSE)**.
- Distributed **"AS IS"**, **WITHOUT ANY WARRANTY**, without even the implied warranty of merchantability or fitness for a particular purpose. See [LICENSE](LICENSE) for full terms.
