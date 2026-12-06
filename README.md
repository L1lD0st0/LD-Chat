# LD Chat

**LD Chat**, gizlilik odaklı, düşük gecikmeli ve modern masaüstü iletişim deneyimi sunan açık kaynaklı bir iletişim platformudur.  
Bu proje, **[MrSpy00/veilanon](https://github.com/MrSpy00/veilanon)** açık kaynak çekirdeği temel alınarak geliştirilmiş bir fork / masaüstü istemcisidir.

---

## Temel Özellikler

- **Uçtan Uca Şifreleme (E2EE):**
  - **1:1 DM'lerde** Double Ratchet mimarisi (iletim gizliliği / forward secrecy).
  - **Sunucu Kanallarında** Messaging Layer Security (**MLS**, RFC 9420) grup şifrelemesi.
  - Yerel veri kasasında **Argon2id** + **AES-256-GCM** şifrelemesi.
- **Ses, Görüntü & Ekran Paylaşımı (LiveKit SFU):**
  - Düşük gecikmeli HD sesli/görüntülü görüşme ve 1080p 60 FPS ekran paylaşımı.
  - **Bağımsız Yayın Sesi Kontrolü:** Ekran paylaşımı kartına sağ tıklayarak mikrofon sesinden tamamen bağımsız `%0 – %200` yayın sesi ayarı ve susturma.
  - Discord tarzı odak sahnesi, sürüklenebilir kenar çubukları, DM profil paneli ve sunucu afişli (banner) kanal düzeni.
- **Birlikte İzle (Watch Together) + Yan Yana Mod:**
  - YouTube, Twitch, HLS (`.m3u8`) ve doğrudan video bağlantılarını oda içi senkronize izleme, kalite ve oynatma hızı menüsü.
  - Ekran paylaşımı ile aynı anda kesintisiz **Yan Yana (Split View)** veya **Tek Ekran** sahne geçişi.
- **Özel Ses Motoru (`soundEngine`):**
  - `static/sounds/` altında 13 özel `.mp3` ses efekti (susturma, sağırlaştırma, odaya giriş/çıkış, kanal değiştirme, yayın başlatma/durdurma, bildirimler ve döngülü gelen/giden arama zil sesleri).
- **Tauri v2 + Rust + SvelteKit 5:**
  - Electron hantallığı olmadan düşük bellek tüketimi, sistem tepsisi entegrasyonu ve yerel performans.

---

## Kurulum & Self-Hosting

### Gereksinimler
- [Node.js 20+](https://nodejs.org/)
- [Rust (stable)](https://rustup.rs/) ve [Tauri v2 Sistem Bağımlılıkları](https://v2.tauri.app/start/prerequisites/)
- Self-hosted veya bulut **Supabase** (kontrol düzlemi / Realtime) + **LiveKit** sunucusu

### 1. Ortam Değişkenlerini Hazırla

```bash
cp .env.example .env
```

`.env` dosyasının içine kendi **Supabase** (`VEILANON_SUPABASE_URL`, `VEILANON_SUPABASE_ANON_KEY`, vb.) ve **LiveKit** (`VEILANON_LIVEKIT_URL`, `VEILANON_LIVEKIT_API_KEY`, `VEILANON_LIVEKIT_API_SECRET`) bilgilerinizi girin. İsteğe bağlı R2, Redis, Tenor/Giphy alanlarını da doldurabilirsiniz.

> **Not:** `src-tauri/tauri.conf.json` içindeki `plugins.updater` alanları herkese açık depoda temizlenmiştir. Kendi OTA güncelleme sunucunuzu kullanmak isterseniz `endpoints` ve `pubkey` alanlarını kendi minisign anahtarınızla yapılandırabilirsiniz.

### 2. Bağımlılıkları Yükle ve Geliştirme Modunda Çalıştır

```bash
npm install
npm run tauri dev
```

### 3. Üretim Derlemesi

```bash
npm run check
npm run tauri build
```

---

## License & Attribution

- This project is a modified fork of **[MrSpy00/veilanon](https://github.com/MrSpy00/veilanon)** (`Copyright (C) 2026 aegisSoft`).
- Modifications and enhancements were made by **L1lD0st0** in **December 2026**.
- The entire project is licensed and distributed under the **[GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)](LICENSE)**.
- This program is distributed in the hope that it will be useful, **WITHOUT ANY WARRANTY** — it is provided strictly **"AS IS"**, without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for complete terms.
