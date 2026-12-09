//! False Alarm's rules, apart from the room: the phrases (src/phrases.json, the page's copy), their categories, the
//! checks on a player's own list, the deal and the round's time.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use kitten_wire::json::{parse, Value};

/// A built-in phrase and its categories.
pub struct Phrase { pub text: String, pub types: Vec<String> }

/// Every built-in phrase, its categories (sorted), and each category's phrase count.
pub struct Phrases { pub all: Vec<Phrase>, pub categories: Vec<String>, pub counts: BTreeMap<String, usize> }

/// Categories a new game starts with turned off; players can tick them in the lobby. Chamberlain names family members,
/// so it stays out of public games unless someone turns it on. Thanksgiving and General 2 are the 2021 phrases restored on
/// 2026-11-24; they start off too.
pub const DEFAULT_OFF: [&str; 3] = ["Chamberlain", "General 2", "Thanksgiving"];

/// The built-in phrases, parsed once from the page's src/phrases.json (a phrase's Type is a list of categories; older
/// data used a single string).
pub fn phrases() -> &'static Phrases {
    static P: OnceLock<Phrases> = OnceLock::new();
    P.get_or_init(|| {
        let v = parse(include_str!("../../../src/phrases.json")).expect("src/phrases.json parses");
        let all: Vec<Phrase> = v.as_arr().expect("an array").iter().map(|p| {
            let text = p.get("Phrase").and_then(Value::as_str).expect("a Phrase").to_string();
            let types = match p.get("Type") {
                Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
                Some(Value::Str(s)) => vec![s.clone()],
                _ => vec![],
            };
            Phrase { text, types }
        }).collect();
        let mut counts = BTreeMap::new();
        for p in &all { for t in &p.types { *counts.entry(t.clone()).or_insert(0) += 1; } }
        let categories = counts.keys().cloned().collect();
        Phrases { all, categories, counts }
    })
}

/// The categories a new game starts with: all but DEFAULT_OFF.
pub fn default_enabled() -> Vec<String> {
    phrases().categories.iter().filter(|c| !DEFAULT_OFF.contains(&c.as_str())).cloned().collect()
}

/// The limits on players' own lists (the page's src/client/savedLists.js matches them).
pub const LISTS_PER_GAME: usize = 5;
pub const PHRASES_PER_LIST: usize = 100;
pub const PHRASE_LENGTH: usize = 40;
pub const NAME_LENGTH: usize = 24;
/// Raw lines accepted before trimming and deduping (a paste with blank lines).
pub const RAW_LINES: usize = 300;
/// A raw name or phrase longer than this (UTF-16 units, as the page counts) is refused before cleaning.
const RAW_LENGTH: usize = 200;

/// Length as the page's JavaScript counts it (UTF-16 units), so both sides agree on the limits.
pub fn js_len(s: &str) -> usize { s.encode_utf16().count() }

/// Control characters and zero-width or bidi marks: not text a player can see.
fn invisible(c: char) -> bool {
    matches!(c as u32, 0x00..=0x1f | 0x7f..=0x9f | 0x200b..=0x200f | 0x202a..=0x202e | 0x2060..=0x2064 | 0xfeff)
}

/// Invisible characters out, runs of white space as one space, trimmed.
pub fn clean(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut space = false;
    for c in s.chars().filter(|c| !invisible(*c)) {
        if c.is_whitespace() { space = true; continue; }
        if space && !out.is_empty() { out.push(' '); }
        space = false;
        out.push(c);
    }
    out
}

/// A player's list as sent: its name and the phrases' JSON array. Returns the cleaned name and phrases (blank lines and
/// repeats, in any case, dropped), or the reason the page shows.
pub fn validate_list(name: &str, phrases_json: &str) -> Result<(String, Vec<String>), String> {
    if js_len(name) > RAW_LENGTH { return Err("Invalid list name.".into()); }
    let n = clean(name);
    if n.is_empty() { return Err("A list needs a name.".into()); }
    if js_len(&n) > NAME_LENGTH { return Err(format!("List names can be at most {NAME_LENGTH} characters.")); }
    let raw = match parse(phrases_json) { Ok(Value::Arr(a)) if a.len() <= RAW_LINES => a, _ => return Err("Invalid phrases.".into()) };
    let mut seen = std::collections::HashSet::new();
    let mut out = vec![];
    for p in &raw {
        let Some(p) = p.as_str() else { return Err("Invalid phrases.".into()) };
        if js_len(p) > RAW_LENGTH { return Err("Invalid phrases.".into()); }
        let t = clean(p);
        if t.is_empty() { continue; }
        if js_len(&t) > PHRASE_LENGTH {
            let head: String = t.chars().take(20).collect();
            return Err(format!("Phrases can be at most {PHRASE_LENGTH} characters: \"{head}…\""));
        }
        if seen.insert(t.to_lowercase()) { out.push(t); }
    }
    if out.is_empty() { return Err("A list needs at least one phrase.".into()); }
    if out.len() > PHRASES_PER_LIST { return Err(format!("Lists can have at most {PHRASES_PER_LIST} phrases.")); }
    Ok((n, out))
}

/// A key the page made (a list's id on its phone, or a list's key here): letters and digits, 1 to 64.
pub fn is_id(s: &str) -> bool { (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric()) }

/// The round's whole time at this score, in ms: 10 s, shorter with each right tap and twice as much with each wrong one.
pub fn max_time(correct: u32, incorrect: u32) -> u64 {
    1000 + (9000.0 * 0.95f64.powi((correct + incorrect * 2) as i32)).round() as u64
}

/// The room's random numbers (splitmix64): seeded per game, so a test's deal is the same every run.
#[derive(Clone, Debug)]
pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: usize) -> usize { (self.next() % n as u64) as usize }
    pub fn shuffle<T>(&mut self, a: &mut [T]) { for i in (1..a.len()).rev() { a.swap(i, self.below(i + 1)); } }
}

/// One phone's part of a round: the phrases it shouts (the first is live) and the buttons it taps, with its tally.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Hand { pub phrases: std::collections::VecDeque<String>, pub buttons: Vec<String>, pub correct: u32, pub incorrect: u32, pub others: u32 }

impl Hand {
    /// The live phrase ('' once it said them all).
    pub fn phrase(&self) -> &str { self.phrases.front().map_or("", String::as_str) }
    /// The buttons it shows: its first four, in alphabetical order.
    pub fn shown(&self) -> Vec<&str> {
        let mut b: Vec<&str> = self.buttons.iter().take(4).map(String::as_str).collect();
        b.sort();
        b
    }
}

/// Deals `pool` to `players` (slots): each phrase goes to one player to shout and the next player in a shuffled order to
/// tap, the order shuffled again each time round (the 2013 deal).
pub fn deal(mut pool: Vec<String>, players: &[u32], rng: &mut Rng) -> BTreeMap<u32, Hand> {
    let mut hands: BTreeMap<u32, Hand> = players.iter().map(|s| (*s, Hand::default())).collect();
    let n = players.len();
    if n == 0 { return hands; }
    rng.shuffle(&mut pool);
    let mut order = players.to_vec();
    let mut cur = 0;
    for p in pool {
        if cur == 0 { rng.shuffle(&mut order); }
        let other = (cur + 1) % n;
        hands.get_mut(&order[other]).unwrap().buttons.push(p.clone());
        hands.get_mut(&order[cur]).unwrap().phrases.push_back(p);
        cur = (cur + 1) % n;
    }
    hands
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_phrases_154_in_9_categories_three_off_by_default() {
        let p = phrases();
        assert_eq!((p.all.len(), p.categories.len()), (154, 9));
        assert!(p.all.iter().all(|p| !p.types.is_empty()));
        assert_eq!(p.counts.values().sum::<usize>(), p.all.iter().map(|p| p.types.len()).sum());
        let on = default_enabled();
        assert_eq!(on.len(), 6);
        assert!(DEFAULT_OFF.iter().all(|c| p.categories.iter().any(|k| k == c) && !on.iter().any(|k| k == c)));
    }

    #[test]
    fn a_list_is_trimmed_its_blank_lines_and_repeats_dropped_its_spaces_collapsed() {
        let (n, ps) = validate_list("  My\u{200b}  list ", r#"["  Hello   there ", "", "hello there", "Bye\u0000", "  "]"#).unwrap();
        assert_eq!(n, "My list");
        assert_eq!(ps, vec!["Hello there", "Bye"]);
        // Exactly at the limits is fine.
        let name = "n".repeat(NAME_LENGTH);
        let many: Vec<String> = (0..PHRASES_PER_LIST).map(|i| format!("\"{}{i:03}\"", "p".repeat(PHRASE_LENGTH - 3))).collect();
        assert_eq!(validate_list(&name, &format!("[{}]", many.join(","))).unwrap().1.len(), PHRASES_PER_LIST);
        // One past each is refused with its reason.
        assert_eq!(validate_list(&format!("{name}x"), r#"["a"]"#).unwrap_err(), "List names can be at most 24 characters.");
        assert!(validate_list("a", &format!(r#"["{}"]"#, "x".repeat(41))).unwrap_err().starts_with("Phrases can be at most 40 characters: \"xxxxxxxxxxxxxxxxxxxx…"));
        let over: Vec<String> = (0..=PHRASES_PER_LIST).map(|i| format!("\"p{i}\"")).collect();
        assert_eq!(validate_list("a", &format!("[{}]", over.join(","))).unwrap_err(), "Lists can have at most 100 phrases.");
        assert_eq!(validate_list("  ", r#"["a"]"#).unwrap_err(), "A list needs a name.");
        assert_eq!(validate_list("a", r#"["", " "]"#).unwrap_err(), "A list needs at least one phrase.");
        for bad in [r#"{}"#, r#"[1]"#, "not json", &format!("[{}]", vec!["\"a\""; RAW_LINES + 1].join(","))] {
            assert_eq!(validate_list("a", bad).unwrap_err(), "Invalid phrases.", "{bad}");
        }
        assert_eq!(validate_list(&"x".repeat(201), r#"["a"]"#).unwrap_err(), "Invalid list name.");
        // An emoji counts two, as the page counts it.
        assert_eq!(js_len("😀"), 2);
    }

    #[test]
    fn the_round_is_10_s_and_shortens_5_percent_a_right_tap_twice_that_a_wrong_one() {
        assert_eq!(max_time(0, 0), 10_000);
        assert_eq!(max_time(1, 0), 1000 + 8550);
        assert_eq!(max_time(0, 1), max_time(2, 0));
        assert!(max_time(100, 0) < 1100);
    }

    #[test]
    fn a_deal_gives_every_phrase_to_one_shouter_and_one_other_tapper() {
        let pool: Vec<String> = (0..30).map(|i| format!("p{i}")).collect();
        let hands = deal(pool.clone(), &[0, 3, 7], &mut Rng(1));
        assert_eq!(hands.values().map(|h| h.phrases.len()).collect::<Vec<_>>(), vec![10, 10, 10]);
        assert_eq!(hands.values().map(|h| h.buttons.len()).sum::<usize>(), 30);
        for (s, h) in &hands { for p in &h.phrases { assert!(!h.buttons.contains(p), "slot {s} taps its own {p}"); } }
        let mut all: Vec<&String> = hands.values().flat_map(|h| h.phrases.iter()).collect();
        all.sort();
        assert_eq!(all.len(), 30);
        assert_eq!(deal(pool.clone(), &[0, 3, 7], &mut Rng(1)), hands, "the same seed deals the same");
        assert_ne!(deal(pool, &[0, 3, 7], &mut Rng(2)), hands);
    }
}
