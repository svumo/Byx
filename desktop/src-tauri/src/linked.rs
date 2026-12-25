//! Linked Servers (spec 7, "Device pairing"): the shell links this computer to a Byx Server, holds its device key and gets its access tokens.
//! The console asks for these through six Tauri commands (the only ones the window may call: capabilities/default.json, commands.in):
//!
//!   server_links()                         the Linked Servers, their states and this computer's default device name (no key, no token)
//!   server_link_start(address, name)       a new key pair (in the OS keychain), then POST /api/devices/pair/start -> the short code both sides show
//!   server_link_status(origin)             GET /api/devices/pair/status: still waiting, approved (now linked), or denied / expired (the key is deleted)
//!   server_access_token(origin, fresh)     a 15-minute access token: from memory, or by signing a new challenge (POST /api/devices/challenge, /token)
//!   server_reconfirm(origin, code)         the 30-day re-confirm: a fresh code from the Server's authenticator, signed for (POST /api/devices/reconfirm)
//!   server_unlink(origin)                  forget a Server here (key, token, entry); the Server's own list is changed on its Security page
//!
//! Not a command: sync_token(origin, fresh), a 15-minute Sync token (scope "sync": it only appends to this device's own records on that Server, sync-store.js)
//! for the engine's Sync (sync-desktop.js). The engine asks for it over the shell's own engine connection (notify.rs), never the webview; it is kept in
//! memory apart from the app's token. The engine holds that token for its 15 minutes and never the key.
//!
//! Choice (spec 6: "the webview only ever gets 15-minute access tokens, kept in memory"): the console calls the Server's API itself with the token in
//! an Authorization header (web/src/lib/transport.js serverRequest), so no proxy runs in the shell. The device key never leaves this process and the
//! OS keychain; the engine never sees either.
//!
//! A Server that answers "device_removed" (revoked on its Security page) is believed only here, from its answer to the shell's own signed request:
//! the key is deleted, the token dropped and the entry kept as revoked, so the console can say "This Server removed this device" and offer Link again.
//! The webview cannot mark a Server revoked (it can only ask for a fresh token, which makes the shell ask the Server).
//!
//! Keys: the OS keychain (keyring crate: Windows Credential Manager, macOS Keychain, Linux Secret Service), one item per Server, service
//! KEYCHAIN_SERVICE, account = the Server's origin. Linux without a Secret Service: an owner-only file under <app data>/device-keys (spec 4.3).
use crate::device::{self, DeviceKey, Entry, LinkState, Purpose, Refusal, Token, TokenCache};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The keychain service name of the device keys (one item per Server origin).
pub const KEYCHAIN_SERVICE: &str = "io.github.svumo.byx.device";
/// Each request to a Server: connect plus answer.
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);

/// One HTTP request to a Server: (status, body), or Err with why it could not be asked. Behind a trait so the flow is tested without a network.
pub trait Http: Send + Sync {
    fn call(&self, method: &str, url: &str, body: Option<&str>) -> Result<(u16, String), String>;
}

/// The device keys, one per Server origin (the base64url seed, DeviceKey::secret). Behind a trait so the flow is tested without a keychain.
pub trait Keys: Send + Sync {
    fn get(&self, origin: &str) -> Result<Option<String>, String>;
    fn set(&self, origin: &str, secret: &str) -> Result<(), String>;
    fn delete(&self, origin: &str) -> Result<(), String>;
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// What a pairing request got: a request waiting for approval, or (the same key asking again) the device the Server already paired.
enum PairAsk {
    Pending { request_id: String, code: String, expires_at: Value },
    Paired(String),
}

struct Inner {
    entries: Vec<Entry>,
    tokens: TokenCache,
    /// the engine's Sync tokens (scope "sync"), apart from the app's
    sync_tokens: TokenCache,
}

pub struct Linked {
    http: Box<dyn Http>,
    keys: Box<dyn Keys>,
    /// <app data>/linked-servers.json (None in tests: memory only)
    index: Option<PathBuf>,
    inner: Mutex<Inner>,
    /// one network step at a time per Server (two token asks at once make one challenge), while other Servers go on
    ops: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    now: fn() -> u64,
    computer: Option<String>,
}

impl Linked {
    pub fn new(http: Box<dyn Http>, keys: Box<dyn Keys>, index: Option<PathBuf>, now: fn() -> u64, computer: Option<String>) -> Linked {
        let entries = index.as_ref().and_then(|p| fs::read_to_string(p).ok()).map(|t| device::read_index(&t)).unwrap_or_default();
        Linked { http, keys, index, inner: Mutex::new(Inner { entries, tokens: TokenCache::default(), sync_tokens: TokenCache::default() }), ops: Mutex::new(HashMap::new()), now, computer }
    }

    /// The real one: HTTPS with ureq (rustls, the webpki roots: a *.ts.net name has a public certificate), the OS keychain, the list in `root`.
    pub fn open(root: PathBuf, service: String) -> Linked {
        let computer = std::env::var("COMPUTERNAME").ok().or_else(|| std::env::var("HOSTNAME").ok())
            .or_else(|| fs::read_to_string("/etc/hostname").ok().map(|s| s.trim().to_string()));
        let keys = KeychainKeys {
            service,
            #[cfg(all(unix, not(target_os = "macos")))]
            fallback: root.join("device-keys"),
        };
        Linked::new(Box::new(UreqHttp::new()), Box::new(keys), Some(root.join("linked-servers.json")), now_ms, computer)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn op(&self, origin: &str) -> Arc<Mutex<()>> {
        let mut m = self.ops.lock().unwrap_or_else(|p| p.into_inner());
        Arc::clone(m.entry(origin.to_string()).or_default())
    }

    fn save(&self, inner: &Inner) {
        let Some(p) = &self.index else { return };
        let _ = write_owner_only(p, &device::write_index(&inner.entries));
    }

    fn entry(&self, origin: &str) -> Option<Entry> {
        self.lock().entries.iter().find(|e| e.origin == origin).cloned()
    }

    fn set_entry(&self, e: Entry) {
        let mut g = self.lock();
        match g.entries.iter_mut().find(|x| x.origin == e.origin) {
            Some(x) => *x = e,
            None => g.entries.push(e),
        }
        self.save(&g);
    }

    fn remove_entry(&self, origin: &str) {
        let mut g = self.lock();
        g.entries.retain(|e| e.origin != origin);
        g.tokens.forget(origin);
        g.sync_tokens.forget(origin);
        self.save(&g);
    }

    fn origin_of(&self, origin: &str) -> Result<String, Refusal> {
        device::server_origin(origin).ok_or_else(|| Refusal::new("bad_address", "Use the Server's tailnet address, like <name>.<tailnet>.ts.net"))
    }

    fn post(&self, origin: &str, path: &str, body: Value) -> Result<Value, Refusal> {
        let (status, text) = self.http.call("POST", &format!("{origin}{path}"), Some(&body.to_string())).map_err(|e| Refusal::new("unreachable", e))?;
        device::answer(status, &text)
    }

    fn get(&self, origin: &str, path: &str) -> Result<Value, Refusal> {
        let (status, text) = self.http.call("GET", &format!("{origin}{path}"), None).map_err(|e| Refusal::new("unreachable", e))?;
        device::answer(status, &text)
    }

    fn key(&self, origin: &str) -> Result<Option<DeviceKey>, Refusal> {
        let s = self.keys.get(origin).map_err(|e| Refusal::new("keychain", format!("The OS keychain could not be read: {e}")))?;
        Ok(s.and_then(|s| DeviceKey::from_secret(&s)))
    }

    /// The Server said this device is gone: delete the key, drop the token, keep the entry as revoked.
    fn revoked_here(&self, origin: &str) {
        let _ = self.keys.delete(origin);
        let mut g = self.lock();
        g.tokens.forget(origin);
        g.sync_tokens.forget(origin);
        if let Some(e) = g.entries.iter_mut().find(|e| e.origin == origin) {
            e.state = LinkState::Revoked;
            e.device_id = None;
            e.request_id = None;
            e.code = None;
            e.since = (self.now)();
        }
        self.save(&g);
    }

    pub fn links(&self) -> Value {
        let g = self.lock();
        let list: Vec<Value> = g.entries.iter().map(|e| json!({ "origin": e.origin, "name": e.name, "state": e.state, "since": e.since, "code": e.code })).collect();
        json!({ "servers": list, "deviceName": device::device_name("", self.computer.clone()), "os": device::os_key() })
    }

    /// POST /api/devices/pair/start with this key. A key the Server already paired from this machine (its approval was missed) is told its device id.
    fn ask_pairing(&self, origin: &str, key: &DeviceKey, name: &str) -> Result<PairAsk, Refusal> {
        let body = json!({ "name": name, "os": device::os_key(), "publicKey": key.public_key() });
        let (status, text) = self.http.call("POST", &format!("{origin}/api/devices/pair/start"), Some(&body.to_string())).map_err(|e| Refusal::new("unreachable", e))?;
        match device::answer(status, &text) {
            Ok(v) => {
                let request_id = v.get("requestId").and_then(|x| x.as_str()).filter(|s| device::is_id(s, 8, 64)).map(String::from);
                let code = v.get("code").and_then(|x| x.as_str()).filter(|c| c.len() <= 16 && c.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-')).map(String::from);
                match (request_id, code) {
                    (Some(request_id), Some(code)) => Ok(PairAsk::Pending { request_id, code, expires_at: v.get("expiresAt").cloned().unwrap_or(Value::Null) }),
                    _ => Err(Refusal::new("bad_answer", "The Server's answer had no pairing code.")),
                }
            }
            Err(r) if r.code == "already_paired" => {
                let id = serde_json::from_str::<Value>(&text).ok().and_then(|v| v.get("deviceId").and_then(|d| d.as_str()).map(String::from)).filter(|s| device::is_id(s, 8, 64));
                id.map(PairAsk::Paired).ok_or(r)
            }
            Err(r) => Err(r),
        }
    }

    pub fn link_start(&self, address: &str, name: &str) -> Result<Value, Refusal> {
        let origin = self.origin_of(address)?;
        let op = self.op(&origin);
        let _one = op.lock().unwrap_or_else(|p| p.into_inner());
        let old = self.entry(&origin);
        if old.as_ref().map(|e| e.state) == Some(LinkState::Linked) {
            return Err(Refusal::new("already_linked", "This computer is already linked to that Server."));
        }
        if old.is_none() && self.lock().entries.len() >= device::MAX_SERVERS {
            return Err(Refusal::new("too_many", format!("At most {} Servers can be linked.", device::MAX_SERVERS)));
        }
        // a request still waiting asks again with the same key (the Server replaces its own request); otherwise a new key
        let key = match old.as_ref().filter(|e| e.state == LinkState::Pending) {
            Some(_) => self.key(&origin)?,
            None => None,
        };
        let key = match key { Some(k) => k, None => DeviceKey::generate().map_err(|e| Refusal::new("keychain", e))? };
        self.keys.set(&origin, &key.secret()).map_err(|e| Refusal::new("keychain", format!("The OS keychain did not keep the device key: {e}")))?;
        let name = device::device_name(name, self.computer.clone());
        let asked = match self.ask_pairing(&origin, &key, &name) {
            Ok(a) => a,
            Err(e) => {
                // a waiting request that could not be asked again is dropped; a revoked entry stays (it still says why)
                if old.as_ref().map(|e| e.state) == Some(LinkState::Pending) { self.remove_entry(&origin); }
                let _ = self.keys.delete(&origin);
                return Err(e);
            }
        };
        self.lock().tokens.forget(&origin);
        let base = Entry { origin: origin.clone(), name: device::server_name(&origin), state: LinkState::Pending, device_id: None, request_id: None, code: None, device: Some(name.clone()), since: (self.now)() };
        match asked {
            PairAsk::Pending { request_id, code, expires_at } => {
                self.set_entry(Entry { request_id: Some(request_id), code: Some(code.clone()), ..base });
                Ok(json!({ "origin": origin, "code": code, "name": name, "expiresAt": expires_at }))
            }
            PairAsk::Paired(id) => {
                self.set_entry(Entry { state: LinkState::Linked, device_id: Some(id), ..base });
                Ok(json!({ "origin": origin, "code": Value::Null, "name": name, "linked": true }))
            }
        }
    }

    pub fn link_status(&self, origin: &str) -> Result<Value, Refusal> {
        let origin = self.origin_of(origin)?;
        let op = self.op(&origin);
        let _one = op.lock().unwrap_or_else(|p| p.into_inner());
        let Some(e) = self.entry(&origin) else { return Err(Refusal::new("not_linked", "That Server is not linked.")) };
        let Some(rid) = e.request_id.clone().filter(|_| e.state == LinkState::Pending) else { return Ok(json!({ "state": e.state })) };
        let gone = |state: &str| -> Result<Value, Refusal> {
            let _ = self.keys.delete(&origin);
            self.remove_entry(&origin);
            Ok(json!({ "state": state }))
        };
        let v = match self.get(&origin, &format!("/api/devices/pair/status?id={rid}")) {
            Ok(v) => v,
            Err(r) if r.code == "not_found" => {
                // the Server no longer has the request (it was answered more than 10 minutes ago, or the Server restarted): ask again with the same key. A device
                // it already paired is told its id; otherwise a new request (and code) waits. Nothing is deleted on a not_found alone: the approval may have happened.
                let Some(key) = self.key(&origin)? else { return gone("expired") };
                let name = e.device.clone().unwrap_or_else(|| device::device_name("", self.computer.clone()));
                return match self.ask_pairing(&origin, &key, &name)? {
                    PairAsk::Paired(id) => {
                        self.set_entry(Entry { state: LinkState::Linked, device_id: Some(id), request_id: None, code: None, since: (self.now)(), ..e });
                        Ok(json!({ "state": "linked" }))
                    }
                    PairAsk::Pending { request_id, code, .. } => {
                        self.set_entry(Entry { request_id: Some(request_id), code: Some(code.clone()), ..e });
                        Ok(json!({ "state": "pending", "code": code }))
                    }
                };
            }
            Err(r) => return Err(r),
        };
        match v.get("state").and_then(|s| s.as_str()) {
            Some("approved") => {
                let Some(id) = v.get("deviceId").and_then(|x| x.as_str()).filter(|s| device::is_id(s, 8, 64)) else { return Err(Refusal::new("bad_answer", "The Server approved but sent no device id.")) };
                self.set_entry(Entry { state: LinkState::Linked, device_id: Some(id.to_string()), request_id: None, code: None, since: (self.now)(), ..e });
                Ok(json!({ "state": "linked" }))
            }
            Some("denied") => gone("denied"),
            Some("expired") => gone("expired"),
            _ => Ok(json!({ "state": "pending", "code": e.code })),
        }
    }

    fn linked(&self, origin: &str) -> Result<(String, String), Refusal> {
        let origin = self.origin_of(origin)?;
        match self.entry(&origin) {
            Some(Entry { state: LinkState::Linked, device_id: Some(id), .. }) => Ok((origin, id)),
            Some(Entry { state: LinkState::Revoked, .. }) => Err(Refusal::new("device_removed", "This Server removed this device")),
            _ => Err(Refusal::new("not_linked", "That Server is not linked.")),
        }
    }

    /// A signed proof for `purpose`: a new challenge, signed with the key. A Server that no longer knows the device makes it revoked here.
    fn proof(&self, origin: &str, id: &str, purpose: Purpose) -> Result<Value, Refusal> {
        let Some(key) = self.key(origin)? else {
            self.revoked_here(origin);
            return Err(Refusal::new("device_removed", "This computer's key for that Server is gone. Link again."));
        };
        let c = self.post(origin, "/api/devices/challenge", json!({ "deviceId": id }))?;
        let ch = c.get("challenge").and_then(|x| x.as_str()).filter(|s| device::is_id(s, 16, 128)).ok_or_else(|| Refusal::new("bad_answer", "The Server sent no challenge."))?;
        Ok(json!({ "deviceId": id, "challenge": ch, "signature": key.sign(purpose, id, ch) }))
    }

    fn take_token(&self, origin: &str, r: Result<Value, Refusal>) -> Result<Value, Refusal> {
        match r {
            Ok(v) => {
                let t = Token::from_answer(&v, (self.now)()).ok_or_else(|| Refusal::new("bad_answer", "The Server sent no access token."))?;
                self.lock().tokens.put(origin, t.clone());
                Ok(t.to_json())
            }
            Err(e) => {
                if e.code == "device_removed" { self.revoked_here(origin); }
                Err(e)
            }
        }
    }

    pub fn access_token(&self, origin: &str, fresh: bool) -> Result<Value, Refusal> {
        let (origin, id) = self.linked(origin)?;
        if !fresh {
            if let Some(t) = self.lock().tokens.get(&origin, (self.now)()) { return Ok(t.to_json()); }
        }
        let op = self.op(&origin);
        let _one = op.lock().unwrap_or_else(|p| p.into_inner());
        // a token another ask fetched while this one waited (fresh: the console saw the one it had refused, so only a newer one will do)
        let before = (self.now)();
        if let Some(t) = self.lock().tokens.get(&origin, before) {
            if !fresh { return Ok(t.to_json()); }
        }
        self.lock().tokens.forget(&origin);
        let p = self.proof(&origin, &id, Purpose::Token);
        let r = p.and_then(|p| self.post(&origin, "/api/devices/token", p));
        self.take_token(&origin, r)
    }

    /// A Sync token for the engine (scope "sync"), the same way as access_token: from memory, or by signing a new challenge. Not for the webview.
    pub fn sync_token(&self, origin: &str, fresh: bool) -> Result<Value, Refusal> {
        let (origin, id) = self.linked(origin)?;
        if !fresh {
            if let Some(t) = self.lock().sync_tokens.get(&origin, (self.now)()) { return Ok(t.to_json()); }
        }
        let op = self.op(&origin);
        let _one = op.lock().unwrap_or_else(|p| p.into_inner());
        if !fresh {
            if let Some(t) = self.lock().sync_tokens.get(&origin, (self.now)()) { return Ok(t.to_json()); }
        }
        self.lock().sync_tokens.forget(&origin);
        let r = self.proof(&origin, &id, Purpose::Token).and_then(|mut p| { p["scope"] = json!("sync"); self.post(&origin, "/api/devices/token", p) });
        match r {
            Ok(v) => {
                let t = Token::from_sync_answer(&v, (self.now)()).ok_or_else(|| Refusal::new("bad_answer", "The Server sent no Sync token."))?;
                self.lock().sync_tokens.put(&origin, t.clone());
                Ok(t.to_json())
            }
            Err(e) => {
                if e.code == "device_removed" { self.revoked_here(&origin); }
                Err(e)
            }
        }
    }

    pub fn reconfirm(&self, origin: &str, code: &str) -> Result<Value, Refusal> {
        let (origin, id) = self.linked(origin)?;
        let code = device::otp_code(code).ok_or_else(|| Refusal::new("fresh_code_required", "Enter the 6-digit code from the Server's authenticator app."))?;
        let op = self.op(&origin);
        let _one = op.lock().unwrap_or_else(|p| p.into_inner());
        let p = self.proof(&origin, &id, Purpose::Reconfirm);
        let r = p.and_then(|mut p| { p["code"] = json!(code); self.post(&origin, "/api/devices/reconfirm", p) });
        self.take_token(&origin, r)
    }

    pub fn unlink(&self, origin: &str) -> Result<Value, Refusal> {
        let origin = self.origin_of(origin)?;
        let op = self.op(&origin);
        let _one = op.lock().unwrap_or_else(|p| p.into_inner());
        self.keys.delete(&origin).map_err(|e| Refusal::new("keychain", format!("The OS keychain did not delete the device key: {e}")))?;
        self.remove_entry(&origin);
        Ok(json!({ "ok": true }))
    }
}

/// Owner-only on Linux and macOS (the file names Servers; the key file of the Linux fallback is a secret). Windows: the per-user app-data folder's ACL.
fn write_owner_only(p: &std::path::Path, text: &str) -> std::io::Result<()> {
    if let Some(d) = p.parent() { fs::create_dir_all(d)?; }
    let tmp = p.with_extension("tmp");
    {
        let mut o = fs::OpenOptions::new();
        o.write(true).create(true).truncate(true);
        #[cfg(unix)]
        { use std::os::unix::fs::OpenOptionsExt; o.mode(0o600); }
        use std::io::Write;
        let mut f = o.open(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
    }
    fs::rename(&tmp, p)
}

// ---- the real HTTP and keychain

struct UreqHttp(ureq::Agent);

impl UreqHttp {
    fn new() -> UreqHttp {
        // no redirects: an answer from somewhere else than the Server asked is no answer
        UreqHttp(ureq::AgentBuilder::new().timeout(HTTP_TIMEOUT).redirects(0).user_agent("byx-desktop").build())
    }
}

impl Http for UreqHttp {
    fn call(&self, method: &str, url: &str, body: Option<&str>) -> Result<(u16, String), String> {
        // X-Byx and JSON: what the Server's device routes ask of a POST (gate.js devicePostOk); no Origin (the shell is not a page)
        let req = self.0.request(method, url).set("X-Byx", "1").set("Accept", "application/json");
        let res = match body {
            Some(b) => req.set("Content-Type", "application/json").send_string(b),
            None => req.call(),
        };
        let r = match res {
            Ok(r) => r,
            Err(ureq::Error::Status(_, r)) => r,
            Err(e) => return Err(format!("Could not reach the Server: {}", e.kind())),
        };
        let status = r.status();
        let mut text = String::new();
        use std::io::Read;
        r.into_reader().take(64 * 1024).read_to_string(&mut text).map_err(|e| format!("The Server's answer could not be read: {e}"))?;
        Ok((status, text))
    }
}

struct KeychainKeys {
    /// KEYCHAIN_SERVICE in a shipped build (policy::keychain_service)
    service: String,
    /// Linux without a Secret Service: <app data>/device-keys/<hex of the origin>, owner-only
    #[cfg(all(unix, not(target_os = "macos")))]
    fallback: PathBuf,
}

impl KeychainKeys {
    fn entry(&self, origin: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&self.service, origin).map_err(|e| e.to_string())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    fn file(&self, origin: &str) -> PathBuf {
        self.fallback.join(crate::policy::hex(origin.as_bytes()))
    }

    /// The Linux fallback is used only when there is no Secret Service at all (not for a locked or refused one).
    #[cfg(all(unix, not(target_os = "macos")))]
    fn no_service(e: &keyring::Error) -> bool {
        matches!(e, keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_))
    }
}

impl Keys for KeychainKeys {
    fn get(&self, origin: &str) -> Result<Option<String>, String> {
        match self.entry(origin)?.get_password() {
            Ok(s) => Ok(Some(s)),
            Err(keyring::Error::NoEntry) => self.fallback_get(origin),
            #[cfg(all(unix, not(target_os = "macos")))]
            Err(e) if Self::no_service(&e) => self.fallback_get(origin),
            Err(e) => Err(e.to_string()),
        }
    }

    fn set(&self, origin: &str, secret: &str) -> Result<(), String> {
        match self.entry(origin)?.set_password(secret) {
            Ok(()) => Ok(()),
            #[cfg(all(unix, not(target_os = "macos")))]
            Err(e) if Self::no_service(&e) => write_owner_only(&self.file(origin), secret).map_err(|e| e.to_string()),
            Err(e) => Err(e.to_string()),
        }
    }

    fn delete(&self, origin: &str) -> Result<(), String> {
        #[cfg(all(unix, not(target_os = "macos")))]
        { let _ = fs::remove_file(self.file(origin)); }
        match self.entry(origin)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            #[cfg(all(unix, not(target_os = "macos")))]
            Err(e) if Self::no_service(&e) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

impl KeychainKeys {
    #[cfg(all(unix, not(target_os = "macos")))]
    fn fallback_get(&self, origin: &str) -> Result<Option<String>, String> {
        match fs::read_to_string(self.file(origin)) {
            Ok(s) => Ok(Some(s.trim().to_string())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    #[cfg(not(all(unix, not(target_os = "macos"))))]
    fn fallback_get(&self, _origin: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
}

// ---- the commands (async: the network never blocks the window's thread)

type Shared<'a> = tauri::State<'a, Arc<Linked>>;

async fn blocking<T: Send + 'static>(l: &Arc<Linked>, f: impl FnOnce(&Linked) -> Result<T, Refusal> + Send + 'static) -> Result<T, Refusal> {
    let l = Arc::clone(l);
    tauri::async_runtime::spawn_blocking(move || f(&l)).await.unwrap_or_else(|_| Err(Refusal::new("failed", "The request stopped unexpectedly.")))
}

#[tauri::command]
pub async fn server_links(state: Shared<'_>) -> Result<Value, Refusal> {
    Ok(state.links())
}

#[tauri::command]
pub async fn server_link_start(state: Shared<'_>, address: String, name: String) -> Result<Value, Refusal> {
    blocking(&state, move |l| l.link_start(&address, &name)).await
}

#[tauri::command]
pub async fn server_link_status(state: Shared<'_>, origin: String) -> Result<Value, Refusal> {
    blocking(&state, move |l| l.link_status(&origin)).await
}

#[tauri::command]
pub async fn server_access_token(state: Shared<'_>, origin: String, fresh: bool) -> Result<Value, Refusal> {
    blocking(&state, move |l| l.access_token(&origin, fresh)).await
}

#[tauri::command]
pub async fn server_reconfirm(state: Shared<'_>, origin: String, code: String) -> Result<Value, Refusal> {
    blocking(&state, move |l| l.reconfirm(&origin, &code)).await
}

#[tauri::command]
pub async fn server_unlink(state: Shared<'_>, origin: String) -> Result<Value, Refusal> {
    blocking(&state, move |l| l.unlink(&origin)).await
}

/// The Linked Servers' share of policy::COMMANDS (commands.in lists the same names for the capability). Debug and test builds only, as that list is.
#[cfg(any(debug_assertions, test))]
pub const COMMANDS: [&str; 6] = ["server_links", "server_link_start", "server_link_status", "server_access_token", "server_reconfirm", "server_unlink"];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::device::wire;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64U;
    use base64::Engine as _;
    use ed25519_dalek::{Signature, Verifier, VerifyingKey};
    use std::sync::atomic::{AtomicU64, Ordering};

    static CLOCK: AtomicU64 = AtomicU64::new(1_000_000);
    fn clock() -> u64 { CLOCK.load(Ordering::SeqCst) }
    // One clock for the whole module, and tests run in parallel: a test that reads or moves it holds this, or another's fetch_add expires its token halfway.
    static CLOCK_LOCK: Mutex<()> = Mutex::new(());
    fn hold_clock() -> std::sync::MutexGuard<'static, ()> { CLOCK_LOCK.lock().unwrap_or_else(|e| e.into_inner()) }      // (a failed test must not fail the rest)

    const O: &str = "https://byx.example.ts.net";

    /// A Server in memory: the device API of devices.js, cut down to what the shell's flow meets. It knows the routes and the proof text from the wire fixture only.
    #[derive(Default)]
    struct World {
        public_key: Option<String>,
        state: String,
        paired: bool,
        challenges: Vec<String>,
        n: u64,
        reconfirm_due: bool,
        calls: Vec<String>,
        offline: bool,
    }

    #[derive(Clone, Default)]
    struct FakeServer(Arc<Mutex<World>>);

    impl Http for FakeServer {
        fn call(&self, method: &str, url: &str, body: Option<&str>) -> Result<(u16, String), String> {
            let mut w = self.0.lock().unwrap();
            if w.offline { return Err("Could not reach the Server: Dns".into()); }
            let path = url.strip_prefix(O).expect("only the Server asked");
            w.calls.push(format!("{method} {}", path.split('?').next().unwrap()));
            let b: Value = body.map(|b| serde_json::from_str(b).unwrap()).unwrap_or_default();
            let ok = |v: Value| -> Result<(u16, String), String> { Ok((200, v.to_string())) };
            let no = |s: u16, code: &str| -> Result<(u16, String), String> { Ok((s, json!({ "ok": false, "code": code, "error": code }).to_string())) };
            let verify = |w: &World, purpose: &str, b: &Value| -> bool {
                let pk: [u8; 32] = B64U.decode(w.public_key.as_ref().unwrap()).unwrap().try_into().unwrap();
                let sig: [u8; 64] = match B64U.decode(b["signature"].as_str().unwrap_or("")).ok().and_then(|s| s.try_into().ok()) { Some(s) => s, None => return false };
                let text = wire::proof(purpose, b["deviceId"].as_str().unwrap(), b["challenge"].as_str().unwrap());
                VerifyingKey::from_bytes(&pk).unwrap().verify(text.as_bytes(), &Signature::from_bytes(&sig)).is_ok() && w.challenges.contains(&b["challenge"].as_str().unwrap().to_string())
            };
            let route = wire::route_name(path.split('?').next().unwrap());
            match (method, route.as_str()) {
                ("POST", "pairStart") => {
                    assert_eq!(b["os"], device::os_key());
                    if w.paired && w.public_key.as_deref() == b["publicKey"].as_str() {
                        return Ok((409, json!({ "ok": false, "code": "already_paired", "error": "already paired", "deviceId": "dev1234567" }).to_string()));
                    }
                    w.public_key = Some(b["publicKey"].as_str().unwrap().to_string());
                    w.state = "pending".into();
                    ok(json!({ "ok": true, "requestId": "req1234567", "code": "4F7-K2Q", "expiresAt": 9 }))
                }
                ("GET", "pairStatus") => {
                    if w.state == "forgotten" { return no(404, "not_found"); }
                    assert!(path.ends_with("?id=req1234567"));
                    if w.state == "approved" { ok(json!({ "ok": true, "state": "approved", "deviceId": "dev1234567" })) } else { ok(json!({ "ok": true, "state": w.state })) }
                }
                ("POST", "challenge") => {
                    w.n += 1;
                    let c = format!("challenge-number-{:04}", w.n);
                    w.challenges.push(c.clone());
                    ok(json!({ "ok": true, "challenge": c }))
                }
                ("POST", "token") | ("POST", "reconfirm") => {
                    let re = route == "reconfirm";
                    if !w.paired { return no(401, "device_removed"); }
                    if !verify(&w, if re { "reconfirm" } else { "token" }, &b) { return no(401, "bad_proof"); }
                    if re && b["code"] != "123456" { return no(403, "fresh_code_required"); }
                    if re { w.reconfirm_due = false; } else if w.reconfirm_due { return no(403, "reconfirm_required"); }
                    w.n += 1;
                    let kind = if b["scope"] == "sync" { "byxs1" } else { "byxd1" };
                    ok(json!({ "ok": true, "token": format!("{kind}.dev1234567.{}.n.mac", w.n), "expiresAt": clock() + device::TOKEN_MS, "reconfirmBy": 7 }))
                }
                _ => no(404, "not_found"),
            }
        }
    }

    #[derive(Clone, Default)]
    struct MemKeys(Arc<Mutex<HashMap<String, String>>>);

    impl Keys for MemKeys {
        fn get(&self, o: &str) -> Result<Option<String>, String> { Ok(self.0.lock().unwrap().get(o).cloned()) }
        fn set(&self, o: &str, s: &str) -> Result<(), String> { self.0.lock().unwrap().insert(o.into(), s.into()); Ok(()) }
        fn delete(&self, o: &str) -> Result<(), String> { self.0.lock().unwrap().remove(o); Ok(()) }
    }

    fn setup() -> (Linked, FakeServer, MemKeys) {
        let (s, k) = (FakeServer::default(), MemKeys::default());
        (Linked::new(Box::new(s.clone()), Box::new(k.clone()), None, clock, Some("LAPTOP".into())), s, k)
    }

    fn linked() -> (Linked, FakeServer, MemKeys) {
        let (l, s, k) = setup();
        l.link_start("byx.example.ts.net", "").unwrap();
        { let mut w = s.0.lock().unwrap(); w.state = "approved".into(); w.paired = true; }
        assert_eq!(l.link_status(O).unwrap()["state"], "linked");
        (l, s, k)
    }

    #[test]
    fn link_shows_the_code_then_waits_for_approval() {
        let _clock = hold_clock();
        let (l, s, k) = setup();
        let st = l.link_start("https://BYX.example.ts.net/", "").unwrap();
        assert_eq!(st["code"], "4F7-K2Q");
        assert_eq!(st["origin"], O);
        assert_eq!(st["name"], "LAPTOP", "this computer's name when none is typed");
        let secret = k.get(O).unwrap().expect("the key is in the keychain");
        assert_eq!(DeviceKey::from_secret(&secret).unwrap().public_key(), s.0.lock().unwrap().public_key.clone().unwrap(), "the Server got the public half");
        assert_eq!(l.link_status(O).unwrap()["state"], "pending");
        let shown = l.links();
        assert_eq!(shown["servers"][0]["state"], "pending");
        assert_eq!(shown["servers"][0]["code"], "4F7-K2Q");
        assert!(!shown.to_string().contains(&secret), "no key in what the console sees");
        s.0.lock().unwrap().state = "approved".into();
        assert_eq!(l.link_status(O).unwrap()["state"], "linked");
        assert_eq!(l.links()["servers"][0]["state"], "linked");
        assert_eq!(l.link_start(O, "").unwrap_err().code, "already_linked");
    }

    #[test]
    fn a_denied_or_expired_request_deletes_the_key() {
        let _clock = hold_clock();
        for end in ["denied", "expired"] {
            let (l, s, k) = setup();
            l.link_start(O, "Laptop").unwrap();
            s.0.lock().unwrap().state = end.into();
            assert_eq!(l.link_status(O).unwrap()["state"], end);
            assert_eq!(k.get(O).unwrap(), None);
            assert_eq!(l.links()["servers"].as_array().unwrap().len(), 0);
        }
    }

    #[test]
    fn an_approval_the_desktop_missed_is_found_again() {
        let _clock = hold_clock();
        // approved while the app was closed, and the Server has since dropped the answered request (or restarted): the same key asks again and is told its id
        let (l, s, k) = setup();
        l.link_start(O, "Laptop").unwrap();
        let key = k.get(O).unwrap();
        { let mut w = s.0.lock().unwrap(); w.paired = true; w.state = "forgotten".into(); }
        assert_eq!(l.link_status(O).unwrap()["state"], "linked");
        assert_eq!(k.get(O).unwrap(), key, "the same key, never deleted on a not_found");
        assert!(l.access_token(O, false).is_ok());
        // a request that really ran out: a new one waits, with its code
        let (l, s, k) = setup();
        l.link_start(O, "").unwrap();
        s.0.lock().unwrap().state = "forgotten".into();
        let st = { let r = l.link_status(O); s.0.lock().unwrap().state = "pending".into(); r.unwrap() };
        assert_eq!(st["state"], "pending");
        assert_eq!(st["code"], "4F7-K2Q");
        assert!(k.get(O).unwrap().is_some());
        // Link again on a waiting entry whose approval was missed: linked at once
        { let mut w = s.0.lock().unwrap(); w.paired = true; }
        assert_eq!(l.link_start(O, "").unwrap()["linked"], true);
        assert_eq!(l.links()["servers"][0]["state"], "linked");
    }

    #[test]
    fn only_ts_net_addresses() {
        let _clock = hold_clock();
        let (l, s, _) = setup();
        assert_eq!(l.link_start("https://evil.example.com", "").unwrap_err().code, "bad_address");
        assert!(s.0.lock().unwrap().calls.is_empty(), "nothing was asked");
    }

    #[test]
    fn the_token_is_signed_for_then_kept_in_memory() {
        let _clock = hold_clock();
        let (l, s, _) = linked();
        let t = l.access_token(O, false).unwrap();
        assert!(t["token"].as_str().unwrap().starts_with("byxd1."));
        assert_eq!(t["expiresAt"], clock() + device::TOKEN_MS);
        let calls = s.0.lock().unwrap().calls.len();
        assert_eq!(l.access_token(O, false).unwrap(), t, "from the cache");
        assert_eq!(s.0.lock().unwrap().calls.len(), calls, "no request for a cached token");
        let fresh = l.access_token(O, true).unwrap();
        assert_ne!(fresh["token"], t["token"], "fresh: a new one");
        CLOCK.fetch_add(device::TOKEN_MS, Ordering::SeqCst);
        let later = l.access_token(O, false).unwrap();
        assert_ne!(later["token"], fresh["token"], "after 15 minutes: a new one");
    }

    #[test]
    fn the_sync_token_is_its_own_scope_and_kept_apart() {
        let _clock = hold_clock();
        let (l, s, _) = linked();
        let app = l.access_token(O, false).unwrap();
        let sync = l.sync_token(O, false).unwrap();
        assert!(sync["token"].as_str().unwrap().starts_with("byxs1."), "a Sync token");
        assert_ne!(sync["token"], app["token"]);
        let calls = s.0.lock().unwrap().calls.len();
        assert_eq!(l.sync_token(O, false).unwrap(), sync, "from memory");
        assert_eq!(l.access_token(O, false).unwrap(), app, "the app's token is not replaced by it");
        assert_eq!(s.0.lock().unwrap().calls.len(), calls);
        assert_ne!(l.sync_token(O, true).unwrap()["token"], sync["token"], "fresh: a new one");
        // a Server that answers an app token where a Sync token was asked: refused, not handed to the engine
        s.0.lock().unwrap().paired = false;
        assert_eq!(l.sync_token(O, true).unwrap_err().code, "device_removed");
        assert_eq!(l.links()["servers"][0]["state"], "revoked", "believed from the Server's answer, as for the app's token");
        assert_eq!(l.sync_token(O, false).unwrap_err().code, "device_removed", "and nothing is left in memory");
        assert_eq!(l.sync_token("https://other.example.ts.net", false).unwrap_err().code, "not_linked");
    }

    #[test]
    fn a_revoked_device_is_believed_from_the_servers_answer_only() {
        let _clock = hold_clock();
        let (l, s, k) = linked();
        l.access_token(O, false).unwrap();
        s.0.lock().unwrap().paired = false;
        // the cached token is still handed out: a request with it gets the 401 that sends the console back with fresh
        assert!(l.access_token(O, false).is_ok());
        let e = l.access_token(O, true).unwrap_err();
        assert_eq!(e.code, "device_removed");
        assert_eq!(k.get(O).unwrap(), None, "the key is deleted");
        assert_eq!(l.links()["servers"][0]["state"], "revoked");
        assert_eq!(l.access_token(O, false).unwrap_err().code, "device_removed", "no token from memory either");
        // Link again: a new key, a new request
        let old = s.0.lock().unwrap().public_key.clone();
        l.link_start(O, "").unwrap();
        assert_ne!(s.0.lock().unwrap().public_key, old);
        assert_eq!(l.links()["servers"][0]["state"], "pending");
    }

    #[test]
    fn the_30_day_re_confirm_needs_a_fresh_code() {
        let _clock = hold_clock();
        let (l, s, _) = linked();
        s.0.lock().unwrap().reconfirm_due = true;
        assert_eq!(l.access_token(O, false).unwrap_err().code, "reconfirm_required");
        assert_eq!(l.links()["servers"][0]["state"], "linked", "still linked");
        assert_eq!(l.reconfirm(O, "12345").unwrap_err().code, "fresh_code_required", "not a code: never sent");
        assert_eq!(l.reconfirm(O, "000000").unwrap_err().code, "fresh_code_required");
        let t = l.reconfirm(O, "123 456").unwrap();
        assert!(t["token"].as_str().unwrap().starts_with("byxd1."));
        assert_eq!(l.access_token(O, false).unwrap(), t, "the re-confirm's token is cached");
    }

    #[test]
    fn the_shell_asks_every_route_of_the_wire_fixture_and_no_other() {
        let _clock = hold_clock();
        let (l, s, _) = linked();
        l.access_token(O, false).unwrap();
        l.sync_token(O, false).unwrap();
        l.reconfirm(O, "123456").unwrap();
        let mut asked: Vec<String> = s.0.lock().unwrap().calls.iter().map(|c| c.split(' ').nth(1).unwrap().to_string()).collect();
        asked.sort();
        asked.dedup();
        let mut want = wire::shell_routes();
        want.sort();
        assert_eq!(asked, want);
    }

    #[test]
    fn unreachable_and_unlink() {
        let _clock = hold_clock();
        let (l, s, k) = linked();
        s.0.lock().unwrap().offline = true;
        assert_eq!(l.access_token(O, false).unwrap_err().code, "unreachable");
        assert_eq!(l.links()["servers"][0]["state"], "linked", "offline is not revoked");
        assert!(k.get(O).unwrap().is_some());
        l.unlink(O).unwrap();
        assert_eq!(k.get(O).unwrap(), None);
        assert_eq!(l.access_token(O, false).unwrap_err().code, "not_linked");
    }

    #[test]
    fn a_lost_key_reads_as_removed() {
        let _clock = hold_clock();
        let (l, _, k) = linked();
        k.delete(O).unwrap();
        assert_eq!(l.access_token(O, false).unwrap_err().code, "device_removed");
        assert_eq!(l.links()["servers"][0]["state"], "revoked");
    }

    #[test]
    fn the_list_survives_a_restart_without_keys_or_tokens() {
        let _clock = hold_clock();
        let dir = std::env::temp_dir().join(format!("byx-linked-{}", std::process::id()));
        let (s, k) = (FakeServer::default(), MemKeys::default());
        let l = Linked::new(Box::new(s.clone()), Box::new(k.clone()), Some(dir.join("linked-servers.json")), clock, None);
        l.link_start(O, "").unwrap();
        { let mut w = s.0.lock().unwrap(); w.state = "approved".into(); w.paired = true; }
        l.link_status(O).unwrap();
        let tok = l.access_token(O, false).unwrap();
        let text = fs::read_to_string(dir.join("linked-servers.json")).unwrap();
        assert!(text.contains("dev1234567") && !text.contains(tok["token"].as_str().unwrap()) && !text.contains(&k.get(O).unwrap().unwrap()));
        let again = Linked::new(Box::new(s.clone()), Box::new(k.clone()), Some(dir.join("linked-servers.json")), clock, None);
        assert_eq!(again.links()["servers"][0]["state"], "linked");
        assert_ne!(again.access_token(O, false).unwrap()["token"], tok["token"], "tokens were in memory only");
        let _ = fs::remove_dir_all(&dir);
    }

    /// The real OS keychain (Credential Manager, Keychain, Secret Service): `cargo test -- --ignored` on a machine with one. Leaves nothing behind.
    #[test]
    #[ignore]
    fn the_os_keychain_keeps_and_deletes_a_key() {
        let k = KeychainKeys {
            service: KEYCHAIN_SERVICE.to_string(),
            #[cfg(all(unix, not(target_os = "macos")))]
            fallback: std::env::temp_dir().join("byx-keychain-test"),
        };
        let o = "https://byx-keychain-test.example.ts.net";
        let key = DeviceKey::generate().unwrap();
        k.set(o, &key.secret()).unwrap();
        assert_eq!(k.get(o).unwrap().as_deref(), Some(key.secret().as_str()));
        k.delete(o).unwrap();
        assert_eq!(k.get(o).unwrap(), None);
        k.delete(o).unwrap();
    }

    #[test]
    fn the_commands_are_the_capabilitys() {
        let build = include_str!("../commands.in");
        let cap = include_str!("../capabilities/default.json");
        for c in COMMANDS {
            assert!(build.contains(&format!("\"{c}\"")), "commands.in lists {c}");
            assert!(cap.contains(&format!("\"allow-{}\"", c.replace('_', "-"))), "the capability allows {c}");
        }
    }
}
