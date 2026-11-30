use nsh_core::prelude::*;

/// Pikibun's mesh transport.
#[module]
pub struct Mesh;

#[module]
impl Mesh {
    /// The version of iroh this module was built with.
    pub fn iroh_version() -> String {
        "1.5.0".to_owned()
    }
}

#[native_module("pikibun-mesh")]
fn native(registry: &mut Registry) {
    registry.module::<Mesh>();
}
