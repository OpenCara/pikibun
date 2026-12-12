use std::{
    cell::{Cell, RefCell},
    collections::BTreeSet,
    future::Future,
    net::SocketAddr,
    pin::Pin,
    rc::Rc,
    str::FromStr,
};

use iroh::{
    EndpointAddr, EndpointId, RelayConfig, RelayMap, RelayMode, RelayUrl, SecretKey, TransportAddr, Watcher,
    endpoint::{self, QuicTransportConfig, VarInt, presets},
};
use js_sys::{Array, Function, Object, Promise, Reflect, Uint8Array};
use n0_future::{StreamExt, task};
use tokio::sync::{Mutex, Notify};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::future_to_promise;

#[wasm_bindgen(start)]
fn start() {
    console_error_panic_hook::set_once();
}

fn fail(error: impl std::fmt::Debug) -> JsValue {
    JsError::new(&format!("{error:?}")).into()
}

fn refuse(message: &str) -> JsValue {
    JsError::new(message).into()
}

fn code(value: u32) -> VarInt {
    VarInt::from_u32(value)
}

fn set(object: &Object, key: &str, value: &JsValue) {
    let _ = Reflect::set(object, &JsValue::from_str(key), value);
}

fn reach(address: &EndpointAddr) -> JsValue {
    let object = Object::new();
    let direct = Array::new();
    for item in &address.addrs {
        match item {
            TransportAddr::Relay(url) => set(&object, "relay", &JsValue::from_str(url.as_str())),
            TransportAddr::Ip(socket) => {
                direct.push(&JsValue::from_str(&socket.to_string()));
            }
            _ => {}
        }
    }
    set(&object, "direct", &direct);
    object.into()
}

fn peer(key: &[u8], relay: Option<String>, direct: Vec<String>) -> Result<EndpointAddr, JsValue> {
    let key: [u8; 32] = key
        .try_into()
        .map_err(|_| refuse("An endpoint's key is 32 bytes"))?;
    let id = EndpointId::from_bytes(&key).map_err(fail)?;
    let mut addrs = BTreeSet::new();
    if let Some(relay) = relay {
        addrs.insert(TransportAddr::Relay(
            RelayUrl::from_str(&relay).map_err(fail)?,
        ));
    }
    for item in direct {
        addrs.insert(TransportAddr::Ip(
            SocketAddr::from_str(&item).map_err(fail)?,
        ));
    }
    Ok(EndpointAddr { id, addrs })
}

#[wasm_bindgen]
pub struct WasmEndpoint {
    inner: iroh::Endpoint,
    alpn: Vec<u8>,
}

#[wasm_bindgen]
impl WasmEndpoint {
    #[wasm_bindgen]
    pub async fn open(
        mut secret: Vec<u8>,
        alpn: Vec<u8>,
        relays: Vec<String>,
        default_relays: bool,
        streams: Option<u32>,
        tokens: Option<Vec<String>>,
    ) -> Result<WasmEndpoint, JsValue> {
        let key: Result<[u8; 32], _> = secret.as_slice().try_into();
        secret.fill(0);
        let key = key.map_err(|_| refuse("A secret key is 32 bytes"))?;
        let mode = if default_relays {
            RelayMode::Default
        } else if relays.is_empty() {
            return Err(refuse("A browser's endpoint needs a relay"));
        } else {
            let tokens = tokens.unwrap_or_default();
            if !tokens.is_empty() && tokens.len() != relays.len() {
                return Err(refuse("One token for each relay"));
            }
            let mut configs = Vec::with_capacity(relays.len());
            for (index, url) in relays.iter().enumerate() {
                let config = RelayConfig::from(RelayUrl::from_str(url).map_err(fail)?);
                configs.push(match tokens.get(index).filter(|token| !token.is_empty()) {
                    Some(token) => config.with_auth_token(token.clone()),
                    None => config,
                });
            }
            RelayMode::Custom(RelayMap::from_iter(configs))
        };
        let mut builder = endpoint::Builder::new(presets::Minimal)
            .secret_key(SecretKey::from_bytes(&key))
            .alpns(vec![alpn.clone()])
            .relay_mode(mode);
        if let Some(most) = streams {
            builder = builder.transport_config(
                QuicTransportConfig::builder()
                    .max_concurrent_bidi_streams(code(most))
                    .max_concurrent_uni_streams(code(0))
                    .build(),
            );
        }
        let inner = builder.bind().await.map_err(fail)?;
        Ok(WasmEndpoint { inner, alpn })
    }

    #[wasm_bindgen]
    pub fn key(&self) -> Uint8Array {
        Uint8Array::from(self.inner.id().as_bytes().as_slice())
    }

    #[wasm_bindgen]
    pub fn address(&self) -> JsValue {
        reach(&self.inner.addr())
    }

    #[wasm_bindgen]
    pub fn online(&self) -> Promise {
        let endpoint = self.inner.clone();
        future_to_promise(async move {
            endpoint.online().await;
            Ok(JsValue::UNDEFINED)
        })
    }

    #[wasm_bindgen(js_name = watchAddress)]
    pub fn watch_address(&self, changed: Function) -> WasmWatch {
        let endpoint = self.inner.clone();
        let watch = Rc::new(Watching {
            stopping: Notify::new(),
            stopped: Cell::new(false),
        });
        let watching = watch.clone();
        task::spawn(async move {
            let mut stream = endpoint.watch_addr().stream();
            loop {
                tokio::select! {
                    biased;
                    _ = watching.stopping.notified() => break,
                    next = stream.next() => {
                        if next.is_none() || watching.stopped.get() {
                            break;
                        }
                        let _ = changed.call0(&JsValue::NULL);
                    }
                }
            }
        });
        WasmWatch { watch }
    }

    #[wasm_bindgen]
    pub fn connect(
        &self,
        key: &[u8],
        relay: Option<String>,
        direct: Vec<String>,
    ) -> Result<Promise, JsValue> {
        let address = peer(key, relay, direct)?;
        let alpn = self.alpn.clone();
        let endpoint = self.inner.clone();
        Ok(future_to_promise(async move {
            let connection = endpoint.connect(address, &alpn).await.map_err(fail)?;
            Ok(WasmConnection { inner: connection }.into())
        }))
    }

    #[wasm_bindgen]
    pub fn accept(&self) -> Promise {
        let endpoint = self.inner.clone();
        future_to_promise(async move {
            Ok(match endpoint.accept().await {
                Some(incoming) => WasmIncoming {
                    inner: Cell::new(Some(incoming)),
                }
                .into(),
                None => JsValue::UNDEFINED,
            })
        })
    }

    #[wasm_bindgen]
    pub fn close(&self) -> Promise {
        let endpoint = self.inner.clone();
        future_to_promise(async move {
            endpoint.close().await;
            Ok(JsValue::UNDEFINED)
        })
    }
}

struct Watching {
    stopping: Notify,
    stopped: Cell<bool>,
}

#[wasm_bindgen]
pub struct WasmWatch {
    watch: Rc<Watching>,
}

#[wasm_bindgen]
impl WasmWatch {
    #[wasm_bindgen]
    pub fn stop(&self) {
        if !self.watch.stopped.replace(true) {
            self.watch.stopping.notify_one();
        }
    }
}

#[wasm_bindgen]
pub struct WasmIncoming {
    inner: Cell<Option<endpoint::Incoming>>,
}

#[wasm_bindgen]
impl WasmIncoming {
    #[wasm_bindgen]
    pub fn accept(&self) -> Promise {
        let taken = self.inner.take();
        future_to_promise(async move {
            let incoming = taken.ok_or_else(|| refuse("That connection was already taken"))?;
            let connection = incoming.accept().map_err(fail)?.await.map_err(fail)?;
            Ok(WasmConnection { inner: connection }.into())
        })
    }

    #[wasm_bindgen]
    pub fn refuse(&self) {
        if let Some(incoming) = self.inner.take() {
            incoming.refuse();
        }
    }
}

#[wasm_bindgen]
pub struct WasmConnection {
    inner: endpoint::Connection,
}

#[wasm_bindgen]
impl WasmConnection {
    #[wasm_bindgen]
    pub fn peer(&self) -> Uint8Array {
        Uint8Array::from(self.inner.remote_id().as_bytes().as_slice())
    }

    #[wasm_bindgen(js_name = limitStreams)]
    pub fn limit_streams(&self, most: u32) {
        self.inner.set_max_concurrent_bi_streams(code(most));
        self.inner.set_max_concurrent_uni_streams(code(0));
    }

    #[wasm_bindgen]
    pub fn open(&self) -> Promise {
        let connection = self.inner.clone();
        future_to_promise(async move {
            let (send, recv) = connection.open_bi().await.map_err(fail)?;
            Ok(WasmStream::new(send, recv).into())
        })
    }

    #[wasm_bindgen]
    pub fn accept(&self) -> Promise {
        let connection = self.inner.clone();
        future_to_promise(async move {
            let (send, recv) = connection.accept_bi().await.map_err(fail)?;
            Ok(WasmStream::new(send, recv).into())
        })
    }

    #[wasm_bindgen]
    pub fn path(&self) -> JsValue {
        let object = Object::new();
        let paths = self.inner.paths();
        let selected = paths.iter().find(|path| path.is_selected());
        let kind = match &selected {
            Some(path) if path.is_relay() => "relay",
            Some(path) if path.is_ip() => "direct",
            _ => "unknown",
        };
        set(&object, "kind", &JsValue::from_str(kind));
        if let Some(path) = selected {
            set(
                &object,
                "rttMs",
                &JsValue::from_f64((path.rtt().as_secs_f64() * 1000.0).round()),
            );
            match path.remote_addr() {
                TransportAddr::Relay(url) => {
                    set(&object, "address", &JsValue::from_str(url.as_str()))
                }
                TransportAddr::Ip(socket) => {
                    set(&object, "address", &JsValue::from_str(&socket.to_string()))
                }
                _ => {}
            }
        }
        object.into()
    }

    #[wasm_bindgen]
    pub fn closed(&self) -> Promise {
        let connection = self.inner.clone();
        future_to_promise(
            async move { Ok(JsValue::from_str(&connection.closed().await.to_string())) },
        )
    }

    #[wasm_bindgen]
    pub fn close(&self) {
        self.inner.close(code(0), &[]);
    }
}

struct Sending {
    stream: Mutex<endpoint::SendStream>,
    stopped: RefCell<Option<Pin<Box<dyn Future<Output = ()>>>>>,
    resetting: Notify,
    reset: Cell<Option<u32>>,
}

struct Receiving {
    stream: Mutex<endpoint::RecvStream>,
    stopping: Notify,
    stopped: Cell<Option<u32>>,
}

#[wasm_bindgen]
pub struct WasmStream {
    send: Rc<Sending>,
    recv: Rc<Receiving>,
}

impl WasmStream {
    fn new(send: endpoint::SendStream, recv: endpoint::RecvStream) -> Self {
        let stopped = send.stopped();
        Self {
            send: Rc::new(Sending {
                stream: Mutex::new(send),
                stopped: RefCell::new(Some(Box::pin(async move {
                    let _ = stopped.await;
                }))),
                resetting: Notify::new(),
                reset: Cell::new(None),
            }),
            recv: Rc::new(Receiving {
                stream: Mutex::new(recv),
                stopping: Notify::new(),
                stopped: Cell::new(None),
            }),
        }
    }
}

#[wasm_bindgen]
impl WasmStream {
    #[wasm_bindgen]
    pub fn write(&self, bytes: &[u8]) -> Promise {
        let send = self.send.clone();
        let bytes = bytes.to_vec();
        future_to_promise(async move {
            if send.reset.get().is_some() {
                return Err(refuse("The stream was reset"));
            }
            let mut stream = send.stream.lock().await;
            let written = tokio::select! {
                biased;
                _ = send.resetting.notified() => None,
                written = stream.write_all(&bytes) => Some(written),
            };
            match written {
                None => {
                    if let Some(error_code) = send.reset.get() {
                        let _ = stream.reset(code(error_code));
                    }
                    Err(refuse("The stream was reset"))
                }
                Some(written) => {
                    written.map_err(fail)?;
                    Ok(JsValue::UNDEFINED)
                }
            }
        })
    }

    #[wasm_bindgen]
    pub fn finish(&self) -> Promise {
        let send = self.send.clone();
        future_to_promise(async move {
            send.stream.lock().await.finish().map_err(fail)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    #[wasm_bindgen]
    pub fn reset(&self, error_code: u32) {
        if self.send.reset.replace(Some(error_code)).is_some() {
            return;
        }
        match self.send.stream.try_lock() {
            Ok(mut stream) => {
                let _ = stream.reset(code(error_code));
            }
            Err(_) => self.send.resetting.notify_one(),
        }
    }

    #[wasm_bindgen]
    pub fn stopped(&self) -> Promise {
        let send = self.send.clone();
        future_to_promise(async move {
            let waiting = send.stopped.borrow_mut().take();
            match waiting {
                Some(stopped) => stopped.await,
                None => {
                    let stopped = send.stream.lock().await.stopped();
                    let _ = stopped.await;
                }
            }
            Ok(JsValue::UNDEFINED)
        })
    }

    #[wasm_bindgen]
    pub fn read(&self, most: u32) -> Promise {
        let recv = self.recv.clone();
        future_to_promise(async move {
            if recv.stopped.get().is_some() {
                return Err(refuse("The stream was stopped"));
            }
            let mut stream = recv.stream.lock().await;
            let mut buffer = vec![0u8; most as usize];
            let read = tokio::select! {
                biased;
                _ = recv.stopping.notified() => None,
                read = stream.read(&mut buffer) => Some(read),
            };
            match read {
                None => {
                    if let Some(error_code) = recv.stopped.get() {
                        let _ = stream.stop(code(error_code));
                    }
                    Err(refuse("The stream was stopped"))
                }
                Some(read) => Ok(match read.map_err(fail)? {
                    Some(length) => Uint8Array::from(&buffer[..length]).into(),
                    None => JsValue::UNDEFINED,
                }),
            }
        })
    }

    #[wasm_bindgen]
    pub fn stop(&self, error_code: u32) {
        if self.recv.stopped.replace(Some(error_code)).is_some() {
            return;
        }
        match self.recv.stream.try_lock() {
            Ok(mut stream) => {
                let _ = stream.stop(code(error_code));
            }
            Err(_) => self.recv.stopping.notify_one(),
        }
    }
}
