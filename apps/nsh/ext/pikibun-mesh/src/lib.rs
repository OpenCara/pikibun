#[cfg(not(target_arch = "wasm32"))]
mod connection;
#[cfg(not(target_arch = "wasm32"))]
mod endpoint;
#[cfg(target_os = "ios")]
mod ios_symbols;
#[cfg(not(target_arch = "wasm32"))]
mod networks;
#[cfg(not(target_arch = "wasm32"))]
mod runtime;
#[cfg(not(target_arch = "wasm32"))]
mod stream;

use nsh_core::prelude::*;

#[cfg(not(target_arch = "wasm32"))]
pub use crate::{
    connection::{MeshConnection, MeshPath},
    endpoint::{MeshEndpoint, MeshIncoming, MeshOpen, MeshPeer, MeshReach},
    networks::MeshNetwork,
    stream::MeshStream,
};

const IROH: &str = "1.6.0";

/// iroh for Pikibun's mesh: endpoints, their connections and streams.
#[module]
pub struct Mesh;

#[cfg(not(target_arch = "wasm32"))]
#[module]
impl Mesh {
    /// Whether this build carries iroh: every native one does, the web's doesn't.
    pub fn available() -> bool {
        true
    }

    /// The version of iroh this module was built with.
    pub fn iroh_version() -> String {
        IROH.to_owned()
    }

    /// The public key, 32 bytes, of the Ed25519 secret key `secret`, 32 bytes.
    pub fn public_key(secret: Vec<u8>) -> Result<Vec<u8>, JsError> {
        endpoint::public_key(&secret)
    }

    /// This device's IPv4 networks: each address of an interface that is up, but loopback ones, with its prefix and what the interface is. Hosts nearby are looked for on these.
    pub fn networks() -> Vec<MeshNetwork> {
        networks::list()
    }

    /// Opens an endpoint, or rejects where it can't. It never uses iroh's lookup service. Needs the network to every host (`capabilities.network.hosts` with `"*"`).
    pub fn open(options: MeshOpen, sys: System) -> Result<Later<MeshEndpoint>, JsError> {
        endpoint::open(options, sys)
    }
}

#[cfg(target_arch = "wasm32")]
#[module]
impl Mesh {
    /// Whether this build carries iroh: every native one does, the web's doesn't.
    pub fn available() -> bool {
        false
    }

    /// The version of iroh this module was built with.
    pub fn iroh_version() -> String {
        IROH.to_owned()
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[native_module("pikibun-mesh")]
fn native(registry: &mut Registry) {
    registry.module::<Mesh>().class::<MeshEndpoint>().class::<MeshIncoming>().class::<MeshConnection>().class::<MeshStream>();
}

#[cfg(target_arch = "wasm32")]
#[native_module("pikibun-mesh")]
fn native(registry: &mut Registry) {
    registry.module::<Mesh>();
}
