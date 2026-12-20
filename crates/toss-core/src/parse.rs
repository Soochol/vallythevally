use domain::{KstDate, KstTime, TimeOfDay};

const KST_OFFSET_SECS: i64 = 9 * 3_600;

fn split_decimal(text: &str) -> Option<(bool, &str, &str)> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (negative, rest) = match trimmed.as_bytes()[0] {
        b'-' => (true, &trimmed[1..]),
        b'+' => (false, &trimmed[1..]),
        _ => (false, trimmed),
    };
    let (whole, frac) = match rest.split_once('.') {
        Some((whole, frac)) => {
            if frac.is_empty() || !frac.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (whole, frac)
        }
        None => (rest, ""),
    };
    if whole.is_empty() || !whole.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((negative, whole, frac))
}

pub fn parse_decimal_i64(text: &str) -> Option<i64> {
    let (negative, whole, _) = split_decimal(text)?;
    let magnitude = whole.parse::<u64>().ok()?;
    if negative {
        if magnitude == 0 {
            Some(0)
        } else if magnitude == (i64::MAX as u64) + 1 {
            Some(i64::MIN)
        } else {
            i64::try_from(magnitude).ok().and_then(i64::checked_neg)
        }
    } else {
        i64::try_from(magnitude).ok()
    }
}

pub fn parse_decimal_u64(text: &str) -> Option<u64> {
    let (negative, whole, _) = split_decimal(text)?;
    if negative {
        return None;
    }
    whole.parse::<u64>().ok()
}

pub fn parse_decimal_u32(text: &str) -> Option<u32> {
    u32::try_from(parse_decimal_u64(text)?).ok()
}

pub fn parse_ratio_percent_centi(text: &str) -> Option<i32> {
    let (negative, whole, frac) = split_decimal(text)?;
    let whole_num = whole.parse::<i64>().ok()?;
    let bytes = frac.as_bytes();
    let mut frac_4 = 0i64;
    for index in 0..4 {
        let digit = bytes.get(index).map_or(0, |b| i64::from(b - b'0'));
        frac_4 = frac_4 * 10 + digit;
    }
    let round = i64::from(bytes.get(4).is_some_and(|&b| b >= b'5'));
    let magnitude = whole_num.checked_mul(10_000)?.checked_add(frac_4)?.checked_add(round)?;
    let signed = if negative { magnitude.checked_neg()? } else { magnitude };
    i32::try_from(signed).ok()
}

fn parse_two_digits(text: &str) -> Option<u8> {
    if text.len() != 2 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

fn parse_tz_offset_secs(text: &str) -> Option<(&str, i64)> {
    if let Some(prefix) = text.strip_suffix('Z').or_else(|| text.strip_suffix('z')) {
        return Some((prefix, 0));
    }
    let sign_pos = text.rfind(['+', '-'])?;
    let sign = if text.as_bytes()[sign_pos] == b'+' { 1i64 } else { -1i64 };
    let tz = &text[sign_pos + 1..];
    let (hour_str, min_str) = match tz.split_once(':') {
        Some((h, m)) => (h, m),
        None if tz.len() == 4 => (&tz[..2], &tz[2..]),
        None => return None,
    };
    let hours = i64::from(parse_two_digits(hour_str)?);
    let minutes = i64::from(parse_two_digits(min_str)?);
    if hours > 23 || minutes > 59 {
        return None;
    }
    Some((&text[..sign_pos], sign * (hours * 3_600 + minutes * 60)))
}

pub fn parse_iso8601_ms(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    let (date_part, rest) = trimmed.split_once('T').or_else(|| trimmed.split_once('t'))?;
    let mut date_parts = date_part.split('-');
    let year_str = date_parts.next()?;
    let month_str = date_parts.next()?;
    let day_str = date_parts.next()?;
    if date_parts.next().is_some() || year_str.len() != 4 || !year_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let date = KstDate::new(year_str.parse().ok()?, parse_two_digits(month_str)?, parse_two_digits(day_str)?)?;
    let (time_part, tz_offset_secs) = parse_tz_offset_secs(rest)?;
    let (hms_part, millis) = match time_part.split_once('.') {
        Some((hms, frac)) => {
            if frac.is_empty() || !frac.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let bytes = frac.as_bytes();
            let mut ms = 0i64;
            for index in 0..3 {
                let digit = bytes.get(index).map_or(0, |b| i64::from(b - b'0'));
                ms = ms * 10 + digit;
            }
            (hms, ms)
        }
        None => (time_part, 0),
    };
    let mut hms = hms_part.split(':');
    let hour = parse_two_digits(hms.next()?)?;
    let minute = parse_two_digits(hms.next()?)?;
    let second = parse_two_digits(hms.next()?)?;
    if hms.next().is_some() {
        return None;
    }
    let tod = TimeOfDay::hms(u32::from(hour), u32::from(minute), u32::from(second))?;
    let kst_unix = KstTime::from_kst_civil(date, tod).unix();
    let utc_unix = kst_unix.checked_add(KST_OFFSET_SECS)?.checked_sub(tz_offset_secs)?;
    utc_unix.checked_mul(1_000)?.checked_add(millis)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decimal_parsers_handle_integers_fractions_signs_and_reject_garbage() {
        assert_eq!(parse_decimal_i64("72000"), Some(72_000));
        assert_eq!(parse_decimal_i64("72000.00"), Some(72_000));
        assert_eq!(parse_decimal_i64("-150000.50"), Some(-150_000));
        assert_eq!(parse_decimal_i64("-0"), Some(0));
        assert_eq!(parse_decimal_u64("5000000"), Some(5_000_000));
        assert_eq!(parse_decimal_u64("-1"), None);
        assert_eq!(parse_decimal_u32("70000"), Some(70_000));
        for bad in ["", " ", "abc", "12.", ".5", "12.3.4", "12a"] {
            assert_eq!(parse_decimal_i64(bad), None, "{bad}");
            assert_eq!(parse_decimal_u64(bad), None, "{bad}");
        }
    }

    #[test]
    fn ratio_parser_converts_fractional_ratios_to_centi_percent() {
        assert_eq!(parse_ratio_percent_centi("0.1516"), Some(1_516));
        assert_eq!(parse_ratio_percent_centi("-0.025"), Some(-250));
        assert_eq!(parse_ratio_percent_centi("0.15166"), Some(1_517));
        assert_eq!(parse_ratio_percent_centi("1"), Some(10_000));
        assert_eq!(parse_ratio_percent_centi("0"), Some(0));
        assert_eq!(parse_ratio_percent_centi("bad"), None);
    }

    #[test]
    fn iso8601_parser_matches_kst_and_utc_timestamps_and_milliseconds() {
        let expected_secs = KstTime::from_kst_civil(KstDate::new(2026, 3, 25).unwrap(), TimeOfDay::hms(9, 30, 42).unwrap()).unix();
        assert_eq!(parse_iso8601_ms("2026-03-25T09:30:42.123+09:00"), Some(expected_secs * 1_000 + 123));
        assert_eq!(parse_iso8601_ms("2026-03-25T09:30:42+09:00"), Some(expected_secs * 1_000));
        assert_eq!(parse_iso8601_ms("2026-03-25T00:30:42.5Z"), Some(expected_secs * 1_000 + 500));
        assert_eq!(parse_iso8601_ms("2026-03-25T09:30:42.123456+0900"), Some(expected_secs * 1_000 + 123));
        for bad in ["", "2026-03-25", "2026-03-25 09:30:42+09:00", "2026-13-25T09:30:42+09:00", "2026-03-25T09:30:42", "2026-03-25T25:00:00+09:00"] {
            assert_eq!(parse_iso8601_ms(bad), None, "{bad}");
        }
    }
}
