//! False Alarm's server binary: `fa-server [--bind 127.0.0.1:3001] [--max-conns 512] [--max-conns-per-ip 64]`.
//! TLS is the proxy's job (Caddy on realtime-1); ALLOWED_ORIGINS lists the pages that may connect (empty: any); BUILD_ID
//! is the build the phones compare with theirs. It exits 1 when the simulation thread panics or stalls, so systemd
//! restarts it (kitten-net's supervision). SIGTERM or SIGINT (a deploy, a reboot, Ctrl-C) hands every game to the next
//! process through `$DATA_DIR/handoff.bin` and exits 0; the phones come back to their seats by their tokens, and a
//! running round is not charged for the restart (kitten/README.md "Restarts").

use fa_server::{config, wire, Game, Server, TICK_HZ};
use kitten_net::rooms::{fast_path, Rooms};
use kitten_net::{Config, Restarts};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let opt = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let num = |name: &str, d: usize| opt(name).and_then(|s| s.parse().ok()).unwrap_or(d);
    let bind = opt("--bind").unwrap_or_else(|| "127.0.0.1:3001".into());
    let build = std::env::var("BUILD_ID").unwrap_or_else(|_| "dev".into());
    let cfg = Config {
        tick_hz: TICK_HZ,
        name: "false-alarm".into(),
        build: build.clone(),
        // 50 phones a game, and a party shares one Wi-Fi address.
        max_conns: num("--max-conns", 512),
        max_conns_per_ip: num("--max-conns-per-ip", 64),
        allowed_origins: kitten_net::http::parse_list(&std::env::var("ALLOWED_ORIGINS").unwrap_or_default()),
        // The handoff goes to $DATA_DIR (the unit sets it); one from another wire schema, or older than kitten's
        // 5 minutes, is not restored.
        restarts: Some(Restarts::from_env(wire::SCHEMA_HASH)),
        ..Config::default()
    };
    let handoff = cfg.restarts.as_ref().and_then(|r| r.dir.as_ref()).map_or("none (no DATA_DIR)".into(), |d| d.join("handoff.bin").display().to_string());
    let server = match kitten_net::Server::bind(bind.as_str(), cfg) {
        Ok(s) => s,
        Err(e) => { eprintln!("fa-server: cannot bind {bind}: {e}"); std::process::exit(2); }
    };
    eprintln!("fa-server {build} on ws://{} (/health, /metrics; handoff {handoff})", server.local_addr());
    let mut rooms = Rooms::<Game>::new(config());
    let seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(1, |d| d.as_nanos() as u64);
    rooms.shared = Server { build, seed };
    let exit = server.run(rooms, Some(fast_path::<fa_server::Wire>()));
    eprintln!("fa-server: {exit:?}");
    std::process::exit(exit.code());
}
