//! Native Shell 0.10.1's iOS runners call three of QuickJS's functions by names without the platform's `_`
//! (quickjs-jit-sys 0.15.1 keeps bindgen's verbatim link names, longbridge/nsh#6802), which the C archive doesn't
//! define, so the runner failed to link. These answer to those verbatim names and call the functions the archive
//! defines. Remove them once Native Shell builds with a quickjs-jit that has quickjs-jit/quickjs-jit#64; they are
//! unused, and harmless, from then on. docs/design/upstream-workarounds.md.

use core::ffi::{c_char, c_void};

unsafe extern "C" {
    #[link_name = "qjsjit_js_malloc"]
    fn archive_malloc(context: *mut c_void, size: usize) -> *mut c_void;
    #[link_name = "qjsjit_js_free"]
    fn archive_free(context: *mut c_void, pointer: *mut c_void);
    #[link_name = "qjsjit_js_strndup"]
    fn archive_strndup(context: *mut c_void, text: *const c_char, length: usize) -> *mut c_char;
}

#[unsafe(export_name = "\u{1}qjsjit_js_malloc")]
extern "C" fn verbatim_malloc(context: *mut c_void, size: usize) -> *mut c_void {
    unsafe { archive_malloc(context, size) }
}

#[unsafe(export_name = "\u{1}qjsjit_js_free")]
extern "C" fn verbatim_free(context: *mut c_void, pointer: *mut c_void) {
    unsafe { archive_free(context, pointer) }
}

#[unsafe(export_name = "\u{1}qjsjit_js_strndup")]
extern "C" fn verbatim_strndup(context: *mut c_void, text: *const c_char, length: usize) -> *mut c_char {
    unsafe { archive_strndup(context, text, length) }
}
