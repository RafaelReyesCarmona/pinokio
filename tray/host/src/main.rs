//! Pinokio's icon next to the Windows clock. It appears at once, starts the
//! engine and stays while windows come and go. See ../README.md.
#![windows_subsystem = "windows"]

mod engine;
mod text;
mod win;

use engine::{Engine, Event, Program};
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    env,
    mem::zeroed,
    ptr::{null, null_mut},
    sync::mpsc::{channel, Receiver, Sender},
    thread,
    time::Duration,
};
use text::Texts;
use win::{wide, Icon, ICON_MESSAGE};
use windows_sys::Win32::{
    Foundation::*,
    System::{LibraryLoader::GetModuleHandleW, Threading::CreateMutexW},
    UI::{Shell::*, WindowsAndMessaging::*},
};

const ENGINE_MESSAGE: u32 = WM_APP + 2;
const NIN_KEYSELECT: u32 = NIN_SELECT | NINF_KEY;
const MENU_TIMER: usize = 1;
const QUIT_TIMER: usize = 2;
const MENU_WAIT: u32 = 2500; // the engine itself answers within a second
const QUIT_WAIT: u32 = 10_000;
const STABLE: Duration = Duration::from_secs(60); // then a crash is worth another try

// Our own entries; the engine numbers its own from 1.
const ID_RETRY: u32 = 60_001;
const ID_QUIT: u32 = 60_002;

enum Phase {
    Starting,
    Ready,
    Failed,
}

/// What to do when the engine ends.
enum Next {
    Unexpected,
    Restart { open: bool },
    Quit,
}

struct Tray {
    window: HWND,
    icon: Icon,
    texts: &'static Texts,
    program: Program,
    login_command: String,
    engine: Option<Engine>,
    phase: Phase,
    next: Next,
    events: Sender<(u32, Event)>,
    inbox: Receiver<(u32, Event)>,
    engines: u32,
    sequence: u64,
    menu_at: Option<POINT>, // set while a menu has been asked for
    menu_open: bool,
    taskbar_created: u32,
}

thread_local!(static TRAY: RefCell<Option<Tray>> = const { RefCell::new(None) });

/// Keep `action` short: menus and dialogs run a message loop of their own, so
/// they must be shown after this returns.
fn with<R>(action: impl FnOnce(&mut Tray) -> R) -> Option<R> {
    TRAY.with(|tray| tray.try_borrow_mut().ok()?.as_mut().map(action))
}

impl Tray {
    fn set_phase(&mut self, phase: Phase) {
        self.phase = phase;
        self.icon.show(match self.phase {
            Phase::Starting => self.texts.starting,
            Phase::Ready => "Pinokio",
            Phase::Failed => self.texts.stopped,
        });
    }

    fn start(&mut self) {
        self.engines += 1;
        self.next = Next::Unexpected;
        let window = self.window as isize;
        let wake = move || unsafe {
            PostMessageW(window as HWND, ENGINE_MESSAGE, 0, 0);
        };
        match Engine::start(self.engines, &self.program, self.texts.code, self.events.clone(), wake) {
            Ok(engine) => {
                self.engine = Some(engine);
                self.set_phase(Phase::Starting);
            }
            Err(error) => {
                self.engine = None;
                self.set_phase(Phase::Failed);
                self.icon.notify(&format!("{}: {error}", self.texts.failed));
            }
        }
    }

    fn send(&mut self, message: Value) {
        if let Some(engine) = &mut self.engine {
            engine.send(message);
        }
    }

    fn quit(&mut self) {
        self.next = Next::Quit;
        if self.engine.is_none() {
            return self.leave();
        }
        self.send(json!({ "type": "quit" }));
        unsafe { SetTimer(self.window, QUIT_TIMER, QUIT_WAIT, None) };
    }

    fn leave(&self) {
        self.icon.remove();
        unsafe { DestroyWindow(self.window) };
    }

    fn open(&mut self) {
        match self.phase {
            // The engine knows whether to use a window or the browser.
            Phase::Ready => self.send(json!({ "type": "open" })),
            Phase::Starting => self.program.open(None),
            Phase::Failed => {
                if self.engine.is_none() {
                    self.start();
                }
                self.program.open(None);
            }
        }
    }

    fn ask_menu(&mut self) {
        let mut at = POINT { x: 0, y: 0 };
        unsafe {
            GetCursorPos(&mut at);
            SetForegroundWindow(self.window);
        }
        self.menu_at = Some(at);
        self.sequence += 1;
        if let Phase::Ready = self.phase {
            let message = json!({ "type": "menu", "seq": self.sequence, "login": win::login_enabled() });
            self.send(message);
            unsafe { SetTimer(self.window, MENU_TIMER, MENU_WAIT, None) };
        } else {
            unsafe { PostMessageW(self.window, WM_TIMER, MENU_TIMER, 0) };
        }
    }

    /// What can be done without the engine's answer.
    fn own_menu(&self) -> Vec<Value> {
        let t = self.texts;
        let quit = json!({ "label": t.quit, "id": ID_QUIT });
        let status = |label: &str| json!({ "label": label, "enabled": false });
        match self.phase {
            Phase::Starting => vec![status(t.starting), quit],
            Phase::Ready => vec![status(t.busy), quit],
            Phase::Failed => vec![status(t.stopped), json!({ "label": t.retry, "id": ID_RETRY }), quit],
        }
    }

    fn engine_ended(&mut self) {
        let lasted = self.engine.take().map(|e| e.started.elapsed()).unwrap_or_default();
        match self.next {
            Next::Quit => self.leave(),
            Next::Restart { open } => {
                self.start();
                if open {
                    self.program.open(None);
                }
            }
            Next::Unexpected if matches!(self.phase, Phase::Failed) => {}
            Next::Unexpected if lasted > STABLE => {
                self.icon.notify(self.texts.came_back);
                self.start();
            }
            Next::Unexpected => {
                self.set_phase(Phase::Failed);
                self.icon.notify(self.texts.crashed);
            }
        }
    }

    fn login(&self, enabled: bool) {
        win::set_login(enabled.then_some(self.login_command.as_str()));
    }

    /// Returns the menu to show, once the borrow has ended.
    fn on_message(&mut self, message: Value) -> Option<Vec<Value>> {
        let text = |name: &str| message[name].as_str().unwrap_or_default().to_string();
        match message["type"].as_str().unwrap_or_default() {
            "ready" => self.set_phase(Phase::Ready),
            "failed" => {
                self.set_phase(Phase::Failed);
                self.icon.notify(&format!("{}. {}", self.texts.failed, text("text")));
            }
            "menu" if message["seq"] == self.sequence && self.menu_at.is_some() => {
                return message["items"].as_array().cloned();
            }
            "notify" => self.icon.notify(&text("text")),
            "open" => self.program.open(message["page"].as_str()),
            "url" => win::open_url(&text("url")),
            "login" => self.login(message["enabled"] == true),
            "restart" => self.next = Next::Restart { open: message["open"] == true },
            "quit" => self.next = Next::Quit,
            "error" => {
                let (title, text) = (text("title"), text("text"));
                thread::spawn(move || win::error(&title, &text));
            }
            "confirm" => {
                let (title, body, yes, no) = (text("title"), text("text"), text("yes"), text("no"));
                let seq = message["seq"].clone();
                let (events, window, id) = (self.events.clone(), self.window as isize, self.engines);
                thread::spawn(move || {
                    let yes = win::confirm(&title, &body, &yes, &no);
                    let answer = json!({ "type": "answer", "seq": seq, "yes": yes });
                    let _ = events.send((id, Event::Message(answer)));
                    unsafe { PostMessageW(window as HWND, ENGINE_MESSAGE, 0, 0) };
                });
            }
            "answer" => self.send(message),
            _ => {}
        }
        None
    }
}

fn on_events() {
    loop {
        let menu = with(|tray| {
            let (id, event) = tray.inbox.try_recv().ok()?;
            if tray.engine.as_ref().map(|e| e.id) != Some(id) {
                return Some(None); // from an engine that is already gone
            }
            Some(match event {
                Event::Message(message) => tray.on_message(message),
                Event::Exit => {
                    tray.engine_ended();
                    None
                }
            })
        });
        match menu.flatten() {
            None => return,
            Some(None) => {}
            Some(Some(items)) => show_menu(items),
        }
    }
}

fn show_menu(items: Vec<Value>) {
    let shown = with(|tray| {
        unsafe { KillTimer(tray.window, MENU_TIMER) };
        let at = tray.menu_at.take()?;
        if std::mem::replace(&mut tray.menu_open, true) {
            return None;
        }
        Some((tray.window, at))
    });
    let Some((window, at)) = shown.flatten() else { return };
    let id = win::choose(window, at, &items);
    with(|tray| {
        tray.menu_open = false;
        match id {
            0 => {}
            ID_QUIT => tray.quit(),
            ID_RETRY => tray.start(),
            id => tray.send(json!({ "type": "click", "id": id })),
        }
    });
}

unsafe extern "system" fn on_window(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        ICON_MESSAGE => {
            match (lparam as u32) & 0xffff {
                NIN_SELECT | NIN_KEYSELECT => {
                    AllowSetForegroundWindow(ASFW_ANY); // so that Pinokio's window can come to the front
                    with(Tray::open);
                }
                WM_CONTEXTMENU => {
                    with(|tray| if !tray.menu_open { tray.ask_menu() });
                }
                _ => {}
            }
            0
        }
        ENGINE_MESSAGE => {
            on_events();
            0
        }
        WM_TIMER if wparam == MENU_TIMER => {
            let items = with(|tray| {
                KillTimer(window, MENU_TIMER);
                tray.sequence += 1; // a late answer no longer counts
                tray.own_menu()
            });
            if let Some(items) = items {
                show_menu(items);
            }
            0
        }
        WM_TIMER if wparam == QUIT_TIMER => {
            KillTimer(window, QUIT_TIMER);
            with(|tray| if let Some(engine) = &tray.engine { engine.kill() });
            0
        }
        WM_ENDSESSION if wparam != 0 => {
            with(|tray| tray.send(json!({ "type": "quit" })));
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => {
            // Explorer restarted: its icons are gone.
            with(|tray| if message == tray.taskbar_created {
                tray.icon.show("Pinokio");
            });
            DefWindowProcW(window, message, wparam, lparam)
        }
    }
}

fn main() {
    unsafe {
        CreateMutexW(null(), 1, wide(r"Local\PinokioTray").as_ptr());
        if GetLastError() == ERROR_ALREADY_EXISTS {
            return;
        }
        let instance = GetModuleHandleW(null());
        let class = wide("PinokioTray");
        let mut description: WNDCLASSW = zeroed();
        description.lpfnWndProc = Some(on_window);
        description.hInstance = instance;
        description.lpszClassName = class.as_ptr();
        RegisterClassW(&description);
        // A hidden normal window: message-only ones miss Explorer's restart.
        let window = CreateWindowExW(WS_EX_TOOLWINDOW, class.as_ptr(), class.as_ptr(), WS_POPUP, 0, 0, 0, 0, null_mut(), null_mut(), instance, null());

        let args: Vec<String> = env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
        let own = env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        let login_command = [own].iter().chain(&args[1..]).map(|a| format!("\"{a}\"")).collect::<Vec<_>>().join(" ");
        win::update_login(&login_command);

        let (events, inbox) = channel();
        let mut tray = Tray {
            window,
            icon: Icon::new(window),
            texts: text::texts(),
            program: Program::from_args(),
            login_command,
            engine: None,
            phase: Phase::Starting,
            next: Next::Unexpected,
            events,
            inbox,
            engines: 0,
            sequence: 0,
            menu_at: None,
            menu_open: false,
            taskbar_created: RegisterWindowMessageW(wide("TaskbarCreated").as_ptr()),
        };
        tray.icon.show(tray.texts.starting);
        tray.start();
        TRAY.with(|slot| *slot.borrow_mut() = Some(tray));

        let mut message: MSG = zeroed();
        while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}
