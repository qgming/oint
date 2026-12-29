use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

const SAMPLE_INTERVAL: Duration = Duration::from_millis(300);
const SAMPLE_WINDOW: Duration = Duration::from_secs(3);
const MIN_OBSERVED_DURATION: Duration = Duration::from_millis(50);
const UNITS_PER_TOKEN: u64 = 4;

#[derive(Clone, Copy, Debug)]
pub(in crate::runtime) struct OutputRate {
    pub tokens_per_second: f64,
    pub estimated: bool,
}

struct Sample {
    at: Instant,
    units: u64,
}

struct ResponseTiming {
    first: Instant,
    last: Instant,
    units: u64,
}

#[derive(Default)]
pub(super) struct OutputSpeed {
    response: Option<ResponseTiming>,
    samples: VecDeque<Sample>,
    paused: bool,
    completed_duration: Duration,
    has_unmeasured_response: bool,
}

impl OutputSpeed {
    pub(super) fn text(
        &mut self,
        text: &str,
        now: Instant,
        displayed: Option<OutputRate>,
    ) -> Option<OutputRate> {
        if self.paused {
            self.end_response();
        }
        let displayed = displayed.filter(|_| {
            self.response
                .as_ref()
                .is_some_and(|response| now - response.last <= SAMPLE_WINDOW)
        });
        let response = self.response.get_or_insert_with(|| ResponseTiming {
            first: now,
            last: now,
            units: 0,
        });
        response.last = now;
        // Approximate one token per four ASCII characters and one per other
        // Unicode scalar. Counting units makes the estimate chunk-independent.
        response.units += text
            .chars()
            .map(|ch| if ch.is_ascii() { 1 } else { UNITS_PER_TOKEN })
            .sum::<u64>();

        if self
            .samples
            .back()
            .is_some_and(|sample| now - sample.at < SAMPLE_INTERVAL)
        {
            return displayed;
        }
        while self
            .samples
            .front()
            .is_some_and(|sample| now - sample.at > SAMPLE_WINDOW)
        {
            self.samples.pop_front();
        }
        let rate = self.samples.front().map(|start| {
            let tokens = (response.units - start.units) as f64 / UNITS_PER_TOKEN as f64;
            OutputRate {
                tokens_per_second: tokens / (now - start.at).as_secs_f64(),
                estimated: true,
            }
        });
        self.samples.push_back(Sample {
            at: now,
            units: response.units,
        });
        rate.or(displayed)
    }

    pub(super) fn pause_response(&mut self) {
        // Some protocols announce a tool before sending the model call's
        // usage. Keep its duration until the usage or the next text arrives.
        self.paused = self.response.is_some();
    }

    pub(super) fn start_response(&mut self) {
        self.end_response();
    }

    fn end_response(&mut self) -> Option<ResponseTiming> {
        self.paused = false;
        self.samples.clear();
        let response = self.response.take()?;
        let elapsed = response.duration();
        self.completed_duration += elapsed;
        self.has_unmeasured_response |= elapsed < MIN_OBSERVED_DURATION;
        Some(response)
    }

    pub(super) fn reported(
        &mut self,
        tokens: u64,
        turn_total: bool,
        displayed: Option<OutputRate>,
    ) -> Option<OutputRate> {
        let response = self.end_response();
        let elapsed = if turn_total {
            self.completed_duration
        } else {
            response
                .as_ref()
                .map_or(Duration::ZERO, ResponseTiming::duration)
        };
        // A buffered reply can arrive as one frame, without an observable duration.
        if tokens > 0
            && elapsed >= MIN_OBSERVED_DURATION
            && (!turn_total || !self.has_unmeasured_response)
        {
            return Some(OutputRate {
                tokens_per_second: tokens as f64 / elapsed.as_secs_f64(),
                estimated: false,
            });
        }
        displayed.or_else(|| response.and_then(|response| response.estimate()))
    }

    pub(super) fn finish(&mut self) -> Option<OutputRate> {
        let response = self.response.take();
        *self = Self::default();
        response?.estimate()
    }
}

impl ResponseTiming {
    fn duration(&self) -> Duration {
        self.last - self.first
    }

    fn estimate(&self) -> Option<OutputRate> {
        let elapsed = self.duration();
        (elapsed >= MIN_OBSERVED_DURATION).then(|| OutputRate {
            tokens_per_second: self.units as f64 / UNITS_PER_TOKEN as f64 / elapsed.as_secs_f64(),
            estimated: true,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_estimate_uses_recent_samples_and_ignores_chunk_boundaries() {
        let mut speed = OutputSpeed::default();
        let start = Instant::now();
        assert!(speed.text("first", start, None).is_none());
        assert!(
            speed
                .text("a", start + Duration::from_millis(50), None)
                .is_none()
        );
        assert!(
            speed
                .text("b", start + Duration::from_millis(100), None)
                .is_none()
        );
        let rate = speed
            .text("cd好", start + Duration::from_secs(1), None)
            .unwrap();
        assert!(rate.estimated);
        assert_eq!(rate.tokens_per_second, 2.0);
        let rate = speed
            .text("abcd", start + Duration::from_millis(3_500), Some(rate))
            .unwrap();
        assert_eq!(rate.tokens_per_second, 0.4);
        assert!(
            speed
                .text("abcd", start + Duration::from_secs(7), Some(rate))
                .is_none()
        );
    }

    #[test]
    fn aggregates_observed_response_time_for_turn_usage() {
        let mut speed = OutputSpeed::default();
        let start = Instant::now();
        speed.text("first", start, None);
        speed.text(" chunk", start + Duration::from_secs(1), None);
        speed.pause_response();
        speed.text("second", start + Duration::from_secs(5), None);
        speed.text(" chunk", start + Duration::from_secs(7), None);
        let rate = speed.reported(12, true, None).unwrap();
        assert!(!rate.estimated);
        assert_eq!(rate.tokens_per_second, 4.0);
        assert!(speed.reported(12, false, None).is_none());
    }

    #[test]
    fn completion_uses_short_streams_with_measurable_time() {
        let start = Instant::now();
        let mut speed = OutputSpeed::default();
        speed.text("abcd", start, None);
        assert!(speed.finish().is_none());

        speed.text("abcd", start, None);
        assert!(
            speed
                .text("efgh", start + Duration::from_millis(200), None)
                .is_none()
        );
        let rate = speed.finish().unwrap();
        assert!(rate.estimated);
        assert_eq!(rate.tokens_per_second, 10.0);
    }

    #[test]
    fn turn_usage_requires_all_text_segments_to_have_observed_time() {
        let start = Instant::now();
        let mut speed = OutputSpeed::default();
        speed.text("buffered response", start, None);
        speed.start_response();
        speed.text("new", start + Duration::from_secs(1), None);
        let live = speed.text(" response", start + Duration::from_secs(2), None);
        let final_rate = speed.reported(512, true, live).unwrap();
        assert!(final_rate.estimated);
        assert_eq!(
            final_rate.tokens_per_second,
            live.unwrap().tokens_per_second
        );
    }
}
