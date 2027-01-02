//! Live trip delays for one search.
//!
//! A delay moves a whole scheduled run, as the apps show it. The search treats
//! it as the run's shift, the way it already treats one occurrence of a
//! frequency trip, so a late run is boarded at its live time and never at its
//! timetabled one.

use super::time;
use crate::engine::types::EngineError;
use crate::Reader;
use hashbrown::HashMap;
use rustc_hash::FxBuildHasher;

/// Whether this build plans with live times; constant, so the code of a build
/// that does not is dropped.
pub(crate) const LIVE: bool = cfg!(any(test, feature = "live-trips"));

/// Delays by `(trip ordinal, service-date ordinal)`; `None` = not running.
#[derive(Debug, Default)]
pub struct LiveTrips {
    runs: HashMap<(u32, u32), Option<i64>, FxBuildHasher>,
    /// The largest delay and the largest head start: how far a run can move
    /// into the search from a day beside it.
    latest: i64,
    earliest: i64,
}

/// `dep_secs` of a row without a time.
const NO_TIME: u32 = u32::MAX;

/// An undated update belongs to yesterday's run only while that run can still
/// be on the road this long after its timetabled end.
const STILL_RUNNING_SECS: i64 = 3600;

impl LiveTrips {
    pub fn is_empty(&self) -> bool {
        !LIVE || self.runs.is_empty()
    }

    /// Record a run on the service date `yyyymmdd`. `delay` is in seconds;
    /// `None` takes the run out of the search. A date outside the bundle is
    /// ignored.
    pub fn set<B: AsRef<[u8]> + Send + Sync + 'static>(
        &mut self,
        reader: &Reader<B>,
        trip: u32,
        yyyymmdd: u32,
        delay: Option<i64>,
    ) {
        if let Some(date) = time::date_ordinal(reader, yyyymmdd) {
            self.insert(trip, date as u32, delay);
        }
    }

    fn insert(&mut self, trip: u32, date: u32, delay: Option<i64>) {
        let moved = delay.unwrap_or(0);
        self.latest = self.latest.max(moved);
        self.earliest = self.earliest.min(moved);
        self.runs.insert((trip, date), delay);
    }

    /// `(largest head start, largest delay)`, the first at most 0.
    pub(crate) fn range(&self) -> (i64, i64) {
        if LIVE {
            (self.earliest, self.latest)
        } else {
            (0, 0)
        }
    }

    /// Record a run whose update names no service date: yesterday's while it
    /// is still on the road at `now_unix`, otherwise today's.
    pub fn set_undated<B: AsRef<[u8]> + Send + Sync + 'static>(
        &mut self,
        reader: &Reader<B>,
        trip: u32,
        now_unix: i64,
        delay: Option<i64>,
    ) -> Result<(), EngineError> {
        let Ok(now) = time::resolve_time(reader, now_unix) else {
            return Ok(());
        };
        let today = now.date_ordinal;
        let service = reader.trip_service_idx(trip as usize)?;
        let mut date = today;
        if today > 0 && reader.service_active_on_day(service, today - 1) {
            let starts = reader.trip_starts()?;
            let (lo, hi) = (
                starts[trip as usize] as usize,
                starts[trip as usize + 1] as usize,
            );
            for row in (lo..hi).rev() {
                let last = reader.dep_secs(row)?;
                if last == NO_TIME {
                    continue;
                }
                let end = time::origin(reader, today as usize - 1)? + i64::from(last);
                if end + delay.unwrap_or(0) + STILL_RUNNING_SECS >= now_unix {
                    date = today - 1;
                }
                break;
            }
        }
        self.insert(trip, date, delay);
        Ok(())
    }

    /// How far this run is moved, or `None` when it is not running.
    #[inline]
    pub(crate) fn shift(&self, trip: u32, date: u32) -> Option<i64> {
        if !LIVE || self.runs.is_empty() {
            return Some(0);
        }
        self.runs.get(&(trip, date)).copied().unwrap_or(Some(0))
    }

    #[inline]
    pub(crate) fn has(&self, trip: u32, date: u32) -> bool {
        LIVE && !self.runs.is_empty() && self.runs.contains_key(&(trip, date))
    }
}
