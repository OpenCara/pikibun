use std::sync::Arc;

use iroh::endpoint::{RecvStream, SendStream, VarInt};
use nsh_core::prelude::*;
use tokio::sync::{Mutex, watch};

use crate::runtime::{CLOSED, Failure, Held, STOPPED, run, runtime};

const MOST: usize = 1024 * 1024;

struct SendHalf {
    stream: Mutex<Held<SendStream>>,
    reset: watch::Sender<Option<u32>>,
    stopped: watch::Receiver<Option<Result<Option<u32>, String>>>,
}

struct RecvHalf {
    stream: Mutex<Held<RecvStream>>,
    stop: watch::Sender<Option<u32>>,
}

fn code_of(code: VarInt) -> u32 {
    u32::try_from(code.into_inner()).unwrap_or(u32::MAX)
}

async fn set(signal: &mut watch::Receiver<Option<u32>>) -> u32 {
    let found = signal.wait_for(Option::is_some).await.ok().and_then(|value| *value);
    match found {
        Some(code) => code,
        None => std::future::pending().await,
    }
}

impl SendHalf {
    fn new(stream: SendStream) -> Arc<Self> {
        let waiting = stream.stopped();
        let (reset, _) = watch::channel(None);
        let (outcome, stopped) = watch::channel(None);
        tokio::spawn(async move {
            tokio::select! {
                result = waiting => {
                    let _ = outcome.send(Some(result.map(|code| code.map(code_of)).map_err(|error| error.to_string())));
                }
                _ = outcome.closed() => {}
            }
        });
        Arc::new(Self { stream: Mutex::new(Held::new(stream)), reset, stopped })
    }

    async fn write(self: Arc<Self>, bytes: Vec<u8>) -> Result<(), Failure> {
        let mut reset = self.reset.subscribe();
        let mut stream = tokio::select! {
            biased;
            _ = set(&mut reset) => return Err(Failure::coded(STOPPED, "The stream was reset")),
            stream = self.stream.lock() => stream,
        };
        tokio::select! {
            biased;
            code = set(&mut reset) => {
                let _ = stream.reset(VarInt::from_u32(code));
                Err(Failure::coded(STOPPED, "The stream was reset"))
            }
            written = stream.write_all(&bytes) => written.map_err(Failure::new),
        }
    }

    async fn finish(self: Arc<Self>) -> Result<(), Failure> {
        let mut stream = self.stream.lock().await;
        let _ = stream.finish();
        Ok(())
    }

    fn reset(&self, code: u32) {
        self.reset.send_replace(Some(code));
        if let Ok(mut stream) = self.stream.try_lock() {
            let _context = runtime().enter();
            let _ = stream.reset(VarInt::from_u32(code));
        }
    }

    async fn stopped(self: Arc<Self>) -> Result<Option<u32>, Failure> {
        let mut stopped = self.stopped.clone();
        let outcome = stopped.wait_for(Option::is_some).await.map(|value| value.clone());
        match outcome {
            Ok(Some(Ok(code))) => Ok(code),
            Ok(Some(Err(error))) => Err(Failure::coded(CLOSED, error)),
            _ => Err(Failure::coded(CLOSED, "The stream is gone")),
        }
    }
}

impl RecvHalf {
    fn new(stream: RecvStream) -> Arc<Self> {
        let (stop, _) = watch::channel(None);
        Arc::new(Self { stream: Mutex::new(Held::new(stream)), stop })
    }

    async fn read(self: Arc<Self>, most: usize) -> Result<Option<Vec<u8>>, Failure> {
        let mut stop = self.stop.subscribe();
        let mut stream = tokio::select! {
            biased;
            _ = set(&mut stop) => return Err(Failure::coded(STOPPED, "The stream was stopped")),
            stream = self.stream.lock() => stream,
        };
        tokio::select! {
            biased;
            code = set(&mut stop) => {
                let _ = stream.stop(VarInt::from_u32(code));
                Err(Failure::coded(STOPPED, "The stream was stopped"))
            }
            chunk = stream.read_chunk(most) => match chunk {
                Ok(Some(bytes)) => Ok(Some(bytes.to_vec())),
                Ok(None) => Ok(None),
                Err(error) => Err(Failure::new(error)),
            },
        }
    }

    fn stop(&self, code: u32) {
        self.stop.send_replace(Some(code));
        if let Ok(mut stream) = self.stream.try_lock() {
            let _context = runtime().enter();
            let _ = stream.stop(VarInt::from_u32(code));
        }
    }
}

/// A two-way stream of a connection: what this side sends, and what the peer does.
#[class]
pub struct MeshStream {
    send: Arc<SendHalf>,
    recv: Arc<RecvHalf>,
}

impl MeshStream {
    pub(crate) fn new(send: SendStream, recv: RecvStream) -> Self {
        Self { send: SendHalf::new(send), recv: RecvHalf::new(recv) }
    }
}

#[class]
impl MeshStream {
    /// Resolves when all of `bytes` (at most 1 MiB) was taken for sending, which waits while the peer reads slowly.
    pub fn write(&self, bytes: Vec<u8>) -> Result<Later<()>, JsError> {
        if bytes.len() > MOST {
            return Err(JsError::Range(format!("A write takes at most {MOST} bytes")));
        }
        let half = self.send.clone();
        Ok(Later::new(run(half.write(bytes))))
    }

    /// Nothing more follows: the peer's read reaches the end once it has read what was written.
    pub fn finish(&self) -> Later<()> {
        Later::new(run(self.send.clone().finish()))
    }

    /// Abandons what was being sent, a write in flight included: the peer's read rejects.
    pub fn reset(&self, code: u32) {
        self.send.reset(code);
    }

    /// Resolves when the peer stopped reading (with its code) or read to the end (with null), and rejects when the connection closed first.
    pub fn stopped(&self) -> Later<Option<u32>> {
        Later::new(run(self.send.clone().stopped()))
    }

    /// The next bytes, at least one and at most `most` (1 MiB at most), or null at the end. Rejects if the peer reset the stream, the connection closed, or this side stopped it.
    pub fn read(&self, most: u32) -> Result<Later<Option<Vec<u8>>>, JsError> {
        let most = most as usize;
        if most == 0 || most > MOST {
            return Err(JsError::Range(format!("A read takes from 1 to {MOST} bytes")));
        }
        let half = self.recv.clone();
        Ok(Later::new(run(half.read(most))))
    }

    /// Tells the peer to send no more. A read in flight rejects at once.
    pub fn stop(&self, code: u32) {
        self.recv.stop(code);
    }
}
