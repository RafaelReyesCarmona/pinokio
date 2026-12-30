//! Thin wrappers over the Windows calls: menus, notices, dialogs, registry.
use serde_json::Value;
use std::{mem::{size_of, zeroed}, ptr::{null, null_mut}};
use windows_sys::core::HRESULT;
use windows_sys::Win32::{
    Foundation::*,
    System::{LibraryLoader::GetModuleHandleW, Registry::*},
    UI::{Controls::*, Shell::*, WindowsAndMessaging::*},
};

pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().filter(|c| *c != 0).chain([0]).collect()
}

/// Fills a fixed text field, cutting what does not fit.
fn fill(field: &mut [u16], text: &str) {
    let text = wide(text);
    let n = (text.len() - 1).min(field.len() - 1);
    field[..n].copy_from_slice(&text[..n]);
    field[n] = 0;
}

// ---- icon ----------------------------------------------------------------------

pub struct Icon {
    window: HWND,
    image: HICON,
}

pub const ICON_MESSAGE: u32 = WM_APP + 1;

impl Icon {
    pub fn new(window: HWND) -> Self {
        let mut image = null_mut();
        unsafe { LoadIconMetric(GetModuleHandleW(null()), 1 as *const u16, LIM_SMALL, &mut image) };
        Icon { window, image }
    }

    fn data(&self) -> NOTIFYICONDATAW {
        let mut data: NOTIFYICONDATAW = unsafe { zeroed() };
        data.cbSize = size_of::<NOTIFYICONDATAW>() as u32;
        data.hWnd = self.window;
        data.uID = 1;
        data
    }

    /// Also puts it back when Explorer restarts.
    pub fn show(&self, tip: &str) {
        let mut data = self.data();
        data.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP | NIF_SHOWTIP;
        data.uCallbackMessage = ICON_MESSAGE;
        data.hIcon = self.image;
        fill(&mut data.szTip, tip);
        unsafe {
            if Shell_NotifyIconW(NIM_MODIFY, &data) == 0 {
                Shell_NotifyIconW(NIM_ADD, &data);
            }
            data.Anonymous.uVersion = NOTIFYICON_VERSION_4;
            Shell_NotifyIconW(NIM_SETVERSION, &data);
        }
    }

    pub fn notify(&self, text: &str) {
        let mut data = self.data();
        data.uFlags = NIF_INFO;
        data.dwInfoFlags = NIIF_USER;
        data.hBalloonIcon = self.image;
        fill(&mut data.szInfoTitle, "Pinokio");
        fill(&mut data.szInfo, text);
        unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) };
    }

    pub fn remove(&self) {
        unsafe { Shell_NotifyIconW(NIM_DELETE, &self.data()) };
    }
}

// ---- menu ----------------------------------------------------------------------

/// Builds the menu from the same description Electron used.
fn build(items: &[Value]) -> HMENU {
    unsafe {
        let menu = CreatePopupMenu();
        for item in items {
            if item["type"] == "separator" {
                AppendMenuW(menu, MF_SEPARATOR, 0, null());
                continue;
            }
            let label = wide(item["label"].as_str().unwrap_or_default());
            let mut flags = MF_STRING;
            if item["enabled"] == false {
                flags |= MF_GRAYED;
            }
            if item["checked"] == true {
                flags |= MF_CHECKED;
            }
            if let Some(submenu) = item["submenu"].as_array() {
                AppendMenuW(menu, flags | MF_POPUP, build(submenu) as usize, label.as_ptr());
            } else {
                AppendMenuW(menu, flags, item["id"].as_u64().unwrap_or(0) as usize, label.as_ptr());
            }
        }
        menu
    }
}

/// Shows the menu and returns the chosen id, or 0.
pub fn choose(window: HWND, at: POINT, items: &[Value]) -> u32 {
    unsafe {
        let menu = build(items);
        SetForegroundWindow(window); // otherwise the menu stays when clicking elsewhere
        let flags = TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN;
        let id = TrackPopupMenuEx(menu, flags, at.x, at.y, window, null());
        PostMessageW(window, WM_NULL, 0, 0);
        DestroyMenu(menu);
        id as u32
    }
}

// ---- dialogs -------------------------------------------------------------------

unsafe extern "system" fn to_front(window: HWND, event: u32, _: WPARAM, _: LPARAM, _: isize) -> HRESULT {
    if event == TDN_CREATED as u32 {
        SetForegroundWindow(window);
    }
    S_OK
}

/// Blocks: run it in its own thread. "No" is the marked answer.
pub fn confirm(title: &str, text: &str, yes: &str, no: &str) -> bool {
    const YES: i32 = 100;
    let (caption, title, text, yes) = (wide("Pinokio"), wide(title), wide(text), wide(yes));
    let no = wide(no);
    let buttons = [
        TASKDIALOG_BUTTON { nButtonID: YES, pszButtonText: yes.as_ptr() },
        TASKDIALOG_BUTTON { nButtonID: IDCANCEL, pszButtonText: no.as_ptr() },
    ];
    let mut chosen = 0;
    unsafe {
        let mut config: TASKDIALOGCONFIG = zeroed();
        config.cbSize = size_of::<TASKDIALOGCONFIG>() as u32;
        config.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION | TDF_SIZE_TO_CONTENT;
        config.pszWindowTitle = caption.as_ptr();
        config.Anonymous1.pszMainIcon = TD_WARNING_ICON;
        config.pszMainInstruction = title.as_ptr();
        config.pszContent = text.as_ptr();
        config.cButtons = buttons.len() as u32;
        config.pButtons = buttons.as_ptr();
        config.nDefaultButton = IDCANCEL;
        config.pfCallback = Some(to_front);
        TaskDialogIndirect(&config, &mut chosen, null_mut(), null_mut());
    }
    chosen == YES
}

/// Blocks: run it in its own thread.
pub fn error(title: &str, text: &str) {
    let (caption, text) = (wide("Pinokio"), wide(&format!("{title}\n\n{text}")));
    unsafe { MessageBoxW(null_mut(), text.as_ptr(), caption.as_ptr(), MB_OK | MB_ICONERROR | MB_SETFOREGROUND) };
}

pub fn open_url(url: &str) {
    if url.starts_with("http://") || url.starts_with("https://") {
        unsafe { ShellExecuteW(null_mut(), null(), wide(url).as_ptr(), null(), null(), SW_SHOWNORMAL) };
    }
}

// ---- start with Windows ----------------------------------------------------------

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
// Where Task Manager notes what the user switched off.
const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const NAME: &str = "Pinokio";

fn read_value(key: &str, kinds: u32) -> Option<Vec<u8>> {
    let mut data = vec![0u8; 4096];
    let mut size = data.len() as u32;
    let found = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(NAME).as_ptr(), kinds, null_mut(), data.as_mut_ptr().cast(), &mut size)
    };
    (found == ERROR_SUCCESS).then(|| {
        data.truncate(size as usize);
        data
    })
}

fn delete_value(key: &str) {
    unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(NAME).as_ptr()) };
}

pub fn login_enabled() -> bool {
    let switched_off = read_value(APPROVED, RRF_RT_REG_BINARY).is_some_and(|v| v.first().is_some_and(|b| b & 1 == 1));
    read_value(RUN, RRF_RT_REG_SZ).is_some() && !switched_off
}

pub fn set_login(command: Option<&str>) {
    delete_value(APPROVED);
    match command {
        Some(command) => {
            let value = wide(command);
            unsafe {
                RegSetKeyValueW(HKEY_CURRENT_USER, wide(RUN).as_ptr(), wide(NAME).as_ptr(), REG_SZ, value.as_ptr().cast(), (value.len() * 2) as u32)
            };
        }
        None => delete_value(RUN),
    }
}

/// Earlier versions started the whole Electron program. Keeps the user's choice.
pub fn update_login(command: &str) {
    if let Some(value) = read_value(RUN, RRF_RT_REG_SZ) {
        let text: Vec<u16> = value.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
        if String::from_utf16_lossy(&text).contains("--tray-hidden") {
            let value = wide(command);
            unsafe {
                RegSetKeyValueW(HKEY_CURRENT_USER, wide(RUN).as_ptr(), wide(NAME).as_ptr(), REG_SZ, value.as_ptr().cast(), (value.len() * 2) as u32)
            };
        }
    }
}
