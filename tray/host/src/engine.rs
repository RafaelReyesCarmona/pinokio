//! Starts tray/engine.js with Pinokio.exe acting as plain Node, and talks to it
//! through its stdin and stdout, one JSON message per line.
use serde_json::Value;
use std::{
    env,
    fs::{self, File},
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::Sender,
    thread,
    time::Instant,
};

const MARK: &[u8] = b"@tray ";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const LOG_LIMIT: usize = 1_000_000;

pub enum Event {
    Message(Value),
    Exit,
}

/// Where Pinokio.exe is, and the source folder when it is not installed.
pub struct Program {
    pub exe: PathBuf,
    pub app: Option<PathBuf>,
}

impl Program {
    pub fn from_args() -> Self {
        let args: Vec<_> = env::args_os().collect();
        let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).map(PathBuf::from);
        // <folder>\resources\tray\pinokio-tray.exe
        let installed = env::current_exe().ok().and_then(|p| p.ancestors().nth(3).map(|d| d.join("Pinokio.exe")));
        Program { exe: value("--exe").or(installed).unwrap_or_default(), app: value("--app") }
    }

    fn script(&self) -> PathBuf {
        let root = match &self.app {
            Some(app) => app.clone(),
            None => self.exe.with_file_name("resources").join("app.asar"),
        };
        root.join("tray").join("engine.js")
    }

    /// Opens the window, or brings it to the front when it is already open.
    pub fn open(&self, page: Option<&str>) {
        let mut command = Command::new(&self.exe);
        if let Some(app) = &self.app {
            command.arg(app);
        }
        if let Some(page) = page {
            command.arg(format!("pinokio://{page}"));
        }
        let _ = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
    }
}

pub struct Engine {
    pub id: u32,
    pub started: Instant,
    pid: u32,
    stdin: ChildStdin,
}

impl Engine {
    /// `wake` runs after each event is queued, from another thread.
    pub fn start(
        id: u32,
        program: &Program,
        language: &str,
        events: Sender<(u32, Event)>,
        wake: impl Fn() + Send + 'static,
    ) -> std::io::Result<Self> {
        let log = log_file();
        let mut command = Command::new(&program.exe);
        command
            .arg(program.script())
            .env("ELECTRON_RUN_AS_NODE", "1")
            .env("PINOKIO_TRAY_LANG", language)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(log.as_ref().and_then(|f| f.try_clone().ok()).map_or(Stdio::null(), Stdio::from))
            .creation_flags(CREATE_NO_WINDOW);
        if let Some(home) = env::var_os("USERPROFILE") {
            command.current_dir(home);
        }
        let mut child = command.spawn()?;
        let (stdin, stdout) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
        let pid = child.id();
        thread::spawn(move || {
            read(BufReader::new(stdout), log, |message| {
                let _ = events.send((id, Event::Message(message)));
                wake();
            });
            finish(child);
            let _ = events.send((id, Event::Exit));
            wake();
        });
        Ok(Engine { id, started: Instant::now(), pid, stdin })
    }

    pub fn send(&mut self, message: Value) {
        let _ = writeln!(self.stdin, "{message}");
    }

    /// For an engine that does not leave when asked.
    pub fn kill(&self) {
        let _ = Command::new("taskkill")
            .args(["/PID", &self.pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
}

fn finish(mut child: Child) {
    let _ = child.wait();
}

fn read(mut stdout: impl BufRead, mut log: Option<File>, message: impl Fn(Value)) {
    let mut line = Vec::new();
    let mut logged = 0;
    while matches!(stdout.read_until(b'\n', &mut line), Ok(n) if n > 0) {
        if let Some(json) = line.strip_prefix(MARK) {
            if let Ok(value) = serde_json::from_slice(json) {
                message(value);
            }
        } else if logged < LOG_LIMIT {
            // What pinokiod prints before it opens its own log.
            logged += line.len();
            if let Some(log) = &mut log {
                let _ = log.write_all(&line);
            }
        }
        line.clear();
    }
}

fn log_file() -> Option<File> {
    let dir = env::var_os("PINOKIO_TRAY_DATA")
        .map(PathBuf::from)
        .or_else(|| env::var_os("APPDATA").map(|d| PathBuf::from(d).join("Pinokio")))?;
    fs::create_dir_all(&dir).ok()?;
    File::create(dir.join("tray.log")).ok()
}
