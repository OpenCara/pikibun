use iroh::{
    TransportAddr,
    endpoint::{Connection, VarInt},
};
use nsh_core::prelude::*;

use crate::{
    runtime::{Failure, Held, run, runtime},
    stream::MeshStream,
};

/// The path a connection uses now.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct MeshPath {
    /// "direct", "relay" or "unknown".
    pub kind: String,
    /// Its round trip in milliseconds, where known.
    #[prop(skip_none)]
    pub rtt_ms: Option<f64>,
    /// The other side's address on it: an IP address and port, or the relay's URL.
    #[prop(skip_none)]
    pub address: Option<String>,
}

/// A connection to a peer, whose key iroh proved.
#[class]
pub struct MeshConnection {
    connection: Held<Connection>,
}

impl MeshConnection {
    pub(crate) fn new(connection: Connection) -> Self {
        Self { connection: Held::new(connection) }
    }
}

#[class]
impl MeshConnection {
    /// The other side's public key, 32 bytes.
    #[getter]
    pub fn peer(&self) -> Vec<u8> {
        self.connection.remote_id().as_bytes().to_vec()
    }

    /// From now on the peer may have at most `most` two-way streams open towards this side at once, and no one-way stream.
    pub fn limit_streams(&self, most: u32) {
        let _context = runtime().enter();
        self.connection.set_max_concurrent_bi_streams(VarInt::from_u32(most));
        self.connection.set_max_concurrent_uni_streams(VarInt::from_u32(0));
    }

    /// Opens a two-way stream.
    pub fn open(&self) -> Later<MeshStream> {
        let connection = Connection::clone(&self.connection);
        Later::new(run(async move {
            let (send, recv) = connection.open_bi().await.map_err(Failure::new)?;
            Ok(MeshStream::new(send, recv))
        }))
    }

    /// The next two-way stream the peer opened. Rejects once the connection is closed.
    pub fn accept(&self) -> Later<MeshStream> {
        let connection = Connection::clone(&self.connection);
        Later::new(run(async move {
            let (send, recv) = connection.accept_bi().await.map_err(Failure::new)?;
            Ok(MeshStream::new(send, recv))
        }))
    }

    /// The path in use.
    pub fn path(&self) -> MeshPath {
        let paths = self.connection.paths();
        match paths.iter().find(|path| path.is_selected()) {
            Some(path) => MeshPath {
                kind: if path.is_relay() { "relay" } else if path.is_ip() { "direct" } else { "unknown" }.to_owned(),
                rtt_ms: Some((path.rtt().as_secs_f64() * 1000.0).round()),
                address: match path.remote_addr() {
                    TransportAddr::Ip(socket) => Some(socket.to_string()),
                    TransportAddr::Relay(url) => Some(url.as_str().to_owned()),
                    _ => None,
                },
            },
            None => MeshPath { kind: "unknown".to_owned(), rtt_ms: None, address: None },
        }
    }

    /// Resolves, with why, when the connection is closed by either side.
    pub fn closed(&self) -> Later<String> {
        let closed = self.connection.weak_handle().closed();
        Later::new(run(async move {
            Ok(match closed.await {
                Some(closed) => closed.reason.to_string(),
                None => "The connection is gone".to_owned(),
            })
        }))
    }

    /// Why the connection closed, or null while it is open.
    pub fn close_reason(&self) -> Option<String> {
        self.connection.close_reason().map(|reason| reason.to_string())
    }

    /// Closes it now, with code 0 and no reason.
    pub fn close(&self) {
        let _context = runtime().enter();
        self.connection.close(VarInt::from_u32(0), &[]);
    }
}
