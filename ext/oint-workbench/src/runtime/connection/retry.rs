use std::time::{Duration, Instant};

pub(super) const MAX_ATTEMPTS: u8 = 5;

const INITIAL_DELAY: Duration = Duration::from_secs(1);

pub(super) fn resume_prompt_payload() -> String {
    serde_json::json!({
        "text": "继续。请从中断处接着完成任务，检查已完成的操作，避免重复执行。",
        "attachments": [],
    })
    .to_string()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::runtime) struct RetryAttempt {
    pub number: u8,
    pub delay: Duration,
    pub call_id: String,
}

#[derive(Debug, Clone)]
pub(in crate::runtime) struct RetryState {
    turn_id: String,
    attempts: u8,
    next_at: Option<Instant>,
    current: Option<RetryAttempt>,
}

impl RetryState {
    pub(super) fn new(turn_id: impl Into<String>) -> Self {
        let turn_id = turn_id.into();
        Self {
            turn_id,
            attempts: 0,
            next_at: None,
            current: None,
        }
    }

    pub(super) fn schedule_next(&mut self, now: Instant) -> Option<RetryAttempt> {
        if self.attempts >= MAX_ATTEMPTS {
            self.next_at = None;
            return None;
        }

        self.attempts += 1;
        let delay = INITIAL_DELAY.saturating_mul(1_u32 << (self.attempts - 1));
        self.next_at = Some(now + delay);
        let attempt = RetryAttempt {
            number: self.attempts,
            delay,
            call_id: format!("connection-retry:{}:{}", self.turn_id, self.attempts),
        };
        self.current = Some(attempt.clone());
        Some(attempt)
    }

    pub(super) fn is_due(&self, now: Instant) -> bool {
        self.next_at.is_some_and(|next_at| now >= next_at)
    }

    pub(super) fn clear_schedule(&mut self) {
        self.next_at = None;
    }

    pub(super) fn take_due(&mut self, now: Instant) -> Option<RetryAttempt> {
        if !self.is_due(now) {
            return None;
        }
        self.next_at = None;
        self.current.clone()
    }

    pub(super) fn current_attempt(&self) -> Option<&RetryAttempt> {
        self.current.as_ref()
    }

    pub(super) fn next_deadline(&self) -> Option<Instant> {
        self.next_at
    }

    pub(super) fn finish_attempt(&mut self) {
        self.current = None;
        self.next_at = None;
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub(super) struct RecoveryEligibility {
    pub active_turn: bool,
    pub native_session_known: bool,
    pub cancelling: bool,
    pub awaiting_approval: bool,
    pub pending_host_tool: bool,
}

impl RecoveryEligibility {
    pub(super) fn allows_retry(self) -> bool {
        self.active_turn
            && self.native_session_known
            && !self.cancelling
            && !self.awaiting_approval
            && !self.pending_host_tool
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retries_use_exponential_delays_and_stop_after_five_attempts() {
        let start = Instant::now();
        let mut state = RetryState::new("turn-1");
        let expected = [1, 2, 4, 8, 16];

        for (index, seconds) in expected.into_iter().enumerate() {
            let attempt = state.schedule_next(start).expect("retry remains available");
            assert_eq!(attempt.number, index as u8 + 1);
            assert_eq!(attempt.delay, Duration::from_secs(seconds));
            assert_eq!(
                attempt.call_id,
                format!("connection-retry:turn-1:{}", index + 1)
            );
            assert!(!state.is_due(start + attempt.delay - Duration::from_millis(1)));
            assert!(state.is_due(start + attempt.delay));
        }

        assert_eq!(state.attempts, MAX_ATTEMPTS);
        assert!(state.schedule_next(start).is_none());
        assert!(!state.is_due(start + Duration::from_secs(60)));
    }

    #[test]
    fn clearing_schedule_keeps_attempt_count_but_disables_pending_retry() {
        let start = Instant::now();
        let mut state = RetryState::new("turn-2");
        state.schedule_next(start).expect("first attempt");
        state.clear_schedule();

        assert_eq!(state.attempts, 1);
        assert!(!state.is_due(start + Duration::from_secs(10)));
        assert_eq!(state.take_due(start + Duration::from_secs(10)), None);
    }

    #[test]
    fn new_turn_resets_attempt_count_and_deadline() {
        let start = Instant::now();
        let mut state = RetryState::new("turn-2");
        state.schedule_next(start).expect("first attempt");
        state.schedule_next(start).expect("second attempt");
        state = RetryState::new("turn-3");

        assert_eq!(state.attempts, 0);
        assert!(!state.is_due(start + Duration::from_secs(20)));
        assert!(state.current_attempt().is_none());
        let attempt = state
            .schedule_next(start)
            .expect("first attempt after reset");
        assert_eq!(attempt.delay, Duration::from_secs(1));
        assert_eq!(attempt.call_id, "connection-retry:turn-3:1");
    }

    #[test]
    fn recovery_requires_an_active_resumable_uncancelled_turn_without_pending_side_effects() {
        let resumable = RecoveryEligibility {
            active_turn: true,
            native_session_known: true,
            ..RecoveryEligibility::default()
        };
        assert!(resumable.allows_retry());
        assert!(
            !RecoveryEligibility {
                active_turn: false,
                ..resumable
            }
            .allows_retry()
        );
        assert!(
            !RecoveryEligibility {
                native_session_known: false,
                ..resumable
            }
            .allows_retry()
        );
        assert!(
            !RecoveryEligibility {
                cancelling: true,
                ..resumable
            }
            .allows_retry()
        );
        assert!(
            !RecoveryEligibility {
                awaiting_approval: true,
                ..resumable
            }
            .allows_retry()
        );
        assert!(
            !RecoveryEligibility {
                pending_host_tool: true,
                ..resumable
            }
            .allows_retry()
        );
    }

    #[test]
    fn resume_prompt_payload_matches_pending_dispatch_format() {
        let value: serde_json::Value =
            serde_json::from_str(&resume_prompt_payload()).expect("valid pending payload");

        assert_eq!(
            value["text"],
            "继续。请从中断处接着完成任务，检查已完成的操作，避免重复执行。"
        );
        assert!(value["attachments"].as_array().is_some_and(Vec::is_empty));
    }
}
