//! The few texts the icon needs when the engine is not there to send them.
use windows_sys::Win32::Globalization::GetUserDefaultUILanguage;

pub struct Texts {
    pub code: &'static str,
    pub starting: &'static str,
    pub busy: &'static str,
    pub stopped: &'static str,
    pub retry: &'static str,
    pub quit: &'static str,
    pub failed: &'static str,
    pub crashed: &'static str,
    pub came_back: &'static str,
}

const ES: Texts = Texts {
    code: "es",
    starting: "Iniciando Pinokio…",
    busy: "Pinokio está ocupado…",
    stopped: "Pinokio no está en marcha",
    retry: "Volver a intentarlo",
    quit: "Salir",
    failed: "Pinokio no ha podido arrancar",
    crashed: "Pinokio se ha cerrado de forma inesperada.",
    came_back: "Pinokio se cerró de forma inesperada y se está reiniciando. Las aplicaciones en marcha se han parado.",
};

const EN: Texts = Texts {
    code: "en",
    starting: "Starting Pinokio…",
    busy: "Pinokio is busy…",
    stopped: "Pinokio is not running",
    retry: "Try again",
    quit: "Quit",
    failed: "Pinokio could not start",
    crashed: "Pinokio closed unexpectedly.",
    came_back: "Pinokio closed unexpectedly and is starting again. The apps that were running have stopped.",
};

const LANG_SPANISH: u16 = 0x0a;

pub fn texts() -> &'static Texts {
    if unsafe { GetUserDefaultUILanguage() } & 0x3ff == LANG_SPANISH { &ES } else { &EN }
}
