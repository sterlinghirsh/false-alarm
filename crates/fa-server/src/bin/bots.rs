//! False Alarm's capacity numbers through kitten's bots harness (kitten/crates/kitten-net/src/bots.rs), the same scenario
//! as the Node server's baseline (scripts/bots-socketio.mjs, in git history): --phones phones join one game and phone 0
//! starts a round; every --every-ms one phone taps a button whose phrase some phone is shouting (a right tap: the shouter
//! gets its next phrase, the tapper's buttons change, everyone hears the score and the timer). If a round ends, phone 0
//! starts the next. Bots decode every message as the page does (the Welcome's state, then each Patch merged into it;
//! Hands; Tallies) and count its bytes as welcome, patch, hand, tally or control (K10). The bots share one table of the
//! phrases being shouted, as the people in a room hear them.
//!
//!   node scripts/cargo.mjs build --release -p fa-server
//!   bots stepped [--phones 50] [--every-ms 1000] [--seconds 20] [--warm 2]
//!   bots sockets --server <fa-server binary> --port 7198 [same options]
//!
//! stepped: in-process on a held clock (kitten-net's `Rooms::held`; the clock doesn't move, so the round never runs out):
//! µs per message is the room's own work. sockets: the real binary on its own port (projman's registry: false-alarm
//! capacity), its CPU and memory from ps, bytes as each bot got them.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use kitten_net::bots::{Bot, Drive, Probes, Sockets, Stepped, Upgrade, Window};
use kitten_net::rooms::{HostClock, Rooms};
use kitten_wire::detail::merge;
use kitten_wire::json::{parse, Value};

use fa_server::{bytes, config, wire, Game, Server, TICK_HZ};

/// What the room hears: the phrase each phone is shouting, and the tick of the last tap (one tap a turn).
#[derive(Default)]
struct Table { shouting: HashMap<String, usize>, tapped: Option<u32> }

struct Phone { i: usize, every: u32, table: Arc<Mutex<Table>>, seated: bool, code: String, state: Value, version: u32, phrase: String, buttons: Vec<String>, bad: u64 }

impl Phone {
    fn new(i: usize, every: u32, table: Arc<Mutex<Table>>) -> Phone {
        Phone { i, every, table, seated: false, code: String::new(), state: Value::Null, version: 0, phrase: String::new(), buttons: vec![], bad: 0 }
    }
    fn started(&self) -> bool { self.state.get("started").and_then(Value::as_bool) == Some(true) }
    fn shout(&mut self, phrase: String) {
        let mut t = self.table.lock().unwrap();
        if t.shouting.get(&self.phrase) == Some(&self.i) { t.shouting.remove(&self.phrase); }
        if !phrase.is_empty() { t.shouting.insert(phrase.clone(), self.i); }
        self.phrase = phrase;
    }
}

impl Bot for Phone {
    fn step(&mut self, tick: u32, out: &mut Vec<Vec<u8>>) {
        if !self.seated || tick % self.every != 0 { return; }
        let mut t = self.table.lock().unwrap();
        if t.tapped == Some(tick) { return; }
        if !self.started() {
            // Phone 0 deals the next round.
            if self.i == 0 { t.tapped = Some(tick); out.push(bytes(wire::Msg::Ready(wire::Ready {}))); }
            return;
        }
        let Some(hit) = self.buttons.iter().find(|b| t.shouting.contains_key(*b)).cloned() else { return };
        t.shouting.remove(&hit); // until its shouter's next phrase comes
        t.tapped = Some(tick);
        out.push(bytes(wire::Msg::Tap(wire::Tap { phrase: hit })));
    }
    fn receive(&mut self, m: &[u8], probes: &mut Probes) {
        match wire::Msg::decode(m) {
            Ok(wire::Msg::Welcome(w)) => {
                self.seated = true;
                self.code = w.code;
                self.version = w.version;
                match parse(&w.game) { Ok(g) => self.state = g, Err(_) => self.bad += 1 }
                probes.add("welcome", m.len());
            }
            Ok(wire::Msg::Patch(p)) => {
                if p.version != self.version + 1 { self.bad += 1; }
                self.version = p.version;
                match parse(&p.patch) { Ok(v) => merge(&mut self.state, &v), Err(_) => self.bad += 1 }
                probes.add("patch", m.len());
            }
            Ok(wire::Msg::Hand(h)) => {
                match parse(&h.buttons) {
                    Ok(Value::Arr(b)) => self.buttons = b.iter().filter_map(Value::as_str).map(str::to_string).collect(),
                    _ => self.bad += 1,
                }
                self.shout(h.phrase);
                probes.add("hand", m.len());
            }
            Ok(wire::Msg::Tally(_)) => { self.shout(String::new()); probes.add("tally", m.len()); }
            Ok(wire::Msg::Refused(_) | wire::Msg::NoGame(_) | wire::Msg::Full(_) | wire::Msg::InProgress(_)) => { self.bad += 1; probes.add("control", m.len()); }
            Ok(_) => probes.add("control", m.len()),
            Err(_) => self.bad += 1,
        }
    }
    fn bad_frames(&self) -> u64 { self.bad }
}

/// Phone 0 makes the game; the rest join it by its code.
fn setup<D: Drive<Phone>>(d: &mut D) {
    let hello = |room: &str| bytes(wire::Msg::Hello(wire::Hello { schema: wire::SCHEMA_HASH, token: String::new(), room: room.into() }));
    d.send(0, &hello(""));
    d.settle("the game made", 0..1, |b| b.seated);
    let code = d.with(0, |b| b.code.clone());
    for i in 1..d.len() { d.send(i, &hello(&code)); }
    let n = d.len();
    d.settle("every phone in", 0..n, |b| b.seated);
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let opt = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let num = |name: &str, d: f64| opt(name).and_then(|s| s.parse().ok()).unwrap_or(d);
    let phones = num("--phones", 50.0) as usize;
    let every = ((num("--every-ms", 1000.0) / 1000.0 * TICK_HZ as f64).round() as u32).max(1);
    let (seconds, warm) = (num("--seconds", 20.0), num("--warm", 2.0));
    let table = Arc::new(Mutex::new(Table::default()));
    let bots: Vec<Phone> = (0..phones).map(|i| Phone::new(i, every, table.clone())).collect();
    // Taps in the window: every message a bot sent there was a tap (or phone 0's Ready for a new round).
    let extra = |run: &kitten_net::bots::Run| {
        let taps = (run.msgs_per_bot_s * run.players as f64 * run.seconds).round();
        let bytes = run.kbps["mean"] * 1000.0 * run.seconds;
        format!("\"phones\":{phones},\"everyMs\":{},\"taps\":{taps},\"bytesPerTapPerPhone\":{:.0}", every * 1000 / TICK_HZ, bytes / taps.max(1.0))
    };
    match args.get(1).map(String::as_str) {
        Some("stepped") => {
            let mut r = Rooms::<Game>::held(config(), HostClock::held(1_800_000_000_000), 7);
            r.shared = Server { build: "capacity".into(), seed: 7 };
            let mut d = Stepped::new(r, bots, TICK_HZ);
            setup(&mut d);
            let run = d.run((warm * TICK_HZ as f64) as u32, (seconds * TICK_HZ as f64) as u32);
            println!("{}", run.json(&extra(&run)));
        }
        Some("sockets") => {
            let server = opt("--server").expect("--server <fa-server binary>");
            let port: u16 = opt("--port").and_then(|s| s.parse().ok()).expect("--port <claimed port>");
            let up = Upgrade { host: format!("127.0.0.1:{port}"), origin: "https://falsealarm.io".into(), path: "/ws".into() };
            let sargs = vec!["--bind".to_string(), format!("127.0.0.1:{port}")];
            let mut d = Sockets::spawn(&server, &sargs, port, &up, bots).expect("the server");
            setup(&mut d);
            let run = d.run(std::time::Duration::from_secs_f64(warm), Window::Seconds(seconds), TICK_HZ);
            println!("{}", run.json(&extra(&run)));
        }
        _ => { eprintln!("bots stepped|sockets [--phones 50] [--every-ms 1000] [--seconds 20] [--warm 2] [--server <bin> --port <port>]"); std::process::exit(2); }
    }
}
