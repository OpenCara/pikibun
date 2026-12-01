use std::{
    future::Future,
    ops::{Deref, DerefMut},
    sync::OnceLock,
};

use nsh_core::prelude::JsError;
use tokio::{runtime::Runtime, task::JoinHandle};

pub(crate) const CODE: &str = "ERR_PIKIBUN_MESH";
pub(crate) const STOPPED: &str = "ERR_PIKIBUN_MESH_STOPPED";
pub(crate) const CLOSED: &str = "ERR_PIKIBUN_MESH_CLOSED";

pub(crate) fn runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("pikibun-mesh")
            .enable_all()
            .build()
            .expect("the mesh's runtime starts")
    })
}

#[derive(Debug, Clone)]
pub(crate) struct Failure {
    code: &'static str,
    message: String,
}

impl Failure {
    pub(crate) fn new(error: impl std::fmt::Display) -> Self {
        Self { code: CODE, message: error.to_string() }
    }

    pub(crate) fn coded(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

impl From<Failure> for JsError {
    fn from(failure: Failure) -> Self {
        JsError::Error(failure.message).with_code(failure.code)
    }
}

struct Abort<T>(JoinHandle<T>);

impl<T> Drop for Abort<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(crate) async fn run<T: Send + 'static>(
    work: impl Future<Output = Result<T, Failure>> + Send + 'static,
) -> Result<T, JsError> {
    let mut task = Abort(runtime().spawn(work));
    match (&mut task.0).await {
        Ok(result) => result.map_err(JsError::from),
        Err(error) => Err(Failure::new(format!("The mesh's task ended early: {error}")).into()),
    }
}

pub(crate) struct Held<T>(Option<T>);

impl<T> Held<T> {
    pub(crate) fn new(value: T) -> Self {
        Self(Some(value))
    }
}

impl<T> Deref for Held<T> {
    type Target = T;

    fn deref(&self) -> &T {
        self.0.as_ref().expect("held until dropped")
    }
}

impl<T> DerefMut for Held<T> {
    fn deref_mut(&mut self) -> &mut T {
        self.0.as_mut().expect("held until dropped")
    }
}

impl<T> Drop for Held<T> {
    fn drop(&mut self) {
        let _context = runtime().enter();
        drop(self.0.take());
    }
}
