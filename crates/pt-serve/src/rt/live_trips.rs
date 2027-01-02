// crates/pt-serve/src/rt/live_trips.rs

//! A snapshot's trip updates as the planner reads them.

use crate::bundle::Generation;
use crate::rt::state::RtSnapshot;
use pt_core::engine::v2::LiveTrips;
use std::sync::{Arc, Mutex};

/// The last [`LiveTrips`] built from a snapshot, with the generation it was
/// built for. It lives in the snapshot, so it goes when the next one comes.
#[derive(Debug, Default)]
pub struct LiveTripsCache(Mutex<Option<(String, Arc<LiveTrips>)>>);

/// The updates of `snapshot` against the trips of `gen`. The first search after
/// a poll builds them in one pass over the trip ids; the rest share them.
pub fn live_trips(snapshot: &RtSnapshot, gen: &Generation, now_unix: i64) -> Arc<LiveTrips> {
    let mut cached = snapshot
        .live_trips
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((id, live)) = cached.as_ref() {
        if *id == gen.generation_id {
            return live.clone();
        }
    }
    let live = Arc::new(build(snapshot, gen, now_unix));
    *cached = Some((gen.generation_id.clone(), live.clone()));
    live
}

fn build(snapshot: &RtSnapshot, gen: &Generation, now_unix: i64) -> LiveTrips {
    let mut live = LiveTrips::default();
    if snapshot.by_trip.is_empty() {
        return live;
    }
    for trip in 0..gen.reader.num_trips() {
        // One unreadable trip must not take live times from the others.
        let Ok(trip_id) = gen.reader.trip_id(trip) else {
            continue;
        };
        let Some(keys) = snapshot.by_trip.get(trip_id) else {
            continue;
        };
        let trip = trip as u32;
        // The feed's own service dates win. The bare key repeats one of them
        // and counts only when it is alone.
        let mut dated = false;
        for key in keys {
            let Some(date) = key.split_once('|').and_then(|(_, d)| d.parse().ok()) else {
                continue;
            };
            if let Some(update) = snapshot.merged.get(key) {
                live.set(&gen.reader, trip, date, moved(update));
                dated = true;
            }
        }
        if !dated {
            if let Some(update) = snapshot.merged.get(trip_id) {
                let _ = live.set_undated(&gen.reader, trip, now_unix, moved(update));
            }
        }
    }
    live
}

/// The run's delay, or `None` when it is not running.
fn moved(update: &crate::rt::parser::TripUpdate) -> Option<i64> {
    (!update.cancelled && !update.deleted).then_some(i64::from(update.delay_seconds))
}
