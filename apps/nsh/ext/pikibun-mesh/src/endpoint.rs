use std::{
    cell::RefCell,
    net::SocketAddr,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, Ordering},
    },
};

use iroh::{
    Endpoint, EndpointAddr, PublicKey, RelayConfig, RelayMap, RelayMode, RelayUrl, SecretKey, TransportAddr, Watcher,
    endpoint::{Incoming, QuicTransportConfig, VarInt, presets},
};
use nsh_core::{element::Local, prelude::*};
use tokio::sync::watch;

use crate::{
    connection::MeshConnection,
    runtime::{CLOSED, Failure, Held, run, runtime},
};

const EVERY_HOST: &str = "https://peer.mesh.pikibun.invalid/";

/// What an endpoint is opened with.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct MeshOpen {
    /// 32 bytes: the Ed25519 secret key the endpoint is addressed by.
    pub secret: Vec<u8>,
    /// The one protocol the endpoint accepts and dials.
    pub alpn: String,
    /// The relays' addresses: null for iroh's public relays, and none for no relay.
    pub relays: Option<Vec<String>>,
    /// A token to present to each relay, in the order of relays, and an empty one for a relay given none. Left out, none.
    pub relay_tokens: Option<Vec<String>>,
    /// Where it listens, as `address:port`, when given.
    pub bind: Option<String>,
    /// The most two-way streams a peer may have open towards this endpoint at once, and then no one-way stream, from a connection's handshake on. Left out, a peer may open 100 of each before a connection's own limit holds it.
    pub streams: Option<u32>,
}

/// Where an endpoint is reached.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct MeshReach {
    /// Its relay's address, if it has one.
    #[prop(skip_none)]
    pub relay: Option<String>,
    /// Its own addresses, as `ip:port`.
    pub direct: Vec<String>,
}

/// A peer to dial: its key, and where it is reached.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct MeshPeer {
    /// Its public key, 32 bytes.
    pub key: Vec<u8>,
    /// Its relay's address, if it has one.
    pub relay: Option<String>,
    /// Its own addresses, as `ip:port`.
    pub direct: Vec<String>,
}

pub(crate) struct Shared {
    endpoint: Held<Endpoint>,
    alpn: Vec<u8>,
    changes: watch::Receiver<u32>,
    closing: AtomicBool,
}

impl Shared {
    fn close(&self) -> Option<Endpoint> {
        (!self.closing.swap(true, Ordering::SeqCst)).then(|| Endpoint::clone(&self.endpoint))
    }
}

impl Drop for Shared {
    fn drop(&mut self) {
        if let Some(endpoint) = self.close() {
            runtime().spawn(async move { endpoint.close().await });
        }
    }
}

#[derive(Default)]
pub(crate) struct Opened(RefCell<Vec<Weak<Shared>>>);

impl Local for Opened {
    fn close(&self) {
        for shared in self.0.borrow_mut().drain(..) {
            if let Some(endpoint) = shared.upgrade().and_then(|shared| shared.close()) {
                runtime().spawn(async move { endpoint.close().await });
            }
        }
    }
}

fn relay(text: &str) -> Result<RelayUrl, JsError> {
    text.parse().map_err(|_| JsError::Type("Invalid relay address".into()))
}

fn address(text: &str) -> Result<SocketAddr, JsError> {
    text.parse().map_err(|_| JsError::Type("Invalid address: it is written ip:port".into()))
}

fn key(bytes: &[u8]) -> Result<[u8; 32], JsError> {
    bytes.try_into().map_err(|_| JsError::Type("A device key is 32 bytes".into()))
}

pub(crate) fn public_key(secret: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(SecretKey::from_bytes(&key(secret)?).public().as_bytes().to_vec())
}

pub(crate) fn open(options: MeshOpen, sys: System) -> Result<Later<MeshEndpoint>, JsError> {
    if !sys.access.allows_http("GET", EVERY_HOST) {
        return Err(JsError::access_denied(
            "the mesh reaches peers at any address: grant `\"network\": { \"hosts\": [\"*\"] }` in capabilities in nsh.json",
            "network",
            "*",
        ));
    }
    sys.check_connection("pikibun-mesh")?;
    let secret = SecretKey::from_bytes(&key(&options.secret)?);
    if options.alpn.is_empty() || options.alpn.len() > 255 {
        return Err(JsError::Type("Invalid protocol name".into()));
    }
    let alpn = options.alpn.into_bytes();
    let tokens = options.relay_tokens.unwrap_or_default();
    let relays = match options.relays {
        None => RelayMode::Default,
        Some(list) if list.is_empty() => RelayMode::Disabled,
        Some(list) => {
            if !tokens.is_empty() && tokens.len() != list.len() {
                return Err(JsError::Type("relayTokens names one token for each relay".into()));
            }
            let mut configs = Vec::with_capacity(list.len());
            for (index, text) in list.iter().enumerate() {
                let config = RelayConfig::from(relay(text)?);
                configs.push(match tokens.get(index).filter(|token| !token.is_empty()) {
                    Some(token) => config.with_auth_token(token.clone()),
                    None => config,
                });
            }
            RelayMode::Custom(RelayMap::from_iter(configs))
        }
    };
    let bind = options.bind.as_deref().map(address).transpose()?;
    let streams = options.streams;
    let opened = sys.locals.get::<Opened>();
    Ok(Later::new(async move {
        let shared = run(async move {
            let mut builder = Endpoint::builder(presets::Minimal).relay_mode(relays).alpns(vec![alpn.clone()]).secret_key(secret);
            if let Some(bind) = bind {
                builder = builder.bind_addr(bind).map_err(Failure::new)?;
            }
            if let Some(streams) = streams {
                builder = builder.transport_config(
                    QuicTransportConfig::builder().max_concurrent_bidi_streams(VarInt::from_u32(streams)).max_concurrent_uni_streams(VarInt::from_u32(0)).build(),
                );
            }
            let endpoint = builder.bind().await.map_err(Failure::new)?;
            let (changed, changes) = watch::channel(0u32);
            let mut watcher = endpoint.watch_addr();
            tokio::spawn(endpoint.closed().run_until(async move {
                while watcher.updated().await.is_ok() {
                    changed.send_modify(|count| *count = count.wrapping_add(1));
                }
            }));
            Ok(Arc::new(Shared { endpoint: Held::new(endpoint), alpn, changes, closing: AtomicBool::new(false) }))
        })
        .await?;
        opened.0.borrow_mut().push(Arc::downgrade(&shared));
        Ok::<_, JsError>(MeshEndpoint { shared })
    }))
}

/// An iroh endpoint: this device in the mesh.
#[class]
pub struct MeshEndpoint {
    shared: Arc<Shared>,
}

#[class]
impl MeshEndpoint {
    /// The endpoint's public key, 32 bytes.
    #[getter]
    pub fn key(&self) -> Vec<u8> {
        self.shared.endpoint.id().as_bytes().to_vec()
    }

    /// Where it is reached now.
    pub fn address(&self) -> MeshReach {
        let address = self.shared.endpoint.addr();
        MeshReach {
            relay: address.relay_urls().next().map(|url| url.to_string()),
            direct: address.ip_addrs().map(|address| address.to_string()).collect(),
        }
    }

    /// Resolves with the count of the address's changes once it is past `after`, or with null once the endpoint is closed.
    pub fn address_changed(&self, after: u32) -> Later<Option<u32>> {
        let mut changes = self.shared.changes.clone();
        Later::new(run(async move { Ok(changes.wait_for(|count| *count != after).await.ok().map(|count| *count)) }))
    }

    /// Dials the peer with that key, at that relay and those addresses, and resolves with the connection once it is established.
    pub fn connect(&self, to: MeshPeer) -> Result<Later<MeshConnection>, JsError> {
        let id = PublicKey::from_bytes(&key(&to.key)?).map_err(|_| JsError::Type("That isn't a device key".into()))?;
        let mut reach = Vec::new();
        if let Some(text) = &to.relay {
            reach.push(TransportAddr::Relay(relay(text)?));
        }
        for text in &to.direct {
            reach.push(TransportAddr::Ip(address(text)?));
        }
        let shared = self.shared.clone();
        Ok(Later::new(run(async move {
            let connection = shared.endpoint.connect(EndpointAddr::from_parts(id, reach), &shared.alpn).await.map_err(Failure::new)?;
            Ok(MeshConnection::new(connection))
        })))
    }

    /// The next connection someone is opening, or null once the endpoint is closed.
    pub fn accept(&self) -> Later<Option<Instance<MeshIncoming>>> {
        let shared = self.shared.clone();
        Later::new(async move {
            let incoming = run(async move { Ok(shared.endpoint.accept().await) }).await?;
            Ok::<_, JsError>(incoming.map(|incoming| Instance::new(MeshIncoming { incoming: Mutex::new(Held::new(Some(incoming))) })))
        })
    }

    /// Resolves with true once the endpoint is connected to one of its relays, or with false after `timeout_ms` milliseconds while each refuses it or can't be reached.
    pub fn online(&self, timeout_ms: u32) -> Later<bool> {
        let shared = self.shared.clone();
        Later::new(run(async move {
            Ok(tokio::time::timeout(std::time::Duration::from_millis(u64::from(timeout_ms)), shared.endpoint.online()).await.is_ok())
        }))
    }

    /// Tells iroh that the device's network changed (another Wi-Fi, mobile data, back from sleep), so that it looks for its paths again at once. Resolves when it has been told.
    pub fn network_changed(&self) -> Later<()> {
        let shared = self.shared.clone();
        Later::new(run(async move {
            shared.endpoint.network_change().await;
            Ok(())
        }))
    }

    /// Closes every connection and the endpoint, and resolves when that is done.
    pub fn close(&self) -> Later<()> {
        let closing = self.shared.close();
        Later::new(run(async move {
            if let Some(endpoint) = closing {
                endpoint.close().await;
            }
            Ok(())
        }))
    }
}

/// A connection before its handshake.
#[class]
pub struct MeshIncoming {
    incoming: Mutex<Held<Option<Incoming>>>,
}

impl MeshIncoming {
    fn take(&self) -> Option<Incoming> {
        self.incoming.lock().ok().and_then(|mut held| held.take())
    }
}

#[class]
impl MeshIncoming {
    /// Finishes the handshake and resolves with the connection.
    pub fn accept(&self) -> Result<Later<MeshConnection>, JsError> {
        let incoming = self.take().ok_or_else(|| JsError::Error("That connection was already answered".into()).with_code(CLOSED))?;
        Ok(Later::new(run(async move {
            let connection = incoming.accept().map_err(Failure::new)?.await.map_err(Failure::new)?;
            Ok(MeshConnection::new(connection))
        })))
    }

    /// Turns it away without a handshake.
    pub fn refuse(&self) {
        if let Some(incoming) = self.take() {
            let _context = runtime().enter();
            incoming.refuse();
        }
    }
}
