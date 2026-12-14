//! The game server by behavior: kitten's room host over `Game` rooms with detached peers on a held clock (no sockets, no
//! real time). A phone makes a game, others join it by code, a round is dealt, taps right and wrong move the timer, the
//! round ends at its time, lists and categories shape the deal, and a game survives its 50-phone cap, lapsed seats and a
//! restart. Ported from the Node server's vitest suites (Game, categories, customLists, handoff, socketHandlers,
//! roomCap, restart) to the room's messages.

use std::sync::mpsc::{sync_channel, Receiver};
use std::time::Duration;

use fa_server::{bytes, config, game, wire, Game, Server, SEATS};
use kitten_net::rooms::{HostClock, Rooms};
use kitten_net::{ConnInfo, Game as _, Handoff, Out, Peer, Wake};
use kitten_wire::detail::merge;
use kitten_wire::json::{parse, Value};

const T0: u64 = 1_800_000_000_000;

struct Host { r: Rooms<Game>, clock: HostClock, rx: Vec<(u64, Receiver<Out>)> }

/// What a phone got: the messages decoded, and whether its connection was closed.
type Got = (Vec<wire::Msg>, bool);

impl Host {
    fn new() -> Host {
        let clock = HostClock::held(T0);
        let mut r = Rooms::held(config(), clock.clone(), 7);
        r.shared = Server { build: "b1".into(), seed: 0 };
        Host { r, clock, rx: vec![] }
    }
    fn hello(&mut self, id: u64, token: &str, room: &str) -> Got {
        let (tx, rx) = sync_channel(4096);
        self.r.on_open(Peer::detached(id, tx), &ConnInfo { id, addr: "127.0.0.1".parse().unwrap(), path: "/ws".into(), origin: None, proxied: false });
        self.rx.push((id, rx));
        self.send(id, wire::Msg::Hello(wire::Hello { schema: wire::SCHEMA_HASH, token: token.into(), room: room.into() }));
        self.got(id)
    }
    fn send(&mut self, id: u64, m: wire::Msg) { self.r.on_message(id, &bytes(m)); }
    fn got(&self, id: u64) -> Got {
        let rx = &self.rx.iter().rev().find(|(i, _)| *i == id).unwrap().1;
        let (mut msgs, mut closed) = (vec![], false);
        for o in rx.try_iter() { match o.message() { Some(m) => msgs.push(wire::Msg::decode(m).unwrap()), None => closed = true } }
        (msgs, closed)
    }
    fn game(&self, code: &str) -> &Game { self.r.room(&code.to_uppercase()).unwrap() }
    fn ready(&mut self, id: u64) { self.send(id, wire::Msg::Ready(wire::Ready {})); }
    fn tap(&mut self, id: u64, phrase: &str) { self.send(id, wire::Msg::Tap(wire::Tap { phrase: phrase.into() })); }
    fn categories(&mut self, id: u64, keys: &str) { self.send(id, wire::Msg::Categories(wire::Categories { keys: keys.into() })); }
    fn add_list(&mut self, id: u64, client_id: &str, name: &str, phrases: &str) {
        self.send(id, wire::Msg::AddList(wire::AddList { client_id: client_id.into(), name: name.into(), phrases: phrases.into() }));
    }
    /// Makes a game with phones 1..=n; returns phone 1's Welcome. Everyone's inbox is emptied.
    fn table(&mut self, n: u64) -> wire::Welcome {
        let w = welcome(&self.hello(1, "", "")).clone();
        for id in 2..=n { welcome(&self.hello(id, "", &w.code)); }
        for id in 1..=n { self.got(id); }
        w
    }
}

fn welcome(g: &Got) -> &wire::Welcome {
    match g.0.first() { Some(wire::Msg::Welcome(w)) => w, other => panic!("expected a Welcome, got {other:?} (closed {})", g.1) }
}
fn patches(g: &Got) -> Vec<(u32, Value)> {
    g.0.iter().filter_map(|m| if let wire::Msg::Patch(p) = m { Some((p.version, parse(&p.patch).unwrap())) } else { None }).collect()
}
fn hand(g: &Got) -> Option<(String, Vec<String>)> {
    g.0.iter().rev().find_map(|m| if let wire::Msg::Hand(h) = m {
        Some((h.phrase.clone(), parse(&h.buttons).unwrap().as_arr().unwrap().iter().map(|b| b.as_str().unwrap().to_string()).collect()))
    } else { None })
}
fn refused(g: &Got) -> Vec<String> { g.0.iter().filter_map(|m| if let wire::Msg::Refused(r) = m { Some(r.reason.clone()) } else { None }).collect() }
fn num(v: &Value, k: &str) -> f64 { v.get(k).and_then(Value::as_f64).unwrap_or_else(|| panic!("{k} in {}", v.to_string())) }
fn strs(v: &Value, k: &str) -> Vec<String> { v.get(k).unwrap().as_arr().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect() }

/// A right tap now: a phone whose shown buttons hold a phrase someone is shouting. (tapper id, phrase, shouter slot)
fn right_tap(h: &Host, code: &str) -> (u64, String, u32) {
    let g = h.game(code);
    for (slot, hand) in &g.hands {
        for b in hand.shown() {
            if let Some((s, _)) = g.hands.iter().find(|(_, o)| o.phrase() == b) { return (*slot as u64 + 1, b.to_string(), *s); }
        }
    }
    panic!("no right tap on the table");
}

/// A wrong tap now for phone `id`: one of its shown buttons that nobody is shouting.
fn wrong_tap(h: &Host, code: &str, id: u64) -> String {
    let g = h.game(code);
    let mine = &g.hands[&(id as u32 - 1)];
    mine.shown().into_iter().find(|b| !g.hands.values().any(|o| o.phrase() == *b)).expect("a button nobody is shouting").to_string()
}

#[test]
fn a_phone_makes_a_game_others_join_it_by_code_and_everyone_hears_the_count() {
    let mut h = Host::new();
    let a = h.hello(1, "", "");
    let w = welcome(&a).clone();
    assert_eq!(w.code.len(), 4);
    assert!(w.code.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()), "{}", w.code);
    assert_eq!((w.slot, w.now, w.build.as_str(), w.token.len()), (0, T0 as f64, "b1", 32));
    let s = parse(&w.game).unwrap();
    assert_eq!((num(&s, "players"), s.get("started").unwrap().as_bool(), s.get("timer").unwrap().is_null()), (1.0, Some(false), true));
    assert_eq!(strs(&s, "allCategories").len(), 9);
    assert_eq!(strs(&s, "enabledCategories"), game::default_enabled());
    assert_eq!(num(&s, "selectedWordCount") as usize, h.game(&w.code).pool().len());

    // Bob joins by the code, in any case; Alice hears there are two.
    let b = h.hello(2, "", &w.code.to_uppercase());
    let wb = welcome(&b);
    assert_eq!((wb.slot, wb.code.as_str()), (1, w.code.as_str()));
    assert_eq!(num(&parse(&wb.game).unwrap(), "players"), 2.0);
    let pa = patches(&h.got(1));
    assert_eq!(pa.len(), 1);
    assert_eq!(pa[0].0, wb.version, "Alice's patch takes her to Bob's version");
    assert_eq!(pa[0].1.to_string(), r#"{"players":2}"#);
    assert!(patches(&b).is_empty(), "Bob's Welcome is the state already");

    // Bob drops: Alice hears one.
    h.r.on_close(2);
    assert_eq!(patches(&h.got(1))[0].1.to_string(), r#"{"players":1}"#);
}

#[test]
fn a_code_nobody_made_is_no_game_and_a_bad_message_is_counted_not_fatal() {
    let mut h = Host::new();
    assert_eq!(h.hello(1, "", "zzzz"), (vec![wire::Msg::NoGame(wire::NoGame {})], true));
    assert_eq!(h.r.counters.room_unknown, 1);
    let w = h.table(1);
    h.r.on_message(1, &[0xff, 1, 2]);
    h.tap(1, "Calm down!");
    assert!(h.got(1).0.is_empty(), "a tap between rounds is ignored");
    assert_eq!(h.r.counters.bad_messages, 1);
    assert!(h.r.room(&w.code.to_uppercase()).is_some());
}

#[test]
fn ready_deals_every_phone_a_phrase_and_buttons_and_starts_a_10_s_round() {
    let mut h = Host::new();
    let w = h.table(3);
    h.clock.advance(500);
    h.ready(2);
    let mut shouted = vec![];
    for id in 1..=3 {
        let g = h.got(id);
        let (phrase, buttons) = hand(&g).expect("a hand");
        assert!(!phrase.is_empty() && !buttons.is_empty() && buttons.len() <= 4, "{phrase} {buttons:?}");
        let mut sorted = buttons.clone();
        sorted.sort();
        assert_eq!(buttons, sorted, "buttons in alphabetical order");
        shouted.push(phrase);
        let p = patches(&g);
        assert_eq!(p.len(), 1);
        let mut s = parse(&w.game).unwrap();
        merge(&mut s, &p[0].1);
        assert_eq!(s.get("started").unwrap().as_bool(), Some(true));
        assert_eq!((num(s.get("timer").unwrap(), "end"), num(s.get("timer").unwrap(), "max")), ((T0 + 500 + 10_000) as f64, 10_000.0));
    }
    let g = h.game(&w.code);
    assert_eq!(g.hands.len(), 3);
    assert_eq!(g.hands.values().map(|h| h.phrases.len()).sum::<usize>(), g.pool().len(), "every phrase in the pool is dealt");
    // A second Ready while the round runs changes nothing.
    h.ready(1);
    assert!(h.got(1).0.is_empty());
    assert_eq!(h.r.totals().rounds, 1);
}

#[test]
fn a_right_tap_moves_the_shouter_on_takes_the_button_and_restarts_a_shorter_timer_a_wrong_one_costs_double() {
    let mut h = Host::new();
    let w = h.table(3);
    h.ready(1);
    for id in 1..=3 { h.got(id); }
    h.clock.advance(4_000);
    let (tapper, phrase, shouter) = right_tap(&h, &w.code);
    let before = h.game(&w.code).hands[&shouter].phrases.clone();
    h.tap(tapper, &phrase);
    let g = h.game(&w.code);
    assert_eq!(g.hands[&shouter].phrases.len(), before.len() - 1);
    assert!(!g.hands[&(tapper as u32 - 1)].buttons.contains(&phrase));
    assert_eq!((g.num_correct, g.round_start, g.round_end), (1, T0 + 4_000, T0 + 4_000 + 9_550));
    assert_eq!((g.hands[&shouter].others, g.hands[&(tapper as u32 - 1)].correct), (1, 1));
    // The shouter gets its next phrase; the tapper its buttons; everyone one patch.
    let sg = h.got(shouter as u64 + 1);
    assert_eq!(hand(&sg).unwrap().0, before.get(1).cloned().unwrap_or_default());
    for id in 1..=3 {
        let g = if id == shouter as u64 + 1 { sg.clone() } else { h.got(id) };
        let p = patches(&g);
        assert_eq!(p.len(), 1, "phone {id}");
        assert_eq!(p[0].1.to_string(), format!(r#"{{"numCorrect":1,"timer":{{"end":{},"max":9550}}}}"#, T0 + 4_000 + 9_550));
        assert!(p[0].1.to_string().len() < 80);
    }

    // A wrong tap 2 s later: the timer, from the right tap, is two steps shorter.
    h.clock.advance(2_000);
    let wrong = wrong_tap(&h, &w.code, 1);
    h.tap(1, &wrong);
    let g = h.game(&w.code);
    assert_eq!((g.num_incorrect, g.round_start, g.round_end), (1, T0 + 4_000, T0 + 4_000 + game::max_time(1, 1)));
    assert_eq!(h.r.totals().taps_wrong, 1);
}

#[test]
fn the_round_ends_at_its_time_with_one_wake_and_each_phone_gets_its_tally() {
    let mut h = Host::new();
    let w = h.table(2);
    h.ready(1);
    let (tapper, phrase, _) = right_tap(&h, &w.code);
    h.tap(tapper, &phrase);
    for id in 1..=2 { h.got(id); }
    let end = h.game(&w.code).round_end;
    assert_eq!(h.r.wake(), Wake::After(Duration::from_millis(end - T0)), "the host parks until the round's end");
    h.clock.set(end - 1);
    h.r.tick();
    assert!(h.game(&w.code).started);
    h.clock.set(end);
    h.r.tick();
    let g = h.game(&w.code);
    assert!(!g.started && g.game_over);
    for id in 1..=2 {
        let got = h.got(id);
        let tally = got.0.iter().find_map(|m| if let wire::Msg::Tally(t) = m { Some(t.clone()) } else { None }).unwrap();
        assert_eq!(tally.correct, (id == tapper) as u32, "phone {id}");
        let p = patches(&got);
        assert_eq!(p[0].1.to_string(), r#"{"started":false,"gameOver":true,"timer":null}"#);
    }
    assert_eq!(h.r.wake(), Wake::Events, "between rounds nothing is due: the server sleeps");
    assert_eq!((h.r.counters.room_wakes, h.r.counters.room_ticks), (1, 0), "one wake, never a tick");
}

#[test]
fn a_new_phone_during_a_round_waits_in_its_seat_and_one_back_with_its_token_gets_its_hand_and_after_the_round_its_tally() {
    let mut h = Host::new();
    let w = h.table(1);
    let wb = welcome(&h.hello(2, "", &w.code)).clone();
    h.ready(1);
    h.got(1);
    let bob = hand(&h.got(2)).unwrap();
    // Carol arrives mid-round: a seat, the running state, and word that she's in the next round (no hand).
    let carol = h.hello(3, "", &w.code);
    assert!(!carol.1, "her connection stays open");
    assert_eq!(num(&parse(&welcome(&carol).game).unwrap(), "players"), 3.0);
    assert_eq!(&carol.0[1..], &[wire::Msg::Waiting(wire::Waiting {})]);
    assert_eq!(h.r.totals().waiting, 1);
    h.got(1);

    // Bob reloads mid-round: his seat, the state with the timer, and his hand.
    h.r.on_close(2);
    let back = h.hello(4, &wb.token, &w.code);
    let wb2 = welcome(&back);
    assert_eq!(wb2.slot, 1);
    assert!(!parse(&wb2.game).unwrap().get("timer").unwrap().is_null());
    assert_eq!(hand(&back).unwrap(), bob);

    // Away when the round ends, back after: his tally.
    h.r.on_close(4);
    h.clock.advance(10_000);
    h.r.tick();
    let back = h.hello(5, &wb.token, &w.code);
    assert!(back.0.iter().any(|m| matches!(m, wire::Msg::Tally(_))), "{:?}", back.0);
    assert_eq!(h.r.players_resumed(), Some(2));
    // Carol waited through it: no tally, and the next Ready deals her in.
    assert!(!h.got(3).0.iter().any(|m| matches!(m, wire::Msg::Tally(_))));
    h.ready(3);
    assert!(hand(&h.got(3)).is_some());
    assert_eq!(h.game(&w.code).hands.len(), 3);
}

#[test]
fn a_phone_away_at_the_deal_is_told_it_waits_for_the_next_round_when_it_comes_back() {
    let mut h = Host::new();
    let w = h.table(2);
    let wb = welcome(&h.hello(3, "", &w.code)).clone();
    h.r.on_close(3);
    h.ready(1);
    let back = h.hello(4, &wb.token, &w.code);
    assert_eq!(welcome(&back).slot, wb.slot, "its own seat");
    assert!(hand(&back).is_none());
    assert!(back.0.contains(&wire::Msg::Waiting(wire::Waiting {})), "{:?}", back.0);
    // A phone that was dealt in and comes back gets its hand, not Waiting.
    let wa = h.hello(5, &w.token, &w.code);
    assert!(hand(&wa).is_some());
    assert!(!wa.0.contains(&wire::Msg::Waiting(wire::Waiting {})));
}

#[test]
fn the_phrase_pool_is_counted_when_the_lobby_changes_not_on_every_tap() {
    let mut h = Host::new();
    let w = h.table(3);
    let built = h.r.totals().pools;
    h.categories(1, r#"["Fire","Calming"]"#);
    assert_eq!(h.r.totals().pools, built + 1, "a category change counts the pool once");
    let s = parse(h.game(&w.code).state_json()).unwrap();
    assert_eq!(num(&s, "selectedWordCount") as usize, h.game(&w.code).pool().len());
    h.ready(1);
    let dealt = h.r.totals().pools;
    for _ in 0..5 {
        let (tapper, phrase, _) = right_tap(&h, &w.code);
        h.tap(tapper, &phrase);
    }
    assert_eq!(h.game(&w.code).num_correct, 5);
    assert_eq!(h.r.totals().pools, dealt, "taps publish without rebuilding the pool");
}

#[test]
fn only_ticked_categories_are_dealt_chamberlain_never_until_ticked_and_the_last_one_cant_go() {
    let mut h = Host::new();
    let w = h.table(2);
    let pool = h.game(&w.code).pool();
    let chamberlain: Vec<&str> = game::phrases().all.iter().filter(|p| p.types.iter().any(|t| t == "Chamberlain")).map(|p| p.text.as_str()).collect();
    assert!(!chamberlain.is_empty() && chamberlain.iter().all(|c| !pool.iter().any(|p| p == c)), "a new game never deals Chamberlain");

    h.categories(2, r#"["Fire","Chamberlain","Fire"]"#);
    let g = h.game(&w.code);
    assert_eq!(g.enabled, vec!["Fire", "Chamberlain"]);
    let expect = game::phrases().all.iter().filter(|p| p.types.iter().any(|t| t == "Fire" || t == "Chamberlain")).count();
    assert_eq!(g.pool().len(), expect);
    for id in 1..=2 {
        let p = patches(&h.got(id));
        assert_eq!(strs(&p[0].1, "enabledCategories"), vec!["Fire", "Chamberlain"], "a change reaches every phone");
        assert_eq!(num(&p[0].1, "selectedWordCount") as usize, expect);
    }
    for bad in ["[]", r#"["Nope"]"#, "[1]", "{}", "not json"] {
        h.categories(1, bad);
        assert_eq!(refused(&h.got(1)), vec!["Invalid categories."], "{bad}");
    }
    h.ready(1);
    let dealt: Vec<String> = h.game(&w.code).hands.values().flat_map(|h| h.phrases.iter().cloned()).collect();
    assert_eq!(dealt.len(), expect);
    for id in 1..=2 { h.got(id); }
    h.categories(1, r#"["Calming"]"#);
    assert!(h.got(1).0.is_empty(), "after the start a change is ignored");
    assert_eq!(h.game(&w.code).enabled, vec!["Fire", "Chamberlain"]);
}

#[test]
fn a_phones_list_is_ticked_counted_shown_to_everyone_dealt_once_and_only_its_owner_changes_it() {
    let mut h = Host::new();
    let w = h.table(2);
    h.add_list(1, "abc123", " Family ", r#"["Grandma!", "grandma!", "Calm down!", " "]"#);
    let g = h.game(&w.code);
    assert_eq!(g.lists.len(), 1);
    assert_eq!((g.lists[0].key.as_str(), g.lists[0].name.as_str(), g.lists[0].owner), ("list1", "Family", Some(0)));
    assert!(g.enabled.contains(&"list1".to_string()));
    let pool = g.pool();
    assert_eq!(pool.iter().filter(|p| p.to_lowercase() == "calm down!").count(), 1, "a list phrase that repeats a built-in one is dealt once");
    assert!(pool.contains(&"Grandma!".to_string()));
    let p = patches(&h.got(2));
    let s = &p[0].1;
    assert_eq!(num(s.get("categoryCounts").unwrap(), "list1"), 2.0);
    let l = &s.get("customLists").unwrap().as_arr().unwrap()[0];
    assert_eq!((l.get("name").unwrap().as_str(), num(l, "owner"), l.get("clientId").unwrap().as_str()), (Some("Family"), 0.0, Some("abc123")));

    // Bob can tick and untick it, not change or remove it.
    h.categories(2, r#"["Fire"]"#);
    h.send(2, wire::Msg::UpdateList(wire::UpdateList { key: "list1".into(), name: "Mine".into(), phrases: r#"["x"]"#.into() }));
    h.send(2, wire::Msg::RemoveList(wire::RemoveList { key: "list1".into() }));
    assert_eq!(refused(&h.got(2)), vec!["Only the phone that added a list can change it."; 2]);
    h.send(1, wire::Msg::UpdateList(wire::UpdateList { key: "list1".into(), name: "Kin".into(), phrases: r#"["Uncle!"]"#.into() }));
    assert_eq!(h.game(&w.code).lists[0].phrases, vec!["Uncle!"]);
    h.send(1, wire::Msg::UpdateList(wire::UpdateList { key: "list9".into(), name: "Kin".into(), phrases: r#"["Uncle!"]"#.into() }));
    assert_eq!(refused(&h.got(1)), vec!["Unknown list."]);

    // Removing the only ticked list falls back to the defaults.
    h.categories(1, r#"["list1"]"#);
    h.send(1, wire::Msg::RemoveList(wire::RemoveList { key: "list1".into() }));
    assert_eq!(h.game(&w.code).enabled, game::default_enabled());

    // At most five; a bad one is refused with its reason.
    for i in 0..5 { h.add_list(1, "", &format!("L{i}"), r#"["a"]"#); }
    h.got(1);
    h.add_list(1, "", "L6", r#"["a"]"#);
    h.add_list(2, "bad id!", "L7", r#"["a"]"#);
    h.add_list(2, "", "L8", "[]");
    assert_eq!(refused(&h.got(1)), vec!["A game can have at most 5 custom lists."]);
    assert_eq!(refused(&h.got(2)), vec!["Invalid list id.", "A list needs at least one phrase."]);
    assert_eq!(h.r.totals().refused, 6);

    // After the start, list changes are ignored.
    h.ready(1);
    h.add_list(2, "", "Late", r#"["b"]"#);
    assert_eq!(h.game(&w.code).lists.len(), 5);
}

#[test]
fn a_seat_gone_ten_minutes_leaves_the_round_and_its_lists_belong_to_nobody() {
    let mut h = Host::new();
    let w = h.table(2);
    h.add_list(2, "", "Bob's", r#"["Hi!"]"#);
    h.ready(1);
    h.r.on_close(2);
    h.clock.advance(600_000);
    h.r.tick();
    let g = h.game(&w.code);
    assert!(!g.hands.contains_key(&1), "Bob is out of the round");
    assert_eq!(g.lists[0].owner, None);
    assert!(!g.started, "the round ended at its time meanwhile");
}

#[test]
fn a_game_holds_50_phones_deals_a_round_to_all_of_them_and_refuses_the_51st() {
    let mut h = Host::new();
    let w = h.table(SEATS as u64);
    assert_eq!(h.hello(51, "", &w.code), (vec![wire::Msg::Full(wire::Full { seats: 50 })], true));
    assert_eq!(h.r.counters.room_full, 1);
    h.ready(1);
    for id in 1..=SEATS as u64 {
        let g = h.got(id);
        assert!(hand(&g).is_some(), "phone {id}");
        assert_eq!(patches(&g).len(), 1);
    }
    // A right tap is one shared patch to all 50.
    let sends = h.r.send_totals().sends;
    let (tapper, phrase, shouter) = right_tap(&h, &w.code);
    h.tap(tapper, &phrase);
    let hands = if tapper == shouter as u64 + 1 { 1 } else { 2 };
    assert_eq!(h.r.send_totals().sends - sends, SEATS as u64 + hands);
}

#[test]
fn a_restart_hands_the_game_over_and_the_round_is_not_charged_the_outage() {
    let mut h = Host::new();
    let w = h.table(1);
    let wb = welcome(&h.hello(2, "", &w.code)).clone();
    h.add_list(1, "abc", "Ours", r#"["Hey!"]"#);
    h.ready(1);
    h.clock.advance(3_000);
    let (tapper, phrase, _) = right_tap(&h, &w.code);
    h.tap(tapper, &phrase);
    h.clock.advance(2_000);
    let before = h.game(&w.code);
    let (left, hands, enabled) = (before.round_end - (T0 + 5_000), before.hands.clone(), before.enabled.clone());
    let bob = hand(&h.got(2)).unwrap_or_else(|| (hands[&1].phrase().to_string(), vec![]));
    h.r.restarting();
    assert!(h.got(1).0.contains(&wire::Msg::Restarting(wire::Restarting {})));
    let rooms = h.r.save().unwrap();

    // The next process, 4 s later.
    let mut next = Host::new();
    next.clock.set(T0 + 5_000 + 4_000);
    let handoff = Handoff { game: "false-alarm".into(), build: "b1".into(), wire: wire::SCHEMA_HASH, saved_ms: T0 + 5_000, rooms };
    assert_eq!(next.r.restore(handoff).unwrap(), 1);
    let g = next.game(&w.code);
    assert_eq!((g.hands.clone(), g.enabled.clone(), g.lists.len(), g.num_correct), (hands, enabled, 1, 1));
    assert_eq!(g.round_end, T0 + 9_000 + left, "the round has the time it had left when the server stopped");
    assert_eq!(next.r.totals().rounds_resumed, 1);
    let back = next.hello(2, &wb.token, &w.code);
    assert_eq!(welcome(&back).slot, 1, "Bob's seat, by his token");
    assert_eq!(hand(&back).unwrap().0, bob.0);
    assert_eq!(next.r.players_resumed(), Some(1));
    // A wrong tap after the restore shortens the resumed round from where it was.
    let wrong = wrong_tap(&next, &w.code, 2);
    next.tap(2, &wrong);
    let g = next.game(&w.code);
    assert_eq!(g.round_end, g.round_start + game::max_time(1, 1));
}

/// The server's wakes and frames on a held clock (kitten's `Rooms::timer_wakes`: the simulation thread's timer wakes as
/// kitten-net runs them; each message is one more). 50 phones, the lobby, a round of right taps, the round left to run
/// out, and after it. kitten/docs/server-scorecard.md, "Wakes".
#[test]
fn fifty_idle_phones_cost_no_wakes_a_round_wakes_once_at_its_end_and_a_tap_is_one_frame_a_phone() {
    let mut h = Host::new();
    let w = h.table(50);
    let frames = |h: &Host| (1..=50).map(|id| h.got(id).0.len()).sum::<usize>();
    // The lobby: phones in, nobody doing anything. No wake in a minute, nothing sent.
    assert_eq!(h.r.timer_wakes(60_000), 0, "an idle lobby never wakes the server (TICK_HZ is a quantum, not a rate)");
    assert_eq!(frames(&h), 0);
    // A round: a right tap every second for 5 s. The only wakes are the 5 taps (messages); no timer wake, as each tap
    // moves the round's end on.
    h.ready(1);
    frames(&h);
    let mut timer = 0;
    for _ in 0..5 {
        let (tapper, phrase, _) = right_tap(&h, &w.code);
        h.tap(tapper, &phrase);
        timer += h.r.timer_wakes(1_000);
    }
    assert_eq!(timer, 0, "a round in play wakes only for its taps");
    // Per tap: one Patch to each of the 50 phones, and a Hand to the shouter and to the tapper.
    assert_eq!(frames(&h), 5 * (50 + 2));
    // Nobody taps: one wake, at the round's end (at most 10 s), then nothing.
    assert_eq!(h.r.timer_wakes(30_000), 1, "a running round wakes once, when its time is up");
    assert!(h.game(&w.code).game_over);
    assert_eq!(frames(&h), 50 * 2, "the end: a Patch and a Tally to each phone");
    assert_eq!(h.r.timer_wakes(60_000), 0, "after the round nothing is due");
    assert_eq!(h.r.counters.room_ticks, 0, "a False Alarm room never ticks");
}

#[test]
fn a_tap_on_a_phrase_the_phone_doesnt_hold_is_ignored_so_a_double_tap_costs_nothing() {
    let mut h = Host::new();
    let w = h.table(3);
    h.ready(1);
    for id in 1..=3 { h.got(id); }
    let (tapper, phrase, _) = right_tap(&h, &w.code);
    // Both taps of a quick double tap leave before the new Hand arrives: the second is stale, not wrong.
    h.tap(tapper, &phrase);
    h.tap(tapper, &phrase);
    let g = h.game(&w.code);
    assert_eq!((g.num_correct, g.num_incorrect), (1, 0));
    // Nor can a phone take a phrase it was never dealt: someone else's button stays theirs.
    let (other, live, shouter) = right_tap(&h, &w.code);
    let outsider = (1..=3).find(|id| *id != other && *id != shouter as u64 + 1).unwrap();
    h.tap(outsider, &live);
    let g = h.game(&w.code);
    assert_eq!((g.num_correct, g.num_incorrect), (1, 0));
    assert!(g.hands[&(other as u32 - 1)].buttons.contains(&live));
    assert_eq!(h.r.totals().taps_wrong, 0);
}

#[test]
fn a_phone_back_while_its_old_socket_lingers_takes_its_seat_back_mid_round() {
    let mut h = Host::new();
    let w = h.table(1);
    let wb = welcome(&h.hello(2, "", &w.code)).clone();
    h.ready(1);
    h.got(1);
    let bob = hand(&h.got(2)).unwrap();
    // Bob's phone lost its network; the server still holds his dead socket when the page comes back with its token.
    let back = h.hello(3, &wb.token, &w.code);
    let wb2 = welcome(&back);
    assert_eq!((wb2.slot, wb2.token.as_str()), (wb.slot, wb.token.as_str()), "his own seat, not a new player");
    assert_eq!(hand(&back).unwrap(), bob);
    assert_eq!(h.r.totals().waiting, 0);
    // The old connection is told it was replaced (another tab, not a full game) and closed; the count stays two.
    assert_eq!(h.got(2), (vec![wire::Msg::Replaced(wire::Replaced {})], true));
    assert_eq!(num(&parse(h.game(&w.code).state_json()).unwrap(), "players"), 2.0);
}
