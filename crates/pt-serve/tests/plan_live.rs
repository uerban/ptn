//! `POST /plan` with `live: true`: the search uses the trips' live times.

#[path = "common/mod.rs"]
mod common;

use pt_core::engine::testkit::{
    build_v2_ptb, utc_origins, ServicePoolSpec, SoaRoute, SoaStop, StopRoutes, V1Feed, V1Trip,
    V2Feed,
};
use pt_serve::app::{plan::plan, Resp};
use pt_serve::rt::{RtSnapshot, TripUpdate};
use pt_serve::{Generation, Metrics, ServerCtx};
use pt_shared::clock::MockClock;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

const START: u32 = 20261001;
const DAYS: usize = 8;

/// LATE S0@10:00 → S1@10:10 and NEXT an hour after it, every day.
fn bundle() -> Vec<u8> {
    let stop = |id| SoaStop {
        id,
        name: id,
        lat: 0.0,
        lon: 0.0,
        parent: None,
        wheelchair: 0,
    };
    let trip = |id, rows| V1Trip {
        id,
        rows,
        ..V1Trip::default()
    };
    build_v2_ptb(&V2Feed {
        base: V1Feed {
            stops: &[stop("S0"), stop("S1")],
            routes: &[SoaRoute {
                id: "R",
                agency: "",
                short: "1",
                long: "",
                color: "",
                text_color: "",
                route_type: 3,
            }],
            trips: &[
                trip("LATE", &[(1, 0, 36_000), (2, 1, 36_600)]),
                trip("NEXT", &[(1, 0, 39_600), (2, 1, 40_200)]),
            ],
            stop_routes: StopRoutes::Served,
            feed_start_date: START,
            city_tz_offset_seconds: 0,
            services: ServicePoolSpec {
                window_days: DAYS as u16,
                pool: &[&[0xFF]],
                service_to_bitfield: &[0],
            },
            transfers: &[],
            boarding: &[],
            stop_index: false,
        },
        origins: &utc_origins(START, DAYS, 0),
        blocks: &[None, None],
        feed_rank: 0,
        derive_block_inseat: false,
        frequencies: &[],
        quarantined_frequency_trips: &[],
        strip_carry: false,
    })
}

struct Server {
    ctx: Arc<ServerCtx>,
    _dir: tempfile::TempDir,
}

impl Server {
    fn new() -> Self {
        let (dir, config, _clock) = common::isolated_config();
        let path = dir.path().join("live.ptb");
        std::fs::write(&path, bundle()).unwrap();
        let gen = Generation::from_paths(&path, None, "test".into(), pt_core::PatternMode::Off)
            .expect("generation");
        Server {
            ctx: ServerCtx::new(gen, config, Arc::new(Metrics::default())),
            _dir: dir,
        }
    }

    fn publish(&self, updates: &[(&str, TripUpdate)]) {
        let merged: HashMap<String, TripUpdate> = updates
            .iter()
            .map(|(key, update)| (key.to_string(), update.clone()))
            .collect();
        self.ctx
            .rt
            .publish(RtSnapshot::from_merged(merged, Vec::new()));
    }

    /// The first journey from S0 to S1 after 10:05 on 4 October.
    fn first(&self, live: bool) -> serde_json::Value {
        let body = serde_json::json!({
            "entryStops": [{ "stopId": "S0", "walkSecs": 0 }],
            "exitStops": [{ "stopId": "S1", "walkSecs": 0 }],
            "departureSecs": 36_300,
            "date": "20261004",
            "live": live,
        });
        let noon = utc_origins(START, DAYS, 0)[3] as u64 + 36_300;
        let clock = MockClock::new(SystemTime::UNIX_EPOCH + Duration::from_secs(noon));
        let gen = self.ctx.current_generation();
        let Resp::Json { status, body } = plan(
            body.to_string().as_bytes(),
            &gen,
            &mut None,
            &self.ctx,
            &clock,
            None,
        ) else {
            panic!("expected JSON");
        };
        assert_eq!(status, 200, "{body}");
        serde_json::from_str::<serde_json::Value>(&body).unwrap()[0]["legs"][0].clone()
    }
}

fn late(delay_seconds: i32) -> TripUpdate {
    TripUpdate {
        delay_seconds,
        ..TripUpdate::default()
    }
}

#[test]
fn a_late_bus_is_found_only_when_the_client_asks_for_live_times() {
    let server = Server::new();
    server.publish(&[("LATE", late(600))]);
    let leg = server.first(true);
    assert_eq!(leg["trip_id"], "LATE");
    assert_eq!(leg["depart_secs"], 36_600);
    assert_eq!(leg["arrive_secs"], 37_200);
    assert_eq!(leg["appliedDelaySeconds"], 600);

    let leg = server.first(false);
    assert_eq!(leg["trip_id"], "NEXT");
    assert!(leg.get("appliedDelaySeconds").is_none());
}

#[test]
fn the_service_date_of_an_update_is_respected() {
    let server = Server::new();
    server.publish(&[("LATE", late(600)), ("LATE|20261005", late(600))]);
    assert_eq!(server.first(true)["trip_id"], "NEXT");
    server.publish(&[("LATE", late(600)), ("LATE|20261004", late(600))]);
    assert_eq!(server.first(true)["trip_id"], "LATE");
}

#[test]
fn a_cancelled_trip_is_not_offered_and_a_new_poll_is_used_at_once() {
    let server = Server::new();
    assert_eq!(server.first(true)["trip_id"], "NEXT");
    let gone = TripUpdate {
        cancelled: true,
        ..TripUpdate::default()
    };
    server.publish(&[("NEXT", gone)]);
    // Only the next morning's run is left.
    assert_eq!(server.first(true)["trip_id"], "LATE");
    server.publish(&[]);
    assert_eq!(server.first(true)["trip_id"], "NEXT");
}
