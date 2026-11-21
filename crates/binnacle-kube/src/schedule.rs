//! When a CronJob runs next, from its schedule as the CronJob controller reads it: five fields or a macro such as
//! `@daily`, in the CronJob's time zone.
use croner::parser::{CronParser, Seconds};
use jiff::Timestamp;
use jiff::tz::TimeZone;

/// The first run of `schedule` after `after`, in `time_zone` (an IANA name), or UTC when the CronJob names none: the
/// controller then uses its own zone, which the API does not tell. None for a schedule or zone it cannot read, or a
/// schedule that never runs, such as February 30.
pub fn next_run(schedule: &str, time_zone: Option<&str>, after: Timestamp) -> Option<Timestamp> {
    let zone = match time_zone {
        Some(name) => TimeZone::get(name).ok()?,
        None => TimeZone::UTC,
    };
    // Like the controller: five fields, and `5/15` for 5 to the end in steps of 15.
    CronParser::builder()
        .seconds(Seconds::Disallowed)
        .sloppy_ranges(true)
        .build()
        .parse(schedule)
        .ok()?
        .find_next_occurrence(&after.to_zoned(zone), false)
        .ok()
        .map(|next| next.timestamp())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn next(schedule: &str, after: &str) -> Option<String> {
        next_run(schedule, None, after.parse().unwrap()).map(|at| at.to_string())
    }

    #[test]
    fn finds_the_next_run_of_each_kind_of_field() {
        let cases = [
            (
                "*/15 * * * *",
                "2026-11-20T10:07:30Z",
                Some("2026-11-20T10:15:00Z"),
            ),
            (
                "*/15 * * * *",
                "2026-11-20T10:15:00Z",
                Some("2026-11-20T10:30:00Z"),
            ),
            (
                "5/20 * * * *",
                "2026-11-20T10:30:00Z",
                Some("2026-11-20T10:45:00Z"),
            ),
            (
                "0 3 * * 1-5",
                "2026-11-20T04:00:00Z",
                Some("2026-11-23T03:00:00Z"),
            ),
            (
                "30 12 * JAN mon",
                "2026-11-20T00:00:00Z",
                Some("2027-01-04T12:30:00Z"),
            ),
            (
                "0 0,12 * * *",
                "2026-11-20T00:00:00Z",
                Some("2026-11-20T12:00:00Z"),
            ),
            (
                "@monthly",
                "2026-01-31T23:59:00Z",
                Some("2026-02-01T00:00:00Z"),
            ),
            (
                "@weekly",
                "2026-11-20T00:00:00Z",
                Some("2026-11-22T00:00:00Z"),
            ),
            (
                "@hourly",
                "2026-12-31T23:30:00Z",
                Some("2027-01-01T00:00:00Z"),
            ),
            // Day 13 or a Friday, whichever comes first.
            (
                "0 0 13 * 5",
                "2026-11-21T00:00:00Z",
                Some("2026-11-27T00:00:00Z"),
            ),
            (
                "0 0 13 * *",
                "2026-11-21T00:00:00Z",
                Some("2026-12-13T00:00:00Z"),
            ),
            ("0 0 30 2 *", "2026-11-21T00:00:00Z", None),
            ("61 * * * *", "2026-11-21T00:00:00Z", None),
            ("* * * *", "2026-11-21T00:00:00Z", None),
            ("*/0 * * * *", "2026-11-21T00:00:00Z", None),
        ];
        for (schedule, after, expected) in cases {
            assert_eq!(
                next(schedule, after).as_deref(),
                expected,
                "{schedule} after {after}"
            );
        }
    }

    #[test]
    fn reads_the_schedule_in_its_time_zone() {
        let after = "2026-11-20T10:00:00Z".parse().unwrap();
        assert_eq!(next_run("0 12 * * *", Some("Mars/Olympus"), after), None);
        assert_eq!(
            next_run("0 12 * * *", Some("Etc/GMT-2"), after)
                .map(|at| at.to_string())
                .as_deref(),
            // Etc/GMT-2 is two hours ahead of UTC.
            Some("2026-11-21T10:00:00Z")
        );
        // Paris skips 02:00 to 03:00 on 2027-03-28: that day's 02:30 run happens at 03:00 local, 01:00 UTC.
        let paris = |after: &str| {
            next_run("30 2 * * *", Some("Europe/Paris"), after.parse().unwrap())
                .map(|at| at.to_string())
        };
        assert_eq!(
            paris("2027-03-27T12:00:00Z").as_deref(),
            Some("2027-03-28T01:00:00Z")
        );
        assert_eq!(
            paris("2027-03-28T01:00:00Z").as_deref(),
            Some("2027-03-29T00:30:00Z")
        );
    }
}
