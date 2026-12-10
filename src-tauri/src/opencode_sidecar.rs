//! Private runtime for OpenCode. It never discovers or executes a binary on PATH.
use rand::Rng;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, SyncSender};
use std::time::{Duration, Instant};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);

pub fn announced_port(line: &str) -> Option<u16> {
    let message: Value = serde_json::from_str(line).ok()?;
    let port = message["url"].as_str()?.strip_prefix("http://127.0.0.1:")?;
    if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    port.parse().ok().filter(|p| *p != 0)
}

const BUILTIN_SKILLS: &[(&str, &str)] = &[
    (
        "clipo-find-and-verify",
        include_str!("opencode-skills/find-and-verify.md"),
    ),
    (
        "clipo-organize-into-knowledge",
        include_str!("opencode-skills/organize-into-knowledge.md"),
    ),
];

pub fn private_config(chat: bool) -> Value {
    let mut config = json!({
        "permissions": [
            {"action": "*", "resource": "*", "effect": "deny"},
            {"action": "clipo_*", "resource": "*", "effect": "allow"}
        ],
        "policies": [
            {"action": "tool.use", "resource": "*", "effect": "deny"},
            {"action": "tool.use", "resource": "clipo_*:*", "effect": "allow"},
            {"action": "mcp.use", "resource": "*", "effect": "deny"},
            {"action": "mcp.use", "resource": "clipo", "effect": "allow"},
            {"action": "plugin.use", "resource": "*", "effect": "deny"},
            {"action": "skill.use", "resource": "*", "effect": "deny"},
            {"action": "websearch.use", "resource": "*", "effect": "deny"}
        ],
        "automations": false,
        "update": "disable"
    });
    if chat {
        config["permissions"]
            .as_array_mut()
            .unwrap()
            .push(json!({"action":"question","resource":"*","effect":"allow"}));
        config["policies"]
            .as_array_mut()
            .unwrap()
            .push(json!({"action":"tool.use","resource":"question:*","effect":"allow"}));
        for (id, _) in BUILTIN_SKILLS {
            config["permissions"]
                .as_array_mut()
                .unwrap()
                .push(json!({"action":"skill","resource":id,"effect":"allow"}));
            config["policies"].as_array_mut().unwrap().extend([
                json!({"action":"skill.use","resource":id,"effect":"allow"}),
                json!({"action":"tool.use","resource":format!("skill:{id}"),"effect":"allow"}),
            ]);
        }
    }
    config
}

pub fn verify_private_policy(
    config: &Value,
    private_root: &Path,
    custom_provider: Option<&Value>,
    chat: bool,
) -> Result<(), String> {
    let root = dunce::canonicalize(private_root)
        .map_err(|_| "OpenCode private directory is unavailable")?;
    let entries = config
        .as_array()
        .ok_or("Invalid OpenCode configuration sources")?;
    let expected = private_config(chat);
    let mut loaded = false;
    for entry in entries {
        let path = entry["path"]
            .as_str()
            .ok_or("OpenCode discovered an unowned configuration source")?;
        if !dunce::canonicalize(path).is_ok_and(|path| path.starts_with(&root)) {
            return Err(
                "OpenCode discovered configuration outside Clipo's private directory".into(),
            );
        }
        if entry["type"] == "document" {
            let info = &entry["info"];
            let expected_provider = custom_provider.map(|p| json!({"clipo-custom":p}));
            if loaded
                || !["permissions", "policies", "automations", "update"]
                    .iter()
                    .all(|key| info[*key] == expected[*key])
                || info.get("providers") != expected_provider.as_ref()
                || [
                    "agents",
                    "plugins",
                    "mcp",
                    "enterprise",
                    "instructions",
                    "skills",
                ]
                .iter()
                .any(|key| info.get(*key).is_some())
            {
                return Err("OpenCode loaded an unexpected private configuration".into());
            }
            loaded = true;
        }
    }
    if loaded {
        Ok(())
    } else {
        Err("OpenCode did not load Clipo's private security policy".into())
    }
}

pub struct OpenCodeSidecar {
    child: Child,
    _directory: tempfile::TempDir,
    private_root: std::path::PathBuf,
    password: String,
    port: u16,
}

impl OpenCodeSidecar {
    /// Blocking: call on a worker thread. The private directory and child have
    /// the same lifetime, including if readiness fails.
    #[allow(dead_code)]
    pub fn start(executable: &Path) -> Result<Self, String> {
        Self::start_configured(executable, None)
    }

    pub fn start_configured(
        executable: &Path,
        custom_provider: Option<Value>,
    ) -> Result<Self, String> {
        Self::launch(executable, custom_provider, None)
    }

    pub fn start_persistent(
        executable: &Path,
        custom_provider: Option<Value>,
        storage: &Path,
    ) -> Result<Self, String> {
        Self::launch(executable, custom_provider, Some(storage))
    }

    fn launch(
        executable: &Path,
        custom_provider: Option<Value>,
        storage: Option<&Path>,
    ) -> Result<Self, String> {
        if !executable.is_absolute() || !executable.is_file() {
            return Err("Bundled OpenCode executable not found".into());
        }
        let mut builder = tempfile::Builder::new();
        builder.prefix("clipo-opencode-");
        let directory = if let Some(storage) = storage {
            ensure_private_directory(storage)?;
            builder.tempdir_in(storage)
        } else {
            builder.tempdir()
        }
        .map_err(|e| e.to_string())?;
        let root = directory.path();
        let private_root =
            dunce::canonicalize(storage.unwrap_or(root)).map_err(|e| e.to_string())?;
        let data = private_root.join("data");
        let home = private_root.join("home");
        ensure_private_directory(&data)?;
        let database_directory = data.join("opencode");
        ensure_private_directory(&database_directory)?;
        for filename in ["opencode.db", "opencode.db-wal", "opencode.db-shm"] {
            match std::fs::symlink_metadata(database_directory.join(filename)) {
                Ok(metadata) if !metadata.is_file() || metadata.file_type().is_symlink() => {
                    return Err(
                        "OpenCode database must be a regular file in Clipo’s storage".into(),
                    );
                }
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.to_string()),
            }
        }
        ensure_private_directory(&home)?;
        let config = root.join("config/opencode");
        std::fs::create_dir_all(&config).map_err(|e| e.to_string())?;
        let chat = storage.is_some();
        if chat {
            let dir = config.join("skills");
            std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
            for (id, body) in BUILTIN_SKILLS {
                std::fs::write(dir.join(format!("{id}.md")), body).map_err(|e| e.to_string())?;
            }
        }
        let mut settings = private_config(chat);
        if let Some(provider) = custom_provider {
            settings["providers"] = json!({"clipo-custom":provider});
        }
        std::fs::write(config.join("opencode.json"), settings.to_string())
            .map_err(|e| e.to_string())?;
        let workspace = home.join("workspace");
        ensure_private_directory(&workspace)?;

        let password = rand::rng()
            .random::<[u8; 32]>()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let mut command = Command::new(executable);
        command
            .args(["serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"])
            .current_dir(workspace)
            .env_clear()
            .env("OPENCODE_PASSWORD", &password)
            .env("XDG_CONFIG_HOME", root.join("config"))
            .env("XDG_DATA_HOME", data)
            .env("XDG_STATE_HOME", root.join("state"))
            .env("XDG_CACHE_HOME", root.join("cache"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        command.env("HOME", &home);
        #[cfg(windows)]
        {
            command.env("USERPROFILE", &home);
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            command.creation_flags(CREATE_NO_WINDOW);
            if let Some(system_root) = std::env::var_os("SystemRoot") {
                command.env("SystemRoot", system_root);
            }
        }
        let child = command
            .spawn()
            .map_err(|e| format!("OpenCode failed to start: {e}"))?;
        let mut running = Self {
            child,
            _directory: directory,
            private_root,
            password,
            port: 0,
        };
        let (sender, receiver) = mpsc::sync_channel(1);
        if let Some(out) = running.child.stdout.take() {
            watch_output(out, sender.clone());
        }
        if let Some(err) = running.child.stderr.take() {
            watch_output(err, sender);
        }
        let deadline = Instant::now() + STARTUP_TIMEOUT;
        while Instant::now() < deadline {
            match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(port) => {
                    running.port = port;
                    return Ok(running);
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("OpenCode ended without announcing a local address".into());
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            if running
                .child
                .try_wait()
                .map_err(|e| e.to_string())?
                .is_some()
            {
                return Err("OpenCode exited during startup".into());
            }
        }
        Err("Timed out waiting for OpenCode startup".into())
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn private_root(&self) -> &Path {
        &self.private_root
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    pub fn password(&self) -> &str {
        &self.password
    }
}

fn ensure_private_directory(path: &Path) -> Result<(), String> {
    let builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    let builder = {
        use std::os::unix::fs::DirBuilderExt;
        let mut builder = builder;
        builder.mode(0o700);
        builder
    };
    match builder.create(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let metadata = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err("OpenCode private storage must be a directory owned by Clipo".into());
            }
            Ok(())
        }
        Err(error) => Err(error.to_string()),
    }
}

fn watch_output(output: impl Read + Send + 'static, sender: SyncSender<u16>) {
    // Drain after the announcement too, so a full OS pipe cannot stall the
    // engine. Do not log upstream output: it can contain the server password.
    std::thread::spawn(move || {
        let mut reader = BufReader::new(output);
        let mut line = Vec::with_capacity(512);
        loop {
            line.clear();
            // A noisy subprocess cannot force an unbounded line allocation.
            match (&mut reader).take(8192).read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if let Ok(text) = std::str::from_utf8(&line) {
                        if let Some(port) = announced_port(text) {
                            let _ = sender.try_send(port);
                        }
                    }
                }
            }
        }
    });
}

impl Drop for OpenCodeSidecar {
    fn drop(&mut self) {
        // OpenCode's stdio mode treats EOF as the lifetime of the parent lease.
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_millis(750);
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                Err(_) => break,
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
