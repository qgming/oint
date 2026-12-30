use std::time::{Duration, Instant};

pub(in crate::runtime) const MAX_ATTEMPTS: u8 = 5;

const INITIAL_DELAY: Duration = Duration::from_secs(1);

pub(in crate::runtime) fn is_retryable_failure(detail: &str) -> bool {
    let text = detail.to_ascii_lowercase();
    if is_permanent_failure(detail) {
        return false;
    }
    let statuses: Vec<_> = text
        .split(|character: char| !character.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .collect();
    statuses.iter().any(|status| {
        matches!(
            *status,
            "408" | "425" | "429" | "500" | "502" | "503" | "504"
        )
    }) || [
        "timeout",
        "timed out",
        "rate limit",
        "rate_limit",
        "too many requests",
        "overloaded",
        "overload",
        "temporarily unavailable",
        "temporary failure",
        "service unavailable",
        "bad gateway",
        "gateway timeout",
        "internal server error",
        "network error",
        "network failure",
        "network connection",
        "connection reset",
        "connection closed",
        "connection aborted",
        "connection refused",
        "disconnected",
        "socket hang up",
        "fetch failed",
        "econnreset",
        "econnrefused",
        "etimedout",
        "stream disconnected",
        "stream interrupted",
        "stream closed",
        "max_output_tokens",
        "超时",
        "网络中断",
        "网络错误",
        "连接中断",
        "连接关闭",
        "连接重置",
        "服务过载",
        "服务暂时不可用",
        "请求过多",
        "限流",
    ]
    .iter()
    .any(|needle| text.contains(needle))
}

pub(in crate::runtime) fn is_permanent_failure(detail: &str) -> bool {
    let text = detail.to_ascii_lowercase();
    if text.starts_with("自动恢复失败")
        || text.starts_with("保存自动重试状态失败")
        || text.contains("进程回收失败")
    {
        return true;
    }
    // An explicit denial always wins over an incidental timeout or status code
    // in the same message. Unknown failures are left for the user to inspect.
    if [
        "cancelled",
        "canceled",
        "user abort",
        "permission",
        "denied",
        "unauthorized",
        "forbidden",
        "authentication",
        "authenticate",
        "login",
        "log in",
        "sign in",
        "api key",
        "api_key",
        "invalid key",
        "insufficient",
        "quota exceeded",
        "insufficient_quota",
        "billing",
        "credit",
        "balance",
        "payment",
        "invalid parameter",
        "invalid argument",
        "invalid request",
        "bad request",
        "unsupported",
        "not supported",
        "取消",
        "拒绝",
        "权限",
        "登录",
        "认证",
        "密钥",
        "余额",
        "配额",
        "额度",
        "参数无效",
        "无效参数",
        "不支持",
        "未声明会话恢复能力",
    ]
    .iter()
    .any(|needle| text.contains(needle))
    {
        return true;
    }
    let statuses: Vec<_> = text
        .split(|character: char| !character.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .collect();
    statuses.iter().any(|status| {
        matches!(
            *status,
            "400" | "401" | "402" | "403" | "404" | "405" | "422"
        )
    })
}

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
    fn retries_only_transient_failures_and_permanent_errors_take_priority() {
        for detail in [
            "HTTP 429: Too many requests",
            "HTTP status 503",
            "network error: ECONNRESET",
            "request timed out",
            "stream disconnected before completion",
            "服务暂时不可用，请稍后重试",
            "Incomplete response returned, reason: max_output_tokens",
        ] {
            assert!(is_retryable_failure(detail), "should retry: {detail}");
        }
        for detail in [
            "HTTP 401: request timed out",
            "403 Forbidden",
            "authentication required",
            "429 insufficient_quota",
            "rate limit: billing balance exhausted",
            "permission gate timed out",
            "用户取消",
            "需要登录，请先在终端登录后重试",
            "invalid argument: timeout",
            "CLI 未声明会话恢复能力，请新建会话。",
            "Malformed protocol event",
            "model returned an unknown error",
            "自动恢复失败，已尝试 5 次。HTTP 503",
        ] {
            assert!(!is_retryable_failure(detail), "must not retry: {detail}");
        }
        assert!(!is_permanent_failure(""));
        assert!(!is_permanent_failure("process crashed unexpectedly"));
        assert!(is_permanent_failure("403 permission denied after timeout"));
    }

    #[test]
    fn finishing_an_attempt_does_not_restore_the_turn_retry_budget() {
        let mut state = RetryState::new("bounded-turn");
        for expected in 1..=MAX_ATTEMPTS {
            assert_eq!(
                state.schedule_next(Instant::now()).unwrap().number,
                expected
            );
            state.finish_attempt();
        }
        assert!(state.schedule_next(Instant::now()).is_none());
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
