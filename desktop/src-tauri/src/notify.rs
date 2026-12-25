//! The shell's own connection to its engine (spec 5 step 6): one /ws socket of the shell's, so a chat that needs the person raises a native OS notification
//! whether the window is open or Byx sits in the tray (closing the window destroys its webview, and the console with it). The engine's v2_notify messages
//! are the only ones it shows. It also answers the engine's desktop_sync_token_need (sync-desktop.js): a Sync token for one Linked Server from linked.rs, so
//! the engine's Sync gets its 15-minute tokens without ever holding the device key, and without the webview. An engine restart brings a new port and secret:
//! it connects again to whichever engine is current. It also asks the count of running chats that Quit's question needs (running_chats). The same socket carries
//! the engine's Open Chrome requests (chrome.rs), so a Sync token is asked on a thread of its own: a slow Server never holds those up.
use crate::engine::{Conn, Engine};
use crate::linked::Linked;
use crate::policy::{self, Notice, SyncNeed};
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};
use tungstenite::client::IntoClientRequest;
use tungstenite::http::HeaderValue;
use tungstenite::{Message, WebSocket};

/// Connect, ticket and handshake timeouts (all on loopback).
const IO_TIMEOUT: Duration = Duration::from_secs(5);
/// A socket that closes sooner than this counts as a failure, so an engine that keeps closing it is retried with a growing backoff, not every 0.5 s.
const SHORT_LIVED: Duration = Duration::from_secs(10);
/// How often the socket thread looks for a finished Sync token answer while one is being asked.
const REPLY_POLL: Duration = Duration::from_millis(50);

/// Starts the connection thread. `on_notice` runs on that thread for every v2_notify; it decides whether to show it. `linked` answers the engine's Sync token asks.
pub fn start(engine: Arc<Engine>, linked: Arc<Linked>, on_notice: impl Fn(Notice) + Send + 'static) {
    std::thread::Builder::new()
        .name("engine-notify".into())
        .spawn(move || {
            let mut fails = 0u32;
            // None: Quit
            while let Some(c) = engine.wait_connection(0) {
                let t0 = Instant::now();
                match session(&c, &on_notice, &linked) {
                    Ok(()) if t0.elapsed() >= SHORT_LIVED => fails = 0,
                    Ok(()) => fails = fails.saturating_add(1),
                    Err(e) => {
                        // one line per run of failures, so an engine that refuses keeps the log readable
                        if fails == 0 { engine.note_line(&format!("notifications: no connection to the engine ({e}); trying again")); }
                        fails = fails.saturating_add(1);
                    }
                }
                std::thread::sleep(policy::backoff(fails));
            }
        })
        .expect("byx desktop: could not start the notification connection");
}

/// A loopback connection to the engine, with the I/O timeouts set.
fn open(c: &Conn) -> Result<TcpStream, String> {
    let s = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, c.port)), IO_TIMEOUT).map_err(|e| format!("connect: {e}"))?;
    s.set_read_timeout(Some(IO_TIMEOUT)).and_then(|_| s.set_write_timeout(Some(IO_TIMEOUT))).map_err(|e| e.to_string())?;
    Ok(s)
}

/// One request on its own connection (Connection: close): the whole answer, at most 64 KiB.
fn http_once(c: &Conn, request: &str) -> Result<Vec<u8>, String> {
    let mut s = open(c)?;
    s.write_all(request.as_bytes()).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    s.take(64 * 1024).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

/// How many chats the engine runs (GET /api/local/running), for the question before Quit.
pub fn running_chats(c: &Conn) -> Result<u32, String> {
    let buf = http_once(c, &policy::running_request(c.port, &c.secret, policy::app_origin()))?;
    policy::running_from_response(&buf).ok_or_else(|| "the engine gave no count".to_string())
}

/// One connection, from the ticket to the socket closing (Ok: it was open and the engine closed it, as on a restart or Quit).
fn session(c: &Conn, on_notice: &impl Fn(Notice), linked: &Arc<Linked>) -> Result<(), String> {
    let origin = policy::app_origin();
    let ticket = {
        let buf = http_once(c, &policy::ticket_request(c.port, &c.secret, origin)).map_err(|e| format!("ticket: {e}"))?;
        policy::ticket_from_response(&buf).ok_or("the engine gave no ticket")?
    };
    let stream = open(c)?;
    let mut req = format!("ws://127.0.0.1:{}/ws?ticket={ticket}", c.port).into_client_request().map_err(|e| e.to_string())?;
    req.headers_mut().insert("Origin", HeaderValue::from_static(origin));
    let (ws, _) = tungstenite::client::client(req, stream).map_err(|e| format!("handshake: {e}"))?;
    // the socket stays open while the engine runs: no read timeout from here on (the engine closing it, or dying, ends the read)
    let _ = ws.get_ref().set_read_timeout(None);
    let linked = linked.clone();
    serve(ws, on_notice, move |need: &SyncNeed| {
        let r = linked.sync_token(&need.origin, need.fresh)
            .map(|t| (t["token"].as_str().unwrap_or("").to_string(), t["expiresAt"].as_u64().unwrap_or(0)))
            .map_err(|e| (e.code, e.error));
        policy::sync_reply(need, r)
    })
}

/// Sends one text message, blocking even while serve is polling.
fn send(ws: &mut WebSocket<TcpStream>, text: String) -> Result<(), String> {
    ws.get_ref().set_nonblocking(false).map_err(|e| e.to_string())?;
    ws.send(Message::text(text)).map_err(|e| e.to_string())
}

/// The open socket until it closes. `token` makes the whole answer to a Sync token ask and can take two Server requests, so it runs on a thread of its own and
/// hands the answer back; only this thread touches the socket. While an answer is due the socket is polled, not blocked on (a timed-out read is not safe to
/// repeat on every system).
fn serve(mut ws: WebSocket<TcpStream>, on_notice: &impl Fn(Notice), token: impl Fn(&SyncNeed) -> String + Send + 'static) -> Result<(), String> {
    let (jobs, queue) = mpsc::channel::<SyncNeed>();
    let (done, replies) = mpsc::channel::<String>();
    // ends by itself after this function returns: the job channel closes
    std::thread::Builder::new()
        .name("engine-sync-token".into())
        .spawn(move || {
            for need in queue {
                if done.send(token(&need)).is_err() { break; }
            }
        })
        .map_err(|e| format!("sync token thread: {e}"))?;
    let mut due = 0usize;
    loop {
        loop {
            match replies.try_recv() {
                Ok(reply) => {
                    due = due.saturating_sub(1);
                    send(&mut ws, reply).map_err(|e| format!("sync token answer: {e}"))?;
                }
                Err(mpsc::TryRecvError::Empty) => break,
                // the token thread is gone: nothing would ever count `due` down again. End the session; start() makes a new one.
                Err(mpsc::TryRecvError::Disconnected) => return Err("the sync token thread ended".into()),
            }
        }
        ws.get_ref().set_nonblocking(due > 0).map_err(|e| e.to_string())?;
        match ws.read() {
            Ok(m @ Message::Text(_)) => {
                let text = m.to_text().unwrap_or("");
                if let Some(n) = policy::notice(text) { on_notice(n); }
                else if let Some(reply) = crate::chrome::answer(text) { send(&mut ws, reply).map_err(|e| format!("chrome answer: {e}"))?; }
                else if let Some(need) = policy::sync_need(text) {
                    if jobs.send(need).is_ok() { due += 1; }
                }
            }
            Ok(Message::Close(_)) => return Ok(()),
            Ok(_) => {}
            // nothing to read yet, while polling
            Err(tungstenite::Error::Io(e)) if e.kind() == ErrorKind::WouldBlock => std::thread::sleep(REPLY_POLL),
            Err(tungstenite::Error::ConnectionClosed) | Err(tungstenite::Error::AlreadyClosed) => return Ok(()),
            // a reset (the engine was killed or crashed) ends the session like a close
            Err(tungstenite::Error::Io(_)) => return Ok(()),
            Err(e) => return Err(e.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn a_token_thread_that_dies_ends_the_session() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let (ended, result) = mpsc::channel();
        std::thread::spawn(move || {
            let stream = TcpStream::connect(addr).unwrap();
            let (ws, _) = tungstenite::client::client(format!("ws://{addr}/ws"), stream).unwrap();
            let _ = ended.send(serve(ws, &|_: Notice| {}, |_: &SyncNeed| -> String { panic!("token thread dies") }));
        });
        let (stream, _) = listener.accept().unwrap();
        let mut engine = tungstenite::accept(stream).unwrap();
        engine.send(Message::text(r#"{"type":"desktop_sync_token_need","rid":"st1","origin":"https://byx.example.ts.net"}"#)).unwrap();
        assert!(result.recv_timeout(Duration::from_secs(10)).expect("the session did not end").is_err());
    }

    #[test]
    fn a_slow_token_request_does_not_delay_the_chrome_answer() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let (release, held) = mpsc::channel::<()>();
        let shell = std::thread::spawn(move || {
            let stream = TcpStream::connect(addr).unwrap();
            let (ws, _) = tungstenite::client::client(format!("ws://{addr}/ws"), stream).unwrap();
            serve(ws, &|_: Notice| {}, move |need: &SyncNeed| {
                let _ = held.recv_timeout(Duration::from_secs(30));
                format!("token for {}", need.rid)
            })
        });
        let (stream, _) = listener.accept().unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let mut engine = tungstenite::accept(stream).unwrap();
        engine.send(Message::text(r#"{"type":"desktop_sync_token_need","rid":"st1","origin":"https://byx.example.ts.net"}"#)).unwrap();
        // already expired, so nothing is started
        engine.send(Message::text(r#"{"type":"desktop_chrome_open","rid":"ch1","folder":"Default","target":"open","expires":0}"#)).unwrap();
        assert!(engine.read().unwrap().to_text().unwrap().contains("desktop_chrome_opened"));
        release.send(()).unwrap();
        assert_eq!(engine.read().unwrap().to_text().unwrap(), "token for st1");
        drop(engine);
        let _ = shell.join();
    }
}
