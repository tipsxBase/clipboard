#[cfg(target_os = "macos")]
#[path = "isolation.rs"]
mod isolation;

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    io::{self, Read, Write},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const VERSION: u8 = 1;
const MAX_FRAME: usize = 4 * 1024 * 1024;
pub const MAX_INPUT: usize = 256 * 1024;
const MAX_OUTPUT: usize = 512 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    version: u8,
    source: String,
    text: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    version: u8,
    result: Result<String, String>,
}

fn send(mut writer: impl Write, value: &impl Serialize) -> io::Result<()> {
    let data = serde_json::to_vec(value)?;
    if data.len() > MAX_FRAME {
        return Err(io::ErrorKind::InvalidData.into());
    }
    writer.write_all(&(data.len() as u32).to_be_bytes())?;
    writer.write_all(&data)?;
    writer.flush()
}

fn receive<T: DeserializeOwned>(mut reader: impl Read) -> io::Result<T> {
    let mut header = [0; 4];
    reader.read_exact(&mut header)?;
    let len = u32::from_be_bytes(header) as usize;
    if len > MAX_FRAME {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut data = vec![0; len];
    reader.read_exact(&mut data)?;
    Ok(serde_json::from_slice(&data)?)
}

fn evaluate(request: Request) -> Result<String, &'static str> {
    if request.version != VERSION
        || request.source.len() > MAX_INPUT
        || request.text.len() > MAX_INPUT
    {
        return Err("invalid_request");
    }
    let runtime = rquickjs::Runtime::new().map_err(|_| "engine")?;
    runtime.set_memory_limit(16 * 1024 * 1024);
    runtime.set_max_stack_size(512 * 1024);
    let start = Instant::now();
    runtime.set_interrupt_handler(Some(Box::new(move || {
        start.elapsed() > Duration::from_millis(750)
    })));
    let context = rquickjs::Context::full(&runtime).map_err(|_| "engine")?;
    // No module loader, native functions, DOM, Node or Tauri objects.
    context.with(|ctx| {
        let action: rquickjs::Function = ctx.eval(request.source).map_err(|_| "invalid_plugin")?;
        let output: String = action
            .call((request.text,))
            .map_err(|_| "execution_failed")?;
        if output.len() > MAX_OUTPUT {
            return Err("output_limit");
        }
        Ok(output)
    })
}

// One message per process. The pipe pair identifies the invocation.
pub fn worker() -> io::Result<()> {
    #[cfg(target_os = "macos")]
    isolation::enter()?;
    let request = receive(io::stdin().lock())?;
    send(
        io::stdout().lock(),
        &Reply {
            version: VERSION,
            result: evaluate(request).map_err(str::to_owned),
        },
    )
}

pub fn run(source: String, text: String, cancelled: Arc<AtomicBool>) -> Result<String, String> {
    supervise(
        Command::new(std::env::current_exe().map_err(|_| "executable")?),
        source,
        text,
        cancelled,
    )
}

pub(crate) fn supervise(
    mut command: Command,
    source: String,
    text: String,
    cancelled: Arc<AtomicBool>,
) -> Result<String, String> {
    if text.len() > MAX_INPUT || source.len() > MAX_INPUT {
        return Err("input_limit".into());
    }
    // The desktop executable has a significant cold-start cost. Limit the number of
    // concurrent workers and recheck cancellation before a queued request sees data.
    static WORKER: Mutex<()> = Mutex::new(());
    let _permit = WORKER.lock().map_err(|_| "host")?;
    if cancelled.load(Ordering::Acquire) {
        return Err("cancelled".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .arg("--clipo-plugin-host")
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "spawn_failed")?;
    let input = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    let start = Instant::now();
    // Keep the deadline independent of blocked writes and reads.
    let exchange = thread::spawn(move || -> io::Result<Reply> {
        send(
            input,
            &Request {
                version: VERSION,
                source,
                text,
            },
        )?;
        receive(output)
    });
    let status = loop {
        if cancelled.load(Ordering::Acquire) {
            break Err("cancelled");
        }
        match child.try_wait() {
            Ok(Some(exit)) => break Ok(exit),
            Ok(None) if start.elapsed() >= Duration::from_secs(3) => break Err("timeout"),
            Ok(None) => thread::sleep(Duration::from_millis(10)),
            Err(_) => break Err("process_failed"),
        }
    };
    if status.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    // A revoked view can be followed immediately by a different plugin.
    // Release the serial worker slot only after both ends of the exchange
    // have closed, including on cancellation, timeout and abnormal exit.
    let reply = exchange.join();
    if cancelled.load(Ordering::Acquire) {
        return Err("cancelled".into());
    }
    if !status?.success() {
        return Err("process_failed".into());
    }
    let reply = reply.map_err(|_| "protocol")?.map_err(|_| "protocol")?;
    if reply.version != VERSION {
        return Err("protocol".into());
    }
    let text = reply.result?;
    if text.len() > MAX_OUTPUT {
        return Err("output_limit".into());
    }
    Ok(text)
}
