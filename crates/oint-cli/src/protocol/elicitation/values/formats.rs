fn digits(text: &str, length: usize, limit: usize) -> Option<usize> {
    if text.len() != length || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse::<usize>().ok().filter(|number| *number <= limit)
}

fn date(value: &str) -> Option<()> {
    let mut parts = value.split('-');
    let year = digits(parts.next()?, 4, 9999)?;
    let month = digits(parts.next()?, 2, 12)?;
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let last = [
        0,
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ][month];
    let day = digits(parts.next()?, 2, last)?;
    (day > 0 && parts.next().is_none()).then_some(())
}

fn time(value: &str) -> Option<()> {
    let clock = if let Some(clock) = value.strip_suffix(['Z', 'z']) {
        clock
    } else {
        let (clock, offset) = value.split_once(['+', '-'])?;
        let (hours, minutes) = offset.split_once(':')?;
        digits(hours, 2, 23)?;
        digits(minutes, 2, 59)?;
        clock
    };
    let mut parts = clock.split(':');
    digits(parts.next()?, 2, 23)?;
    digits(parts.next()?, 2, 59)?;
    let seconds = parts.next()?;
    let seconds = match seconds.split_once('.') {
        Some((whole, fraction))
            if !fraction.is_empty() && fraction.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            whole
        }
        Some(_) => return None,
        None => seconds,
    };
    digits(seconds, 2, 60)?;
    parts.next().is_none().then_some(())
}

pub(super) fn valid(format: &str, value: &str) -> bool {
    match format {
        "email" => {
            !value.chars().any(char::is_whitespace)
                && value.split_once('@').is_some_and(|(local, host)| {
                    !local.is_empty() && !host.is_empty() && !host.contains('@')
                })
        }
        "uri" => {
            !value
                .chars()
                .any(|character| character <= ' ' || character == '\u{7f}')
                && url::Url::parse(value).is_ok()
        }
        "date" => date(value).is_some(),
        "date-time" => value
            .split_once(['T', 't'])
            .is_some_and(|(day, clock)| date(day).is_some() && time(clock).is_some()),
        _ => false,
    }
}
