//! Tek tıkla mesaj çevirisi.
//!
//! Birincil kaynak Google'ın genel `translate_a/single` uç noktasıdır (API
//! anahtarı gerekmez); yanıt vermezse MyMemory'ye düşer. Metin yalnızca
//! kullanıcı açıkça "Türkçeye Çevir" dediğinde cihazdan çıkar.

use serde::Serialize;

use crate::error::VeilError;

const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(8);
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) \
     AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
/// Tek istekte çevrilecek en fazla karakter (mesaj sınırı 4000, pay bırakıldı).
const MAX_INPUT_CHARS: usize = 4000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateResult {
    pub translated_text: String,
    pub source_lang: String,
    pub provider: String,
}

#[tauri::command]
pub async fn translate_text(
    text: String,
    target: Option<String>,
) -> Result<TranslateResult, VeilError> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(VeilError::InvalidInput(
            "Çevrilecek metin bulunamadı.".into(),
        ));
    }
    let target = sanitize_target(target.as_deref().unwrap_or("tr"));
    let payload: String = trimmed.chars().take(MAX_INPUT_CHARS).collect();
    let encoded = urlencode(&payload);
    let client = http_client()?;

    if let Some(result) = try_google(&client, &encoded, &target).await {
        return Ok(result);
    }

    try_mymemory(&client, &encoded, &target)
        .await
        .ok_or_else(|| VeilError::Network("Çeviri alınamadı — tekrar dene.".into()))
}

fn http_client() -> Result<reqwest::Client, VeilError> {
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent(USER_AGENT)
        .build()
        .map_err(VeilError::NetworkError)
}

/// `tl` parametresi URL'e giriyor: yalnızca ASCII harf/rakam ve tire kabul et.
fn sanitize_target(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(12)
        .collect();
    if cleaned.is_empty() {
        "tr".into()
    } else {
        cleaned.to_ascii_lowercase()
    }
}

/// `url` crate'i zaten bağımlılık: ek crate eklemeden form-urlencoded üretir.
fn urlencode(input: &str) -> String {
    url::form_urlencoded::byte_serialize(input.as_bytes()).collect()
}

async fn try_google(
    client: &reqwest::Client,
    encoded: &str,
    target: &str,
) -> Option<TranslateResult> {
    let url = format!(
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl={target}&dt=t&q={encoded}"
    );
    let resp = client
        .get(url)
        .send()
        .await
        .ok()
        .filter(|r| r.status().is_success())?;
    let body: serde_json::Value = resp.json().await.ok()?;
    let (translated_text, source_lang) = parse_google_translate(&body)?;
    Some(TranslateResult {
        translated_text,
        source_lang,
        provider: "Google Translate".into(),
    })
}

async fn try_mymemory(
    client: &reqwest::Client,
    encoded: &str,
    target: &str,
) -> Option<TranslateResult> {
    let url = format!(
        "https://api.mymemory.translated.net/get?q={encoded}&langpair=auto|{target}"
    );
    let resp = client
        .get(url)
        .send()
        .await
        .ok()
        .filter(|r| r.status().is_success())?;
    let body: serde_json::Value = resp.json().await.ok()?;
    let translated_text = parse_mymemory(&body)?;
    Some(TranslateResult {
        translated_text,
        source_lang: "auto".into(),
        provider: "MyMemory".into(),
    })
}

/// Google yanıtı: `[[["çeviri","kaynak",…], …], null, "kaynak-dil", …]`.
/// `[0]` içindeki parçaların `[0]` alanları sırayla birleştirilir.
fn parse_google_translate(body: &serde_json::Value) -> Option<(String, String)> {
    let segments = body.get(0)?.as_array()?;
    let mut translated = String::new();
    for segment in segments {
        if let Some(part) = segment.get(0).and_then(|v| v.as_str()) {
            translated.push_str(part);
        }
    }
    let translated = translated.trim().to_string();
    if translated.is_empty() {
        return None;
    }
    let source_lang = body
        .get(2)
        .and_then(|v| v.as_str())
        .unwrap_or("auto")
        .to_string();
    Some((translated, source_lang))
}

/// MyMemory: `responseData.translatedText`. Kota aşımında servis düz metin
/// uyarı döndürür ("MYMEMORY WARNING: …") — çeviri sayılmaz.
fn parse_mymemory(body: &serde_json::Value) -> Option<String> {
    let text = body
        .get("responseData")?
        .get("translatedText")?
        .as_str()?
        .trim();
    if text.is_empty() || text.to_uppercase().contains("MYMEMORY WARNING") {
        return None;
    }
    Some(text.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Gerçek gtx yanıtının kısaltılmış hâli (iki parça + dil kodu).
    const GOOGLE_SAMPLE: &str = r#"[[["Merhaba dünya","Hello world",null,null,10,null,null,[]],[" Nasılsın?"," How are you?",null,null,10]],null,"en",null,1.0,[["en"],null,[1.0],["en"]],null,null,null,null,null,null,0.0]"#;

    #[test]
    fn parses_google_translate_segments() {
        let body: serde_json::Value = serde_json::from_str(GOOGLE_SAMPLE).unwrap();
        let (text, source) = parse_google_translate(&body).expect("parser should succeed");
        assert_eq!(text, "Merhaba dünya Nasılsın?");
        assert_eq!(source, "en");
    }

    #[test]
    fn rejects_payloads_without_translation() {
        let error_body = serde_json::json!({ "error": "quota" });
        assert!(parse_google_translate(&error_body).is_none());

        let empty_body = serde_json::json!([[], null, "en"]);
        assert!(parse_google_translate(&empty_body).is_none());
    }

    #[test]
    fn sanitizes_target_language() {
        assert_eq!(sanitize_target("DE"), "de");
        assert_eq!(sanitize_target("  "), "tr");
        assert_eq!(sanitize_target("../x"), "x");
    }

    #[test]
    fn encodes_query_parameter() {
        assert_eq!(urlencode("merhaba dünya & co"), "merhaba+d%C3%BCnya+%26+co");
    }
}
