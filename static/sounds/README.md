# Özel ses efektleri / Custom sound effects

Ses efektleri varsayılan olarak Web Audio ile sentezlenir — dosya gerekmez.
Bunları kendi ses dosyalarınla değiştirmek için bu klasöre (`static/sounds/`,
uygulamada `/sounds/…` olarak sunulur) `<olay>.ogg` veya `<olay>.mp3` koy:

| Dosya | Ne zaman çalar |
| --- | --- |
| `join.ogg` / `join.mp3` | Ses kanalına katılınca |
| `leave.*` | Ses kanalından ayrılınca |
| `mute.*` | Mikrofon kapanınca |
| `unmute.*` | Mikrofon açılınca |
| `deafen.*` | Kulaklık (deafen) açılınca |
| `undeafen.*` | Kulaklık kapanınca |
| `message.*` | Yeni mesaj bildirimi |
| `streamStart.*` | Ekran paylaşımı başlayınca |
| `streamStop.*` | Ekran paylaşımı bitince |

Notlar:

- `.ogg` önce denenir, yoksa `.mp3` kullanılır. İkisi de yoksa o olay için
  sentezlenen yumuşak ton çalar.
- Var olmayan yollar bir kez sorgulanır (404 sonucu önbelleğe alınır), her
  olayda tekrar istek atılmaz.
- Özel dosyalar `<audio>` elementi ile çalınır; bu yüzden Ayarlar → Ses &
  Görüntü'de seçilen çıkış cihazını (setSinkId destekliyorsa) takip eder.
- Dosyalar kısa tutulmalı (60–200 ms). Uzun dosyalar sesli sohbetin üstüne
  biner.
- Açma/kapama ve ana ses seviyesi: `ldchat_sfx_enabled` / `ldchat_sfx_volume`
  localStorage anahtarları (Ayarlar → Ses & Görüntü → Ses Efektleri).

> SvelteKit'te genel (public) klasör `static/` dizinidir; `public/` adlı bir
> klasör sunucuda yayınlanmaz.
