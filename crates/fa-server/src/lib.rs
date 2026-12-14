//! False Alarm's server: a game is a room on kitten's room host (`kitten_net::rooms`; kitten/docs/server-scaffold.md),
//! event-driven, with no tick. A Hello with room '' makes a game with a fresh four-character code; a Hello with a code
//! joins it (a code nobody made is NoGame; a phone during a round it wasn't dealt into waits in its seat for the next); the
//! host seats up to 50 phones a game (Full past them), keeps resume tokens (a newer connection with a seat's token takes it,
//! and the old one hears Replaced), answers Pings on the reader thread, and hands every game to the next
//! process on a restart.
//!
//! What every phone shares (the lobby's categories and lists, the score, the round's timer, how many are in) is one JSON
//! state at a version: the Welcome carries it whole and every change reaches every phone as one Patch, the JSON merge
//! patch from the version before, encoded once. What is one phone's own goes to it alone: its Hand (the phrase it shouts
//! and its buttons) and its Result when the round ends. A round's only timer is its end (`Schedule::At`): a right tap
//! moves it, a wrong one brings it closer, and the room wakes once when it comes. A restart doesn't charge the round the
//! outage (`Room::restored` moves its end on by the time the server was away).
//!
//! The messages are wire.rs, generated from wire.schema.json (`pnpm run wire`).

pub mod game;
pub mod wire;

use std::collections::BTreeMap;
use std::sync::Arc;

use kitten_net::rooms::{Codes, Players, Room, RoomsConfig, Schedule, Session};
use kitten_net::{Joined, Prom};
use kitten_wire::detail::diff;
use kitten_wire::json::{parse as parse_json, write_str, Value};

use game::{Hand, Rng};

/// Not a wake rate: kitten-net ticks at it only while a room asks for `Schedule::Tick`, and these rooms never do, so the
/// server wakes only for a message or a room's `Schedule::At` (0 timer wakes a second idle; tests/room.rs pins it). It
/// sets the per-connection message budget (`max(2 x 10 + 10, 60)` = 60 a second) and the bots harness's step.
pub const TICK_HZ: u32 = 10;
/// Phones in one game (Sterling, 2026-12-08: every timeline game's room holds 50, well above practical use).
pub const SEATS: u32 = 50;
/// Games held at once.
pub const MAX_GAMES: usize = 1000;

/// One message as its bytes.
pub fn bytes(m: wire::Msg) -> Vec<u8> { let mut b = Vec::new(); m.encode(&mut b); b }

/// The wall clock in Unix ms (the Pong's time: it is answered on the reader thread, outside the host's clock).
fn wall_ms() -> f64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64) }

/// The session messages for the room host, in this schema.
pub struct Wire;

impl Session for Wire {
    type Hello = wire::Hello;
    const SCHEMA: u32 = wire::SCHEMA_HASH;
    fn hello(msg: &[u8]) -> Option<wire::Hello> {
        if msg.first() != Some(&1) { return None; }
        match wire::Msg::decode(msg) { Ok(wire::Msg::Hello(h)) => Some(h), _ => None }
    }
    fn schema(h: &wire::Hello) -> u32 { h.schema }
    fn token(h: &wire::Hello) -> &str { &h.token }
    fn room(h: &wire::Hello) -> &str { &h.room }
    fn bad_version() -> Vec<u8> { bytes(wire::Msg::BadVersion(wire::BadVersion { schema: wire::SCHEMA_HASH })) }
    fn full() -> Vec<u8> { bytes(wire::Msg::Full(wire::Full { seats: SEATS as u8 })) }
    fn restarting() -> Vec<u8> { bytes(wire::Msg::Restarting(wire::Restarting {})) }
    fn no_room() -> Vec<u8> { bytes(wire::Msg::NoGame(wire::NoGame {})) }
    /// A newer connection with this one's token took the seat: a reconnect after a blip, or a duplicated tab.
    fn replaced() -> Vec<u8> { bytes(wire::Msg::Replaced(wire::Replaced {})) }
    /// The page's clock skew comes from this: the Ping's id back with the server's time.
    fn pong(msg: &[u8]) -> Option<Vec<u8>> {
        if msg.first() != Some(&8) { return None; }
        match wire::Msg::decode(msg) { Ok(wire::Msg::Ping(p)) => Some(bytes(wire::Msg::Pong(wire::Pong { id: p.id, now: wall_ms() }))), _ => None }
    }
}

/// The host's settings: up to 1,000 games of 50 phones, codes of four letters and digits, `false_alarm_*`.
pub fn config() -> RoomsConfig {
    RoomsConfig { max_rooms: MAX_GAMES, seats: SEATS, codes: Codes::Random { len: 4, max_len: 4 }, prefix: "false_alarm".into(), tick_hz: TICK_HZ,
        // A party shares one Wi-Fi address: no cap on seats per address (kitten-net's per-address connection cap,
        // main.rs's --max-conns-per-ip, bounds sockets).
        seats_per_addr: 0 }
}

/// What every game reads: the server's build (BUILD_ID), which a page of another build reloads for at its next break,
/// and the seed each new game's deal starts from (0 in tests: every run deals the same).
#[derive(Clone, Debug)]
pub struct Server { pub build: String, pub seed: u64 }
impl Default for Server { fn default() -> Self { Server { build: "dev".into(), seed: 0 } } }

kitten_net::counters! {
    /// The games' counters, as `false_alarm_<name>_total` (the host keeps Full, NoGame, sends and resumes).
    pub struct GameCounters {
        /// Games made; phones welcomed into one (new or back); phones whose connection closed.
        created: u64,
        joined: u64,
        left: u64,
        /// Phones that joined (or came back) during a round they weren't dealt into: Waiting, dealt in at the next Ready.
        waiting: u64,
        /// Rounds dealt, ended by their timer, and moved on by a restart's outage.
        rounds: u64,
        rounds_ended: u64,
        rounds_resumed: u64,
        /// Taps on a phrase someone was shouting, and on one nobody was.
        taps_right: u64,
        taps_wrong: u64,
        /// Requests refused with a reason (a bad list, a list that isn't the phone's, the list cap, bad categories).
        refused: u64,
        lists_added: u64,
        lists_changed: u64,
        lists_removed: u64,
        /// Patches sent (one per phone), their bytes, the welcomes' bytes, hands sent and their bytes.
        patches: u64,
        patch_bytes: u64,
        welcome_bytes: u64,
        hands: u64,
        hand_bytes: u64,
        /// Times the phrase pool was counted for the state's selectedWordCount (a lobby change, never a tap).
        pools: u64,
    }
}

/// A player's own list of phrases, shared with this game as a category.
#[derive(Clone, Debug, PartialEq)]
pub struct List { pub key: String, pub name: String, pub owner: Option<u32>, pub client_id: String, pub phrases: Vec<String> }

/// One game.
pub struct Game {
    /// The room's code, lower case, as the page writes it.
    code: String,
    pub started: bool,
    pub game_over: bool,
    pub num_correct: u32,
    pub num_incorrect: u32,
    /// The round's timer: from `round_start` (the last right tap), it ends at `round_end` (ms, host clock).
    pub round_start: u64,
    pub round_end: u64,
    /// Ticked categories, built-in and list keys, in the order they were ticked.
    pub enabled: Vec<String>,
    pub lists: Vec<List>,
    next_list: u32,
    /// The last round's hands, by slot: who was dealt in.
    pub hands: BTreeMap<u32, Hand>,
    /// Phones connected now (the state's `players`).
    players: usize,
    /// `pool().len()`, the state's selectedWordCount: counted again only when the categories or lists change.
    pool_len: usize,
    rng: Rng,
    /// The shared state's JSON at `version` (what a Welcome carries) and the same parsed (the next patch's base).
    text: String,
    value: Value,
    version: u32,
    pub counters: GameCounters,
}

/// A request's error, which goes back to the phone as Refused.
type Answer = Result<(), String>;

impl Game {
    pub fn code(&self) -> &str { &self.code }
    pub fn state_json(&self) -> &str { &self.text }
    pub fn version(&self) -> u32 { self.version }

    /// The phrases a round deals: enabled built-ins, then enabled lists, each text once (a list's phrase that repeats a
    /// built-in one is dropped, since taps match by text). Nothing enabled deals every built-in.
    pub fn pool(&self) -> Vec<String> {
        let on = |k: &str| self.enabled.iter().any(|e| e == k);
        let mut seen = std::collections::HashSet::new();
        let mut pool = vec![];
        let mut add = |t: &str| if seen.insert(t.to_lowercase()) { pool.push(t.to_string()) };
        for p in &game::phrases().all { if p.types.iter().any(|t| on(t)) { add(&p.text); } }
        for l in &self.lists { if on(&l.key) { for t in &l.phrases { add(t); } } }
        pool
    }

    /// The categories or lists changed: count the pool again.
    fn recount(&mut self) {
        self.pool_len = self.pool().len();
        self.counters.pools += 1;
    }

    fn keys(&self) -> impl Iterator<Item = &str> { game::phrases().categories.iter().map(String::as_str).chain(self.lists.iter().map(|l| l.key.as_str())) }

    fn max_time(&self) -> u64 { game::max_time(self.num_correct, self.num_incorrect) }

    /// The state every phone shares, as JSON.
    fn state(&self) -> String {
        let p = game::phrases();
        let mut s = String::with_capacity(1024);
        let strs = |s: &mut String, v: &mut dyn Iterator<Item = &str>| {
            s.push('[');
            for (i, x) in v.enumerate() { if i > 0 { s.push(','); } write_str(s, x); }
            s.push(']');
        };
        s.push_str(&format!("{{\"started\":{},\"gameOver\":{},\"numCorrect\":{},\"numIncorrect\":{},\"players\":{},\"timer\":",
            self.started, self.game_over, self.num_correct, self.num_incorrect, self.players));
        if self.started { s.push_str(&format!("{{\"end\":{},\"max\":{}}}", self.round_end, self.max_time())); } else { s.push_str("null"); }
        s.push_str(",\"allCategories\":");
        strs(&mut s, &mut p.categories.iter().map(String::as_str));
        s.push_str(",\"enabledCategories\":");
        strs(&mut s, &mut self.enabled.iter().map(String::as_str));
        s.push_str(",\"categoryCounts\":{");
        let counts = p.counts.iter().map(|(k, n)| (k.as_str(), *n)).chain(self.lists.iter().map(|l| (l.key.as_str(), l.phrases.len())));
        for (i, (k, n)) in counts.enumerate() { if i > 0 { s.push(','); } write_str(&mut s, k); s.push_str(&format!(":{n}")); }
        s.push_str("},\"customLists\":[");
        for (i, l) in self.lists.iter().enumerate() {
            if i > 0 { s.push(','); }
            s.push_str("{\"key\":"); write_str(&mut s, &l.key);
            s.push_str(",\"name\":"); write_str(&mut s, &l.name);
            s.push_str(&format!(",\"count\":{},\"owner\":{},\"clientId\":", l.phrases.len(), l.owner.map_or(-1, i64::from)));
            write_str(&mut s, &l.client_id);
            s.push('}');
        }
        s.push_str(&format!("],\"selectedWordCount\":{}}}", self.pool_len));
        s
    }

    /// The state changed: a new version, and its patch to every connected phone but `skip` (a phone welcomed at it).
    fn publish(&mut self, p: &mut Players, skip: Option<u32>) {
        let text = self.state();
        if text == self.text { return; }
        let value = parse_json(&text).expect("the state's own JSON parses");
        let patch = diff(&self.value, &value).map_or_else(|| "{}".to_string(), |v| v.to_string());
        self.text = text;
        self.value = value;
        self.version += 1;
        let msg: Arc<[u8]> = Arc::from(bytes(wire::Msg::Patch(wire::Patch { version: self.version, patch })));
        let slots: Vec<u32> = p.slots().filter(|s| Some(*s) != skip).collect();
        for s in &slots { p.send_shared(*s, &msg); }
        self.counters.patches += slots.len() as u64;
        self.counters.patch_bytes += slots.len() as u64 * msg.len() as u64;
    }

    fn send_hand(&mut self, slot: u32, p: &mut Players) {
        let Some(h) = self.hands.get(&slot) else { return };
        let mut buttons = String::from("[");
        for (i, b) in h.shown().into_iter().enumerate() { if i > 0 { buttons.push(','); } write_str(&mut buttons, b); }
        buttons.push(']');
        let m = bytes(wire::Msg::Hand(wire::Hand { phrase: h.phrase().to_string(), buttons }));
        self.counters.hands += 1;
        self.counters.hand_bytes += m.len() as u64;
        p.send(slot, m);
    }

    fn send_result(&self, slot: u32, p: &mut Players) {
        let Some(h) = self.hands.get(&slot) else { return };
        p.send(slot, bytes(wire::Msg::Tally(wire::Tally { correct: h.correct, incorrect: h.incorrect, others: h.others })));
    }

    /// Ready: a round dealt to every connected phone (a round already running is left alone).
    fn ready(&mut self, p: &mut Players) {
        if self.started { return; }
        let mut pool = self.pool();
        if pool.is_empty() { pool = game::phrases().all.iter().map(|p| p.text.clone()).collect(); }
        let slots: Vec<u32> = p.slots().collect();
        self.hands = game::deal(pool, &slots, &mut self.rng);
        self.started = true;
        self.game_over = false;
        self.num_correct = 0;
        self.num_incorrect = 0;
        self.round_start = p.now_ms();
        self.round_end = self.round_start + self.max_time();
        for s in slots { self.send_hand(s, p); }
        self.counters.rounds += 1;
        self.publish(p, None);
    }

    /// A tap on one of the phone's buttons: right when a phone in the round is shouting it (its next phrase comes up, the
    /// tapper's button goes, and the timer starts again, a little shorter), wrong otherwise (the timer, started when it
    /// was, gets shorter by twice as much). A tap on a phrase the phone doesn't hold is ignored: the second of a double
    /// tap, sent before the new Hand arrived, or a phrase dealt to someone else.
    fn tap(&mut self, slot: u32, phrase: &str, p: &mut Players) -> Answer {
        if !self.started { return Ok(()); }
        let Some(mine) = self.hands.get(&slot) else { return Err("You're not in this round.".into()) };
        if !mine.buttons.iter().any(|b| b == phrase) { return Ok(()); }
        let now = p.now_ms();
        let shouter = self.hands.iter().find(|(_, h)| h.phrase() == phrase && !phrase.is_empty()).map(|(s, _)| *s);
        if let Some(sh) = shouter {
            let h = self.hands.get_mut(&sh).unwrap();
            h.phrases.pop_front();
            h.others += 1;
            let me = self.hands.get_mut(&slot).unwrap();
            me.buttons.retain(|b| b != phrase);
            me.correct += 1;
            self.num_correct += 1;
            self.round_start = now;
            self.round_end = now + self.max_time();
            self.counters.taps_right += 1;
            self.send_hand(sh, p);
            if sh != slot { self.send_hand(slot, p); }
        } else {
            self.hands.get_mut(&slot).unwrap().incorrect += 1;
            self.num_incorrect += 1;
            self.round_end = self.round_start + self.max_time();
            self.counters.taps_wrong += 1;
        }
        self.publish(p, None);
        Ok(())
    }

    fn categories(&mut self, keys: &str, p: &mut Players) -> Answer {
        let bad = || "Invalid categories.".to_string();
        let v = parse_json(keys).map_err(|_| bad())?;
        let arr = v.as_arr().ok_or_else(bad)?;
        let known: Vec<&str> = self.keys().collect();
        if arr.is_empty() || arr.len() > known.len() { return Err(bad()); }
        let mut on: Vec<String> = vec![];
        for k in arr {
            let k = k.as_str().filter(|k| known.contains(k)).ok_or_else(bad)?;
            if !on.iter().any(|e| e == k) { on.push(k.to_string()); }
        }
        // Changes after the start are ignored; the page locks the panel then.
        if self.started { return Ok(()); }
        self.enabled = on;
        self.recount();
        self.publish(p, None);
        Ok(())
    }

    fn add_list(&mut self, slot: u32, client_id: &str, name: &str, phrases: &str, p: &mut Players) -> Answer {
        if !client_id.is_empty() && !game::is_id(client_id) { return Err("Invalid list id.".into()); }
        let (name, phrases) = game::validate_list(name, phrases)?;
        if self.started { return Ok(()); }
        if self.lists.len() >= game::LISTS_PER_GAME { return Err(format!("A game can have at most {} custom lists.", game::LISTS_PER_GAME)); }
        let key = format!("list{}", self.next_list);
        self.next_list += 1;
        self.enabled.push(key.clone());
        self.lists.push(List { key, name, owner: Some(slot), client_id: client_id.to_string(), phrases });
        self.counters.lists_added += 1;
        self.recount();
        self.publish(p, None);
        Ok(())
    }

    /// Only the phone that added a list may change or remove it.
    fn owned(&self, slot: u32, key: &str) -> Result<usize, String> {
        let i = self.lists.iter().position(|l| l.key == key).ok_or("Unknown list.")?;
        if self.lists[i].owner != Some(slot) { return Err("Only the phone that added a list can change it.".into()); }
        Ok(i)
    }

    fn update_list(&mut self, slot: u32, key: &str, name: &str, phrases: &str, p: &mut Players) -> Answer {
        if !game::is_id(key) { return Err("Unknown list.".into()); }
        let (name, phrases) = game::validate_list(name, phrases)?;
        if self.started { return Ok(()); }
        let i = self.owned(slot, key)?;
        self.lists[i].name = name;
        self.lists[i].phrases = phrases;
        self.counters.lists_changed += 1;
        self.recount();
        self.publish(p, None);
        Ok(())
    }

    fn remove_list(&mut self, slot: u32, key: &str, p: &mut Players) -> Answer {
        if !game::is_id(key) { return Err("Unknown list.".into()); }
        if self.started { return Ok(()); }
        let i = self.owned(slot, key)?;
        self.lists.remove(i);
        self.enabled.retain(|k| k != key);
        // Never leave a game with nothing ticked.
        if self.enabled.is_empty() { self.enabled = game::default_enabled(); }
        self.counters.lists_removed += 1;
        self.recount();
        self.publish(p, None);
        Ok(())
    }

    fn handle(&mut self, slot: u32, m: wire::Msg, p: &mut Players) -> Option<Answer> {
        Some(match m {
            wire::Msg::Ready(_) => { self.ready(p); Ok(()) }
            wire::Msg::Tap(t) => self.tap(slot, &t.phrase, p),
            wire::Msg::Categories(c) => self.categories(&c.keys, p),
            wire::Msg::AddList(a) => self.add_list(slot, &a.client_id, &a.name, &a.phrases, p),
            wire::Msg::UpdateList(u) => self.update_list(slot, &u.key, &u.name, &u.phrases, p),
            wire::Msg::RemoveList(r) => self.remove_list(slot, &r.key, p),
            _ => return None,
        })
    }

    /// The round's time is up: every phone in it gets its tally.
    fn end_round(&mut self, p: &mut Players) {
        self.started = false;
        self.game_over = true;
        self.counters.rounds_ended += 1;
        let slots: Vec<u32> = self.hands.keys().copied().collect();
        for s in slots { self.send_result(s, p); }
        self.publish(p, None);
    }
}

impl Room for Game {
    type Session = Wire;
    type Shared = Server;
    type Counters = GameCounters;
    /// v1: the game, its lists and its hands.
    const SAVE_VERSION: u32 = 1;
    /// A code names a game someone made; only '' makes one.
    const MAKES_ROOMS: bool = false;
    /// A phone back with its token while the server still holds its old socket (a network blip or a locked screen, up
    /// to kitten-net's 30 s idle close) takes its seat back, mid-round included, instead of arriving as a new phone that
    /// a running round turns away. The old connection hears Full and stops (a duplicated tab gives way to the copy).
    const TAKEOVER: bool = true;

    fn create(code: &str, s: &mut Server) -> Game {
        let seed = code.bytes().fold(s.seed ^ 0xcbf2_9ce4_8422_2325, |h, b| (h ^ b as u64).wrapping_mul(0x100_0000_01b3));
        s.seed = Rng(s.seed).next();
        let mut g = Game { code: code.to_lowercase(), started: false, game_over: false, num_correct: 0, num_incorrect: 0, round_start: 0, round_end: 0,
            enabled: game::default_enabled(), lists: vec![], next_list: 1, hands: BTreeMap::new(), players: 0, pool_len: 0, rng: Rng(seed),
            text: String::new(), value: Value::Null, version: 0, counters: GameCounters::default() };
        g.recount();
        g.text = g.state();
        g.value = parse_json(&g.text).expect("the state's own JSON parses");
        g.version = 1;
        g.counters.created += 1;
        g
    }

    fn join(&mut self, j: &Joined, _h: &wire::Hello, p: &mut Players, s: &mut Server) {
        self.players = p.connected();
        // The others hear the new count; this phone gets the state at that version whole.
        self.publish(p, Some(j.slot));
        let w = bytes(wire::Msg::Welcome(wire::Welcome { slot: j.slot as u8, token: j.token.hex(), code: self.code.clone(), now: p.now_ms() as f64,
            build: s.build.clone(), version: self.version, game: self.text.clone() }));
        self.counters.welcome_bytes += w.len() as u64;
        p.send(j.slot, w);
        self.counters.joined += 1;
        // Back in a round: its phrase and buttons. In a round it wasn't dealt into (new, or away at the deal): Waiting, and
        // the next Ready deals it in. Back after its round ended: its tally.
        if self.started {
            if self.hands.contains_key(&j.slot) { self.send_hand(j.slot, p); } else {
                p.send(j.slot, bytes(wire::Msg::Waiting(wire::Waiting {})));
                self.counters.waiting += 1;
            }
        } else if self.game_over { self.send_result(j.slot, p); }
    }

    fn message(&mut self, slot: u32, msg: &[u8], p: &mut Players, _s: &mut Server) -> bool {
        let Ok(m) = wire::Msg::decode(msg) else { return false };
        match self.handle(slot, m, p) {
            None => false,
            Some(Ok(())) => true,
            Some(Err(reason)) => {
                p.send(slot, bytes(wire::Msg::Refused(wire::Refused { reason })));
                self.counters.refused += 1;
                true
            }
        }
    }

    fn left(&mut self, _slot: u32, p: &mut Players) {
        self.counters.left += 1;
        self.players = p.connected();
        self.publish(p, None);
    }

    /// A seat that lapsed (its phone gone for ten minutes, or its slot given to a newcomer): out of the round, and its
    /// lists belong to nobody.
    fn lapsed(&mut self, slots: &[u32], p: &mut Players) {
        for s in slots {
            self.hands.remove(s);
            for l in self.lists.iter_mut().filter(|l| l.owner == Some(*s)) { l.owner = None; }
        }
        self.players = p.connected();
        self.publish(p, None);
    }

    /// Wakes once, when the round's time is up.
    fn schedule(&self) -> Schedule { if self.started { Schedule::At(self.round_end) } else { Schedule::Wait } }

    fn wake(&mut self, p: &mut Players, _s: &mut Server) {
        if self.started && p.now_ms() >= self.round_end { self.end_round(p); }
    }

    /// A running round outlives its phones until its time is up.
    fn keep(&self, _p: &Players) -> bool { self.started }

    /// The previous process saved this game at `saved_ms`: a running round goes on now from where it stopped, so the
    /// time the server was away is not the players'.
    fn restored(&mut self, saved_ms: u64, p: &mut Players) {
        self.players = 0;
        if self.started {
            let away = p.now_ms().saturating_sub(saved_ms);
            self.round_start += away;
            self.round_end += away;
            self.counters.rounds_resumed += 1;
        }
        self.publish(p, None);
    }

    fn counters(&self) -> &GameCounters { &self.counters }

    fn save(&mut self) -> Vec<u8> {
        let mut w = kitten_net::save::Writer::new();
        w.bool(self.started).bool(self.game_over).u32(self.num_correct).u32(self.num_incorrect).u64(self.round_start).u64(self.round_end)
            .u64(self.rng.0).u32(self.next_list).u32(self.version);
        w.var(self.enabled.len() as u64);
        for k in &self.enabled { w.str(k); }
        w.var(self.lists.len() as u64);
        for l in &self.lists {
            w.str(&l.key).str(&l.name).u32(l.owner.map_or(u32::MAX, |o| o)).str(&l.client_id).var(l.phrases.len() as u64);
            for t in &l.phrases { w.str(t); }
        }
        w.var(self.hands.len() as u64);
        for (s, h) in &self.hands {
            w.u32(*s).u32(h.correct).u32(h.incorrect).u32(h.others).var(h.phrases.len() as u64);
            for t in &h.phrases { w.str(t); }
            w.var(h.buttons.len() as u64);
            for t in &h.buttons { w.str(t); }
        }
        w.finish()
    }

    fn restore(code: &str, b: &[u8], s: &mut Server) -> Result<Game, String> {
        let mut r = kitten_net::save::Reader::new(b);
        let mut g = Game::create(code, s);
        g.counters = GameCounters::default();
        g.started = r.bool()?;
        g.game_over = r.bool()?;
        g.num_correct = r.u32()?;
        g.num_incorrect = r.u32()?;
        g.round_start = r.u64()?;
        g.round_end = r.u64()?;
        g.rng = Rng(r.u64()?);
        g.next_list = r.u32()?;
        let version = r.u32()?;
        let strs = |r: &mut kitten_net::save::Reader| -> Result<Vec<String>, String> { (0..r.var()?).map(|_| r.str().map(str::to_string)).collect() };
        g.enabled = strs(&mut r)?;
        g.lists = (0..r.var()?).map(|_| -> Result<List, String> {
            let (key, name, owner, client_id) = (r.str()?.to_string(), r.str()?.to_string(), r.u32()?, r.str()?.to_string());
            Ok(List { key, name, owner: (owner != u32::MAX).then_some(owner), client_id, phrases: strs(&mut r)? })
        }).collect::<Result<_, _>>()?;
        g.hands = (0..r.var()?).map(|_| -> Result<(u32, Hand), String> {
            let (slot, correct, incorrect, others) = (r.u32()?, r.u32()?, r.u32()?, r.u32()?);
            let phrases = strs(&mut r)?.into();
            Ok((slot, Hand { phrases, buttons: strs(&mut r)?, correct, incorrect, others }))
        }).collect::<Result<_, _>>()?;
        if !r.done() { return Err("save: trailing bytes".into()); }
        g.recount();
        // The state at the saved version: a phone's Welcome after the restart carries it whole.
        g.text = g.state();
        g.value = parse_json(&g.text).map_err(|e| e.to_string())?;
        g.version = version;
        Ok(g)
    }

    fn gauges<'a>(rooms: impl Iterator<Item = &'a Game>, prom: &mut Prom) {
        let (mut games, mut rounds, mut dealt) = (0usize, 0usize, 0usize);
        for g in rooms { games += 1; if g.started { rounds += 1; dealt += g.hands.len(); } }
        prom.gauge("false_alarm_games", games);
        prom.gauge("false_alarm_rounds_running", rounds);
        prom.gauge("false_alarm_round_players", dealt);
    }
}
