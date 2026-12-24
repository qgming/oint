use super::model::Agent;

fn is_mention_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.')
}

/// Parses `@mention` wake tokens and `fyi @mention` non-waking tokens from text.
pub fn extract_mentions(text: &str) -> (Vec<String>, Vec<String>) {
    let mut wake: Vec<String> = Vec::new();
    let mut fyi: Vec<String> = Vec::new();
    let bytes = text.as_bytes();
    let mut index = 0;

    while index < bytes.len() {
        if bytes[index] == b'@' {
            let preceded_by_ident = index > 0 && {
                let prev = text[..index].chars().next_back().unwrap_or(' ');
                prev.is_alphanumeric() || prev == '_'
            };
            if !preceded_by_ident {
                let start = index + 1;
                let mut end = start;
                while end < bytes.len() && is_mention_char(bytes[end] as char) {
                    end += 1;
                }
                let token = text[start..end].trim_end_matches('.');
                if !token.is_empty() {
                    let is_fyi = preceded_by_fyi(&text[..index]);
                    let target = if is_fyi { &mut fyi } else { &mut wake };
                    if !target
                        .iter()
                        .any(|existing| existing.eq_ignore_ascii_case(token))
                    {
                        target.push(token.to_owned());
                    }
                    index = end;
                    continue;
                }
            }
        }
        index += 1;
    }

    wake.retain(|token| {
        !fyi.iter()
            .any(|ignored| ignored.eq_ignore_ascii_case(token))
    });
    (wake, fyi)
}

/// Checks if the clause immediately before `@token` is an `fyi` chain such as
/// `fyi @alice`, `FYI: @alice, @bob`, or `(fyi @alice @bob)`.
fn preceded_by_fyi(prefix: &str) -> bool {
    let mut slice = prefix.trim_end();
    loop {
        if let Some(stripped) = slice.strip_suffix([',', ';', ':', '、']) {
            slice = stripped.trim_end();
            continue;
        }
        if let Some(at) = slice.rfind('@') {
            let tail = &slice[at + 1..];
            if !tail.is_empty() && tail.chars().all(is_mention_char) {
                let before_at = &slice[..at];
                let boundary = before_at
                    .chars()
                    .next_back()
                    .is_none_or(|ch| !ch.is_alphanumeric() && ch != '_');
                if boundary {
                    slice = before_at.trim_end();
                    continue;
                }
            }
        }
        break;
    }
    let slice = slice.trim_end_matches([':', '：', '-', '—', ' ']);
    if slice.len() < 3 {
        return false;
    }
    let tail_start = slice.len() - 3;
    if !slice.is_char_boundary(tail_start) {
        return false;
    }
    if !slice[tail_start..].eq_ignore_ascii_case("fyi") {
        return false;
    }
    slice[..tail_start]
        .chars()
        .next_back()
        .is_none_or(|ch| !ch.is_alphanumeric() && ch != '_')
}

/// Resolves wake targets, display names, and fyi tokens against a swarm root and its members.
pub fn resolve_mentions_for_agents(
    root: &str,
    agents: &[Agent],
    author: &str,
    text: &str,
    extra_mentions: &[String],
    extra_fyi: &[String],
) -> (Vec<String>, Vec<String>, Vec<String>) {
    let (mut wake_tokens, mut fyi_tokens) = extract_mentions(text);
    for token in extra_fyi {
        let clean = token.trim().trim_start_matches('@');
        if !clean.is_empty() && !fyi_tokens.iter().any(|x| x.eq_ignore_ascii_case(clean)) {
            fyi_tokens.push(clean.to_owned());
        }
    }
    for token in extra_mentions {
        let clean = token.trim().trim_start_matches('@');
        if !clean.is_empty()
            && !fyi_tokens.iter().any(|x| x.eq_ignore_ascii_case(clean))
            && !wake_tokens.iter().any(|x| x.eq_ignore_ascii_case(clean))
        {
            wake_tokens.push(clean.to_owned());
        }
    }
    wake_tokens.retain(|token| !fyi_tokens.iter().any(|x| x.eq_ignore_ascii_case(token)));

    let mut target_ids: Vec<String> = Vec::new();
    let mut display_names: Vec<String> = Vec::new();
    let mut push_target = |id: String| {
        if id != author && !target_ids.contains(&id) {
            target_ids.push(id);
        }
    };

    for token in wake_tokens {
        if token.eq_ignore_ascii_case("all") {
            let mut matched = false;
            for agent in agents {
                if agent.member && !agent.stopped && agent.id != author {
                    push_target(agent.id.clone());
                    matched = true;
                }
            }
            if author != root && author != "watchdog" {
                push_target(root.to_owned());
                matched = true;
            }
            if matched && !display_names.iter().any(|x| x.eq_ignore_ascii_case("all")) {
                display_names.push("all".into());
            }
            continue;
        }
        if token.eq_ignore_ascii_case("coordinator")
            || token.eq_ignore_ascii_case("lead")
            || token == root
        {
            if author != root {
                push_target(root.to_owned());
                if !display_names
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case("coordinator"))
                {
                    display_names.push("coordinator".into());
                }
            }
            continue;
        }
        if let Some(agent) = agents.iter().find(|agent| {
            agent.member
                && !agent.stopped
                && (agent.name.eq_ignore_ascii_case(&token) || agent.id == token)
        }) {
            push_target(agent.id.clone());
            if !display_names
                .iter()
                .any(|x| x.eq_ignore_ascii_case(&agent.name))
            {
                display_names.push(agent.name.clone());
            }
            continue;
        }
        let group_matches: Vec<&Agent> = agents
            .iter()
            .filter(|agent| {
                agent.member
                    && !agent.stopped
                    && !agent.group.is_empty()
                    && agent.group.eq_ignore_ascii_case(&token)
            })
            .collect();
        if !group_matches.is_empty() {
            for agent in group_matches {
                push_target(agent.id.clone());
            }
            if !display_names.iter().any(|x| x.eq_ignore_ascii_case(&token)) {
                display_names.push(token);
            }
        }
    }

    (target_ids, display_names, fyi_tokens)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_mentions_splits_wake_and_fyi_and_ignores_emails() {
        let (wake, fyi) = extract_mentions("Ping @reviewer and @backend (ignore foo@alice.com)");
        assert_eq!(wake, vec!["reviewer".to_string(), "backend".to_string()]);
        assert!(fyi.is_empty());

        let (wake2, fyi2) = extract_mentions("@all review this; fyi @Alice, @Bob");
        assert_eq!(wake2, vec!["all".to_string()]);
        assert_eq!(fyi2, vec!["Alice".to_string(), "Bob".to_string()]);
    }
}
