#[cfg(not(target_arch = "wasm32"))]
mod connection;
#[cfg(not(target_arch = "wasm32"))]
mod endpoint;
#[cfg(not(target_arch = "wasm32"))]
mod runtime;
#[cfg(not(target_arch = "wasm32"))]
mod stream;

use nsh_core::prelude::*;

#[cfg(not(target_arch = "wasm32"))]
pub use crate::{
    connection::{MeshConnection, MeshPath},
    endpoint::{MeshEndpoint, MeshIncoming, MeshOpen, MeshPeer, MeshReach},
    stream::MeshStream,
};

const IROH: &str = "1.5.0";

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

#[cfg(test)]
mod tests {
    #[test]
    fn the_version_it_names_is_the_one_it_is_built_with() {
        let manifest = include_str!("../Cargo.toml");
        assert!(manifest.contains(&format!("iroh = {{ version = \"={}\"", super::IROH)), "Cargo.toml pins another iroh than lib.rs names");
    }
}
