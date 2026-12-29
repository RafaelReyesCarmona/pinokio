// Prototype: a native tray icon that starts pinokiod in the background and,
// in "window" mode, shows it in the WebView2 that Windows already has.
use std::{env, net::{SocketAddr, TcpStream}, process::Command, thread, time::{Duration, Instant, SystemTime}};
use tao::{event::Event, event_loop::{ControlFlow, EventLoopBuilder}, window::WindowBuilder};
use tray_icon::{menu::{Menu, MenuItem}, Icon, TrayIconBuilder};
use wry::{PageLoadEvent, WebViewBuilder};

fn main() {
    let t0 = Instant::now();
    let windowed = env::args().nth(1).as_deref() == Some("window");
    let say = move |what: &str| println!("@@ {} {}", what, t0.elapsed().as_millis());
    println!("@@ epoch {}", SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis());
    let events = EventLoopBuilder::<()>::with_user_event().build();
    let menu = Menu::new();
    menu.append(&MenuItem::new("Abrir Pinokio", true, None)).unwrap();
    menu.append(&MenuItem::new("Salir", true, None)).unwrap();
    let icon = Icon::from_rgba([255u8, 80, 80, 255].repeat(32 * 32), 32, 32).unwrap();
    let _tray = TrayIconBuilder::new().with_menu(Box::new(menu)).with_icon(icon).build().unwrap();
    say("tray");
    Command::new(env::var("BENCH_BACKEND").unwrap())
        .arg(env::var("BENCH_SCRIPT").unwrap()).arg(env::var("BENCH_TARGET").unwrap())
        .env("ELECTRON_RUN_AS_NODE", "1").spawn().unwrap();
    let proxy = events.create_proxy();
    thread::spawn(move || {
        let addrs: [SocketAddr; 2] = ["127.0.0.1:42000".parse().unwrap(), "[::1]:42000".parse().unwrap()];
        while !addrs.iter().any(|a| TcpStream::connect_timeout(a, Duration::from_millis(200)).is_ok()) {
            thread::sleep(Duration::from_millis(20));
        }
        say("port");
        let _ = proxy.send_event(());
    });
    let view = windowed.then(|| {
        let window = WindowBuilder::new().with_title("Pinokio").build(&events).unwrap();
        say("window");
        let view = WebViewBuilder::new().with_html("<h1>Pinokio…</h1>")
            .with_on_page_load_handler(move |e, url| if let PageLoadEvent::Finished = e { say(&format!("loaded {}", url)) })
            .build(&window).unwrap();
        say("webview");
        (window, view)
    });
    events.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        if let (Event::UserEvent(()), Some((_, v))) = (&event, &view) { let _ = v.load_url("http://localhost:42000"); }
    });
}
