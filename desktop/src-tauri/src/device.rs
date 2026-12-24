//! Device pairing, the shell's half (spec 7): the pure parts, kept apart from the keychain and the network (linked.rs) so `cargo test` checks them anywhere.
//! A Byx Desktop makes one Ed25519 key pair per Linked Server; the private key stays in the OS keychain and in this process, never in the webview or
//! the engine. The Server keeps the public key only. Each token is had by signing a one-time challenge (src/protocol.ts deviceProof), and lives 15 minutes.
//!
//!   server_origin(text)                   a Server address as the person typed it -> "https://<name>.ts.net[:port]" (ts.net only in v1: the CSP stays static)
//!   DeviceKey                             generate(), from_secret(), secret() (what the keychain holds), public_key(), sign(purpose, device id, challenge)
//!   TokenCache                            the 15-minute access tokens, in memory only, per Server; one is handed out while more than a minute is left
//!   answer(status, body)                  a Server's JSON answer: Ok(the object) or a Refusal { code, error } (src/protocol.ts DeviceRefusal and a few more)
//!   Entry / read_index / write_index      the list of Linked Servers in <app data>/linked-servers.json: addresses, names, ids and states, never a key or a token
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64U;
use base64::Engine as _;
use ed25519_dalek::{Signer, SigningKey};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// How long a Server's access token lives (devices.js TOKEN_MS).
pub const TOKEN_MS: u64 = 15 * 60 * 1000;
/// A cached token is handed out only while more than this is left, so a request never leaves with one about to run out.
pub const TOKEN_MARGIN_MS: u64 = 60 * 1000;
/// At most this many Linked Servers (web/src/lib/machines.js MAX_MACHINES).
pub const MAX_SERVERS: usize = 20;

/// A Server's address, as the person typed it ("byx.example.ts.net", "https://byx.example.ts.net/", with or without a port) -> its origin, lowercase,
/// https, no path. Only *.ts.net names with at least one label before the tailnet's: the webview's CSP allows https://*.ts.net and nothing else.
pub fn server_origin(input: &str) -> Option<String> {
    let s = input.trim();
    let rest = match s.strip_prefix("https://") {
        Some(r) => r,
        None if s.contains("://") => return None,
        None => s,
    };
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let (host, port) = match rest.rsplit_once(':') {
        Some((h, p)) => {
            if p.is_empty() || p.len() > 5 || !p.chars().all(|c| c.is_ascii_digit()) { return None; }
            let n: u16 = p.parse().ok().filter(|n| *n != 0)?;
            (h, Some(n))
        }
        None => (rest, None),
    };
    let host = host.to_ascii_lowercase();
    if host.len() > 253 { return None; }
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 4 || labels[labels.len() - 2..] != ["ts", "net"] { return None; }
    let ok = |l: &&str| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if !labels.iter().all(ok) { return None; }
    Some(match port {
        None | Some(443) => format!("https://{host}"),
        Some(p) => format!("https://{host}:{p}"),
    })
}

/// The Server's short name: the first label of its address (byx.example.ts.net -> "byx").
pub fn server_name(origin: &str) -> String {
    origin.trim_start_matches("https://").split(['.', ':']).next().unwrap_or("").to_string()
}

/// What a proof is for: an access token, or the 30-day re-confirm (signed as part of the text, so one can't stand in for the other).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Purpose {
    Token,
    Reconfirm,
}

impl Purpose {
    pub fn as_str(self) -> &'static str {
        match self { Purpose::Token => "token", Purpose::Reconfirm => "reconfirm" }
    }
}

/// The text a device signs (src/protocol.ts deviceProof): the purpose, its id and the Server's one-time challenge, one per line.
pub fn proof_text(purpose: Purpose, device_id: &str, challenge: &str) -> String {
    format!("byx-device-proof v1\n{}\n{}\n{}", purpose.as_str(), device_id, challenge)
}

/// One device key (Ed25519). No Debug and no Display: the secret half is never printed. ed25519-dalek clears it from memory when it is dropped.
pub struct DeviceKey(SigningKey);

impl DeviceKey {
    /// A new key from the OS random source.
    pub fn generate() -> Result<DeviceKey, String> {
        let mut seed = [0u8; 32];
        getrandom::getrandom(&mut seed).map_err(|e| format!("no random bytes from the OS: {e}"))?;
        let k = DeviceKey(SigningKey::from_bytes(&seed));
        seed.fill(0);
        Ok(k)
    }

    /// The key the keychain held (secret()): 32 bytes, base64url. Anything else: None.
    pub fn from_secret(s: &str) -> Option<DeviceKey> {
        let b = B64U.decode(s.trim()).ok()?;
        let seed: [u8; 32] = b.as_slice().try_into().ok()?;
        Some(DeviceKey(SigningKey::from_bytes(&seed)))
    }

    /// What goes into the OS keychain: the 32-byte seed, base64url.
    pub fn secret(&self) -> String {
        B64U.encode(self.0.to_bytes())
    }

    /// The public key the Server keeps: its 32 raw bytes, base64url (devices.js publicKeyOf).
    pub fn public_key(&self) -> String {
        B64U.encode(self.0.verifying_key().to_bytes())
    }

    /// The signature of proof_text, base64url (64 bytes).
    pub fn sign(&self, purpose: Purpose, device_id: &str, challenge: &str) -> String {
        B64U.encode(self.0.sign(proof_text(purpose, device_id, challenge).as_bytes()).to_bytes())
    }
}

/// Ids the Server hands out: device ids (devices.js ID_RE), pairing request ids and challenges (base64url).
pub fn is_id(s: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// An access token as the Server makes them (byxd1.<id>.<expiry>.<nonce>.<mac>): only characters that are safe in a header.
fn token_ok(s: &str, prefix: &str) -> bool {
    s.starts_with(prefix) && s.len() <= 256 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

/// A 15-minute access token. expires_at is on this computer's clock: never later than TOKEN_MS from when it arrived, whatever the Server's clock says.
#[derive(Clone, Debug, PartialEq)]
pub struct Token {
    pub token: String,
    pub expires_at: u64,
    pub reconfirm_by: u64,
}

impl Token {
    /// The token in a token or re-confirm answer ({ token, expiresAt, reconfirmBy }), received at `now`.
    pub fn from_answer(v: &serde_json::Value, now: u64) -> Option<Token> {
        Token::from_answer_as(v, now, "byxd1.")
    }

    /// A Sync token answer (scope "sync": "byxs1." tokens, devices.js), the same way.
    pub fn from_sync_answer(v: &serde_json::Value, now: u64) -> Option<Token> {
        Token::from_answer_as(v, now, "byxs1.")
    }

    fn from_answer_as(v: &serde_json::Value, now: u64, prefix: &str) -> Option<Token> {
        let token = v.get("token")?.as_str()?;
        if !token_ok(token, prefix) { return None; }
        let exp = v.get("expiresAt").and_then(|x| x.as_u64()).unwrap_or(0);
        let expires_at = if exp > now { exp.min(now + TOKEN_MS) } else { now + TOKEN_MS };
        Some(Token { token: token.to_string(), expires_at, reconfirm_by: v.get("reconfirmBy").and_then(|x| x.as_u64()).unwrap_or(0) })
    }

    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({ "token": self.token, "expiresAt": self.expires_at, "reconfirmBy": self.reconfirm_by })
    }
}

/// The access tokens, per Server origin, in memory only (a restart of the app asks again; nothing is written anywhere).
#[derive(Default)]
pub struct TokenCache(HashMap<String, Token>);

impl TokenCache {
    /// The cached token while more than TOKEN_MARGIN_MS is left at `now`.
    pub fn get(&self, origin: &str, now: u64) -> Option<Token> {
        self.0.get(origin).filter(|t| t.expires_at > now.saturating_add(TOKEN_MARGIN_MS)).cloned()
    }

    pub fn put(&mut self, origin: &str, t: Token) {
        self.0.insert(origin.to_string(), t);
    }

    pub fn forget(&mut self, origin: &str) {
        self.0.remove(origin);
    }
}

/// A Server said no (or could not be asked). code is one of src/protocol.ts DeviceRefusal ("device_removed", "reconfirm_required", ...), a few of
/// devices.js's own ("not_found", "fresh_code_required") or the shell's ("bad_address", "not_linked", "unreachable", "keychain", "bad_answer").
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Refusal {
    pub code: String,
    pub error: String,
}

impl Refusal {
    pub fn new(code: &str, error: impl Into<String>) -> Refusal {
        Refusal { code: code.to_string(), error: error.into() }
    }
}

/// A Server's JSON answer: Ok(the object) for a 200 with ok: true, otherwise its code and words (cut short, control characters out; the console draws them as text).
pub fn answer(status: u16, body: &str) -> Result<serde_json::Value, Refusal> {
    let v: Option<serde_json::Value> = serde_json::from_str(body).ok();
    if status == 200 {
        if let Some(v) = v.as_ref().filter(|v| v.get("ok").and_then(|o| o.as_bool()) == Some(true)) { return Ok(v.clone()); }
    }
    let field = |k: &str| v.as_ref().and_then(|v| v.get(k)).and_then(|x| x.as_str()).map(|s| s.to_string());
    let code = field("code").filter(|c| (1..=40).contains(&c.len()) && c.chars().all(|ch| ch.is_ascii_lowercase() || ch == '_'));
    let code = code.unwrap_or_else(|| if status == 200 { "bad_answer".into() } else { format!("http_{status}") });
    let words: String = field("error").unwrap_or_default().chars().filter(|c| !c.is_control()).take(200).collect();
    let error = if words.trim().is_empty() { format!("the Server answered {status}") } else { words.trim().to_string() };
    Err(Refusal { code, error })
}

/// Where a link stands: asked and waiting for approval on the Server, linked, or removed by the Server (kept so the console can say so and offer Link again).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LinkState {
    Pending,
    Linked,
    Revoked,
}

/// One Linked Server in <app data>/linked-servers.json. No key and no token (the key is in the keychain, tokens in memory).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub origin: String,
    pub name: String,
    pub state: LinkState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    /// The short code both sides show while the request waits (not a secret: the approval needs the Server's own authenticator).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// This device's name as the Server shows it (what a request asked again sends)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
    pub since: u64,
}

impl Entry {
    fn valid(&self) -> bool {
        server_origin(&self.origin).as_deref() == Some(self.origin.as_str())
            && self.device_id.as_deref().map_or(true, |d| is_id(d, 8, 64))
            && self.request_id.as_deref().map_or(true, |r| is_id(r, 8, 64))
            && self.code.as_deref().map_or(true, |c| c.len() <= 16 && c.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-'))
            && (self.state != LinkState::Linked || self.device_id.is_some())
            && (self.state != LinkState::Pending || self.request_id.is_some())
    }
}

/// The list file's entries: bad ones and repeated origins dropped, at most MAX_SERVERS. An unreadable file reads as empty.
pub fn read_index(text: &str) -> Vec<Entry> {
    let v: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let mut out: Vec<Entry> = Vec::new();
    for e in v.get("servers").and_then(|s| s.as_array()).into_iter().flatten() {
        if let Ok(mut e) = serde_json::from_value::<Entry>(e.clone()) {
            e.name = e.name.chars().filter(|c| !c.is_control()).take(60).collect();
            e.device = e.device.map(|d| device_name(&d, None));
            if e.valid() && !out.iter().any(|x| x.origin == e.origin) && out.len() < MAX_SERVERS { out.push(e); }
        }
    }
    out
}

pub fn write_index(entries: &[Entry]) -> String {
    serde_json::to_string_pretty(&serde_json::json!({ "v": 1, "servers": entries })).unwrap_or_default() + "\n"
}

/// The OS name the Server shows ("Approve 'Laptop' (Windows)"): devices.js OS_NAMES keys.
pub fn os_key() -> &'static str {
    if cfg!(windows) { "windows" } else if cfg!(target_os = "macos") { "macos" } else { "linux" }
}

/// A device name for the Server's list: the person's choice, else this computer's name, else "Byx Desktop". Control characters out, at most 40.
pub fn device_name(asked: &str, computer: Option<String>) -> String {
    let clean = |s: &str| -> String { s.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(40).collect() };
    let a = clean(asked);
    if !a.is_empty() { return a; }
    computer.map(|c| clean(&c)).filter(|c| !c.is_empty()).unwrap_or_else(|| "Byx Desktop".into())
}

/// A code typed from the Server's authenticator: 6 to 8 digits, spaces allowed between.
pub fn otp_code(s: &str) -> Option<String> {
    let d: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    ((6..=8).contains(&d.len()) && d.chars().all(|c| c.is_ascii_digit())).then_some(d)
}

/// The device routes and the proof text on the wire, from the file the Server's own test reads (test/device-protocol.test.js): what the shell sends is checked against these.
#[cfg(test)]
pub(crate) mod wire {
    use serde_json::Value;

    fn facts() -> Value {
        serde_json::from_str(include_str!("../../../test/fixtures/device-protocol.json")).unwrap()
    }

    /// The name of a route ("pairStart"), or "" for a path the Server does not have.
    pub fn route_name(path: &str) -> String {
        facts()["routes"].as_object().unwrap().iter().find(|(_, p)| p.as_str() == Some(path)).map(|(name, _)| name.clone()).unwrap_or_default()
    }

    /// The paths the shell asks: every route but the console's own.
    pub fn shell_routes() -> Vec<String> {
        let f = facts();
        let console = f["consoleOnly"].as_array().unwrap();
        f["routes"].as_object().unwrap().iter().filter(|(name, _)| !console.iter().any(|c| c.as_str() == Some(name.as_str()))).map(|(_, p)| p.as_str().unwrap().to_string()).collect()
    }

    /// The text the Server checks a signature against.
    pub fn proof(purpose: &str, device_id: &str, challenge: &str) -> String {
        facts()["proof"].as_str().unwrap().replace("{purpose}", purpose).replace("{deviceId}", device_id).replace("{challenge}", challenge)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signature, Verifier, VerifyingKey};

    #[test]
    fn server_addresses_are_ts_net_https_origins() {
        assert_eq!(server_origin("byx.example.ts.net").as_deref(), Some("https://byx.example.ts.net"));
        assert_eq!(server_origin("  https://BYX.Example.ts.net/ ").as_deref(), Some("https://byx.example.ts.net"));
        assert_eq!(server_origin("https://byx.example.ts.net:443").as_deref(), Some("https://byx.example.ts.net"));
        assert_eq!(server_origin("byx.example.ts.net:8443").as_deref(), Some("https://byx.example.ts.net:8443"));
        for bad in ["", "ts.net", "example.ts.net", "http://byx.example.ts.net", "wss://byx.example.ts.net", "https://byx.example.ts.net/api", "https://byx.example.ts.net?x=1",
            "https://me@byx.example.ts.net", "byx.example.ts.net.evil.example", "byx.example.com", "byx..example.ts.net", "-a.example.ts.net", "byx.example.ts.net:0", "byx.example.ts.net:99999",
            "byx.example.ts.net:+1", "byx.example.ts.net:", "b_x.example.ts.net", "100.64.0.1", "[::1]"] {
            assert_eq!(server_origin(bad), None, "{bad}");
        }
        assert_eq!(server_name("https://byx.example.ts.net:8443"), "byx");
    }

    #[test]
    fn a_key_signs_the_proof_text_the_server_checks() {
        let k = DeviceKey::generate().unwrap();
        let sig = k.sign(Purpose::Token, "dev12345", "chal-1");
        let pk: [u8; 32] = B64U.decode(k.public_key()).unwrap().try_into().unwrap();
        let raw: [u8; 64] = B64U.decode(&sig).unwrap().try_into().unwrap();
        let vk = VerifyingKey::from_bytes(&pk).unwrap();
        assert!(vk.verify(wire::proof("token", "dev12345", "chal-1").as_bytes(), &Signature::from_bytes(&raw)).is_ok());
        assert_eq!(proof_text(Purpose::Reconfirm, "dev12345", "chal-1"), wire::proof("reconfirm", "dev12345", "chal-1"));
        // the purpose is part of what is signed: a token proof is no re-confirm proof
        assert!(vk.verify(proof_text(Purpose::Reconfirm, "dev12345", "chal-1").as_bytes(), &Signature::from_bytes(&raw)).is_err());
        assert_eq!(k.public_key().len(), 43);
        assert_eq!(sig.len(), 86);
    }

    #[test]
    fn the_keychain_secret_gives_back_the_same_key() {
        let k = DeviceKey::generate().unwrap();
        let again = DeviceKey::from_secret(&k.secret()).unwrap();
        assert_eq!(again.public_key(), k.public_key());
        assert_eq!(again.sign(Purpose::Token, "dev12345", "c"), k.sign(Purpose::Token, "dev12345", "c"), "Ed25519 signatures are deterministic");
        assert_ne!(DeviceKey::generate().unwrap().public_key(), k.public_key());
        for bad in ["", "abc", "!!!!", &B64U.encode([1u8; 31]), &B64U.encode([1u8; 33])] { assert!(DeviceKey::from_secret(bad).is_none(), "{bad}"); }
    }

    #[test]
    fn a_known_seed_gives_the_rfc8032_public_key() {
        // RFC 8032 section 7.1, test 1
        let seed = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
        let bytes: Vec<u8> = (0..32).map(|i| u8::from_str_radix(&seed[i * 2..i * 2 + 2], 16).unwrap()).collect();
        let k = DeviceKey::from_secret(&B64U.encode(&bytes)).unwrap();
        let pk: String = B64U.decode(k.public_key()).unwrap().iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(pk, "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
    }

    #[test]
    fn the_token_cache_hands_out_a_token_until_a_minute_before_it_ends() {
        let mut c = TokenCache::default();
        let t0 = 1_000_000u64;
        let t = Token::from_answer(&serde_json::json!({ "ok": true, "token": "byxd1.dev12345.1.n.mac", "expiresAt": t0 + TOKEN_MS, "reconfirmBy": 9 }), t0).unwrap();
        c.put("https://a.example.ts.net", t.clone());
        assert_eq!(c.get("https://a.example.ts.net", t0), Some(t.clone()));
        assert_eq!(c.get("https://a.example.ts.net", t0 + TOKEN_MS - TOKEN_MARGIN_MS - 1), Some(t.clone()));
        assert_eq!(c.get("https://a.example.ts.net", t0 + TOKEN_MS - TOKEN_MARGIN_MS), None, "a minute left: ask again");
        assert_eq!(c.get("https://other.example.ts.net", t0), None, "per Server");
        c.forget("https://a.example.ts.net");
        assert_eq!(c.get("https://a.example.ts.net", t0), None);
    }

    #[test]
    fn a_token_never_outlives_15_minutes_on_this_clock() {
        let now = 5_000u64;
        let far = Token::from_answer(&serde_json::json!({ "token": "byxd1.x", "expiresAt": now + 10 * TOKEN_MS }), now).unwrap();
        assert_eq!(far.expires_at, now + TOKEN_MS, "a Server clock ahead of ours");
        let past = Token::from_answer(&serde_json::json!({ "token": "byxd1.x", "expiresAt": 1 }), now).unwrap();
        assert_eq!(past.expires_at, now + TOKEN_MS, "a Server clock behind ours: the token is tried, and a 401 asks again");
        for bad in [serde_json::json!({}), serde_json::json!({ "token": "" }), serde_json::json!({ "token": "byxd1.a b" }), serde_json::json!({ "token": "Bearer x" }), serde_json::json!({ "token": format!("byxd1.{}", "a".repeat(300)) })] {
            assert!(Token::from_answer(&bad, now).is_none(), "{bad}");
        }
    }

    #[test]
    fn answers_and_refusals() {
        assert!(answer(200, r#"{"ok":true,"code":"4F7-K2Q"}"#).is_ok());
        assert_eq!(answer(401, r#"{"ok":false,"device":true,"code":"device_removed","error":"This Server removed this device"}"#), Err(Refusal::new("device_removed", "This Server removed this device")));
        assert_eq!(answer(403, r#"{"ok":false,"code":"reconfirm_required","error":"30 days"}"#).unwrap_err().code, "reconfirm_required");
        assert_eq!(answer(502, "<html>bad gateway</html>").unwrap_err(), Refusal::new("http_502", "the Server answered 502"));
        assert_eq!(answer(200, r#"{"ok":false}"#).unwrap_err().code, "bad_answer");
        assert_eq!(answer(200, "not json").unwrap_err().code, "bad_answer");
        assert_eq!(answer(400, r#"{"code":"Weird Code!","error":"a\u0007b"}"#).unwrap_err(), Refusal::new("http_400", "ab"), "a code that is not one of ours, a control character");
    }

    #[test]
    fn the_list_file_keeps_good_entries_only() {
        let good = Entry { origin: "https://byx.example.ts.net".into(), name: "byx".into(), state: LinkState::Linked, device_id: Some("dev12345".into()), request_id: None, code: None, device: None, since: 1 };
        let pending = Entry { origin: "https://pi.example.ts.net".into(), name: "pi".into(), state: LinkState::Pending, device_id: None, request_id: Some("req12345".into()), code: Some("4F7-K2Q".into()), device: None, since: 2 };
        let text = write_index(&[good.clone(), pending.clone()]);
        assert!(!text.contains("token") && !text.contains("secret"));
        assert_eq!(read_index(&text), vec![good.clone(), pending.clone()]);
        let raw = serde_json::json!({ "v": 1, "servers": [
            { "origin": "https://byx.example.ts.net", "name": "dup", "state": "linked", "deviceId": "dev12345", "since": 1 },
            { "origin": "https://evil.example.com", "name": "x", "state": "linked", "deviceId": "dev12345", "since": 1 },
            { "origin": "https://a.example.ts.net", "name": "x", "state": "linked", "since": 1 },
            { "origin": "https://b.example.ts.net", "name": "x", "state": "pending", "since": 1 },
            { "origin": "https://c.example.ts.net", "name": "x", "state": "linked", "deviceId": "../../x", "since": 1 },
            { "origin": "https://d.example.ts.net", "name": "x", "state": "nope", "since": 1 },
            { "origin": "https://e.example.ts.net", "name": "x\u{0}y", "state": "revoked", "since": 1 }
        ] });
        let got = read_index(&format!("{{\"v\":1,\"servers\":[{}]}}", serde_json::to_string(&good).unwrap()));
        assert_eq!(got, vec![good.clone()]);
        let got = read_index(&raw.to_string());
        assert_eq!(got.iter().map(|e| (e.origin.as_str(), e.name.as_str())).collect::<Vec<_>>(), vec![("https://byx.example.ts.net", "dup"), ("https://e.example.ts.net", "xy")]);
        assert_eq!(read_index("garbage"), vec![]);
    }

    #[test]
    fn names_and_codes() {
        assert_eq!(device_name("  Laptop\u{7}  ", None), "Laptop");
        assert_eq!(device_name("", Some("DESKTOP-42".into())), "DESKTOP-42");
        assert_eq!(device_name(" ", Some(" ".into())), "Byx Desktop");
        assert_eq!(device_name(&"x".repeat(80), None).len(), 40);
        assert_eq!(otp_code("123 456").as_deref(), Some("123456"));
        for bad in ["", "12345", "123456789", "12345a", "١٢٣٤٥٦"] { assert_eq!(otp_code(bad), None, "{bad}"); }
        assert!(["windows", "macos", "linux"].contains(&os_key()));
    }
}
