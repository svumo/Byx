//! The shell's own connection to its engine (spec 5 step 6): one /ws socket of the shell's, so a chat that needs the person raises a native OS notification
//! whether the window is open or Byx sits in the tray (closing the window destroys its webview, and the console with it). The engine's v2_notify messages
//! are the only ones it reads. An engine restart brings a new port and secret: it connects again to whichever engine is current.
use crate::engine::{Conn, Engine};
use crate::policy::{self, Notice};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tungstenite::client::IntoClientRequest;
use tungstenite::http::HeaderValue;
use tungstenite::Message;

/// Connect, ticket and handshake timeouts (all on loopback).
const IO_TIMEOUT: Duration = Duration::from_secs(5);
/// A socket that closes sooner than this counts as a failure, so an engine that keeps closing it is retried with a growing backoff, not every 0.5 s.
const SHORT_LIVED: Duration = Duration::from_secs(10);

/// Starts the connection thread. `on_notice` runs on that thread for every v2_notify; it decides whether to show it.
pub fn start(engine: Arc<Engine>, on_notice: impl Fn(Notice) + Send + 'static) {
    std::thread::Builder::new()
        .name("engine-notify".into())
        .spawn(move || {
            let mut fails = 0u32;
            // None: Quit
            while let Some(c) = engine.wait_connection(0) {
                let t0 = Instant::now();
                match session(&c, &on_notice) {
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

/// One connection, from the ticket to the socket closing (Ok: it was open and the engine closed it, as on a restart or Quit).
fn session(c: &Conn, on_notice: &impl Fn(Notice)) -> Result<(), String> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, c.port));
    let origin = policy::app_origin();
    let open = || -> Result<TcpStream, String> {
        let s = TcpStream::connect_timeout(&addr, IO_TIMEOUT).map_err(|e| format!("connect: {e}"))?;
        s.set_read_timeout(Some(IO_TIMEOUT)).and_then(|_| s.set_write_timeout(Some(IO_TIMEOUT))).map_err(|e| e.to_string())?;
        Ok(s)
    };
    let ticket = {
        let mut s = open()?;
        s.write_all(policy::ticket_request(c.port, &c.secret, origin).as_bytes()).map_err(|e| format!("ticket: {e}"))?;
        let mut buf = Vec::new();
        s.take(64 * 1024).read_to_end(&mut buf).map_err(|e| format!("ticket: {e}"))?;
        policy::ticket_from_response(&buf).ok_or("the engine gave no ticket")?
    };
    let stream = open()?;
    let mut req = format!("ws://127.0.0.1:{}/ws?ticket={ticket}", c.port).into_client_request().map_err(|e| e.to_string())?;
    req.headers_mut().insert("Origin", HeaderValue::from_static(origin));
    let (mut ws, _) = tungstenite::client::client(req, stream).map_err(|e| format!("handshake: {e}"))?;
    // the socket stays open while the engine runs: no read timeout from here on (the engine closing it, or dying, ends the read)
    let _ = ws.get_ref().set_read_timeout(None);
    loop {
        match ws.read() {
            Ok(m @ Message::Text(_)) => {
                if let Some(n) = m.to_text().ok().and_then(policy::notice) { on_notice(n); }
            }
            Ok(Message::Close(_)) => return Ok(()),
            Ok(_) => {}
            Err(tungstenite::Error::ConnectionClosed) | Err(tungstenite::Error::AlreadyClosed) => return Ok(()),
            // a reset (the engine was killed or crashed) ends the session like a close
            Err(tungstenite::Error::Io(_)) => return Ok(()),
            Err(e) => return Err(e.to_string()),
        }
    }
}
