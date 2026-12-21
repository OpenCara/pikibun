//! The terminal development host with the app's UI sets.
fn main() -> std::io::Result<()> {
    let mut options = nsh_platform_tui::AppOptions::default();
    options.ui_sets = vec![nsh_base::registry(), set_app_pikibun_mesh()];
    nsh_platform_tui::set_components(app_components);
    nsh_tui_host::main_with_options(options)
}

/// The UI set of the crate pikibun-mesh: the entry `#[native_module("…")]` makes in it.
fn set_app_pikibun_mesh() -> nsh_core::element::Registry {
    #[allow(unused_imports)]
    use app_pikibun_mesh::*;
    __nsh_native_module() // the crate pikibun-mesh (nsh.json "rust")
}

// Without the entry: nsh's stand-in, which fails the build saying what to add.
#[allow(unused_imports)]
use nsh_core::element::__private::no_native_module as __nsh_native_module;

/// The app's native components on this platform: what `#[native_components(tui)]` registers in its crates.
fn app_components(__nsh_components: &nsh_platform_tui::Components) {
    {
        #[allow(unused_imports)]
        use app_pikibun_mesh::*;
        __nsh_native_components_tui(__nsh_components); // the crate pikibun-mesh (nsh.json "rust")
    }
}

// Without the entry: nsh's stand-in, which registers nothing.
#[allow(unused_imports)]
use nsh_core::element::__private::no_native_components as __nsh_native_components_tui;
