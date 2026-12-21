use domain::TimeOfDay;

use super::stream::RealFrame;
use super::wire::{clock_of, float, signed_whole};

pub const NIGHT_FUTURES_TR_ID: &str = "H0MFCNT0";

const NIGHT_FUTURES_FIELDS_PER_RECORD: usize = 49;
const MINIMUM_SINGLE_RECORD_FIELDS: usize = 6;
const FIELD_CONTRACT_CODE: usize = 0;
const FIELD_BSOP_HOUR: usize = 1;
const FIELD_PRDY_VRSS: usize = 2;
const FIELD_PRDY_VRSS_SIGN: usize = 3;
const FIELD_PRICE: usize = 5;
const FIELD_ACML_VOL: usize = 10;
const FIELD_OPEN_INTEREST: usize = 18;

#[derive(Debug, Clone, PartialEq)]
pub struct NightFuturesTick {
    pub contract_code: String,
    pub trade_time: TimeOfDay,
    pub price: f64,
    pub base_price: f64,
    pub open_interest: Option<i64>,
    pub volume: Option<i64>,
}

pub fn parse_night_futures_ticks(frame: &RealFrame) -> Vec<NightFuturesTick> {
    if frame.tr_id != NIGHT_FUTURES_TR_ID || frame.count == 0 {
        return Vec::new();
    }
    if frame.count == 1 {
        return parse_record(&frame.fields).into_iter().collect();
    }
    frame
        .fields
        .chunks_exact(NIGHT_FUTURES_FIELDS_PER_RECORD)
        .take(frame.count as usize)
        .filter_map(parse_record)
        .collect()
}

fn parse_record(fields: &[String]) -> Option<NightFuturesTick> {
    if fields.len() < MINIMUM_SINGLE_RECORD_FIELDS {
        return None;
    }
    let contract_code = fields[FIELD_CONTRACT_CODE].trim();
    if contract_code.is_empty() {
        return None;
    }
    let trade_time = clock_of(&fields[FIELD_BSOP_HOUR])?;
    let raw_change = float(&fields[FIELD_PRDY_VRSS])?;
    let signed_change = match fields[FIELD_PRDY_VRSS_SIGN].trim() {
        "1" | "2" => raw_change.abs(),
        "3" => 0.0,
        "4" | "5" => -raw_change.abs(),
        _ => raw_change,
    };
    let price = float(&fields[FIELD_PRICE]).filter(|&v| v > 0.0)?;
    let base_price = ((price - signed_change) * 100.0).round() / 100.0;
    if !base_price.is_finite() || base_price <= 0.0 {
        return None;
    }
    let volume = fields.get(FIELD_ACML_VOL).and_then(|value| signed_whole(value));
    let open_interest = fields.get(FIELD_OPEN_INTEREST).and_then(|value| signed_whole(value));
    Some(NightFuturesTick {
        contract_code: contract_code.to_owned(),
        trade_time,
        price,
        base_price,
        open_interest,
        volume,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record_fields(code: &str, hour: &str, vrss: &str, sign: &str, price: &str, volume: &str, open_interest: &str) -> Vec<String> {
        let mut fields = vec![String::new(); NIGHT_FUTURES_FIELDS_PER_RECORD];
        fields[FIELD_CONTRACT_CODE] = code.to_owned();
        fields[FIELD_BSOP_HOUR] = hour.to_owned();
        fields[FIELD_PRDY_VRSS] = vrss.to_owned();
        fields[FIELD_PRDY_VRSS_SIGN] = sign.to_owned();
        fields[FIELD_PRICE] = price.to_owned();
        fields[FIELD_ACML_VOL] = volume.to_owned();
        fields[FIELD_OPEN_INTEREST] = open_interest.to_owned();
        fields
    }

    fn frame(tr_id: &str, count: u32, fields: Vec<String>) -> RealFrame {
        RealFrame { tr_id: tr_id.to_owned(), count, fields }
    }

    #[test]
    fn parses_single_up_down_and_flat_ticks_with_signed_or_unsigned_change() {
        let up = frame(NIGHT_FUTURES_TR_ID, 1, record_fields("A01612", "180512", "1.20", "2", "564.00", "4520", "312450"));
        assert_eq!(
            parse_night_futures_ticks(&up),
            vec![NightFuturesTick {
                contract_code: "A01612".to_owned(),
                trade_time: TimeOfDay::hms(18, 5, 12).unwrap(),
                price: 564.0,
                base_price: 562.8,
                open_interest: Some(312_450),
                volume: Some(4_520),
            }]
        );

        let down_unsigned = frame(NIGHT_FUTURES_TR_ID, 1, record_fields("A01612", "235959", "1.35", "5", "561.45", "", ""));
        assert_eq!(
            parse_night_futures_ticks(&down_unsigned),
            vec![NightFuturesTick {
                contract_code: "A01612".to_owned(),
                trade_time: TimeOfDay::hms(23, 59, 59).unwrap(),
                price: 561.45,
                base_price: 562.8,
                open_interest: None,
                volume: None,
            }]
        );

        let down_signed = frame(NIGHT_FUTURES_TR_ID, 1, record_fields("A01612", "001500", "-1.35", "4", "561.45", "5100", "311900"));
        assert_eq!(parse_night_futures_ticks(&down_signed)[0].base_price, 562.8);

        let flat = frame(NIGHT_FUTURES_TR_ID, 1, record_fields("A01612", "055959", "0.00", "3", "562.80", "9000", "310000"));
        assert_eq!(parse_night_futures_ticks(&flat)[0].base_price, 562.8);

        let short_single = frame(
            NIGHT_FUTURES_TR_ID,
            1,
            vec!["A01612".into(), "180001".into(), "0.50".into(), "2".into(), "0.09".into(), "563.30".into()],
        );
        assert_eq!(
            parse_night_futures_ticks(&short_single),
            vec![NightFuturesTick {
                contract_code: "A01612".to_owned(),
                trade_time: TimeOfDay::hms(18, 0, 1).unwrap(),
                price: 563.3,
                base_price: 562.8,
                open_interest: None,
                volume: None,
            }]
        );
    }

    #[test]
    fn parses_batched_two_record_frame_and_derives_settlement_base_price() {
        let mut fields = record_fields("A01612", "180100", "1.20", "2", "564.00", "1200", "312000");
        fields.extend(record_fields("A01612", "180200", "-0.80", "5", "562.00", "1450", "312100"));
        assert_eq!(fields.len(), NIGHT_FUTURES_FIELDS_PER_RECORD * 2);

        let ticks = parse_night_futures_ticks(&frame(NIGHT_FUTURES_TR_ID, 2, fields));
        assert_eq!(ticks.len(), 2);
        assert_eq!(ticks[0].price, 564.0);
        assert_eq!(ticks[0].base_price, 562.8);
        assert_eq!(ticks[0].volume, Some(1_200));
        assert_eq!(ticks[0].open_interest, Some(312_000));
        assert_eq!(ticks[1].price, 562.0);
        assert_eq!(ticks[1].base_price, 562.8);
        assert_eq!(ticks[1].volume, Some(1_450));
        assert_eq!(ticks[1].open_interest, Some(312_100));

        let daytime_close = 563.10;
        assert!((ticks[0].base_price - daytime_close).abs() > 0.25);
    }

    #[test]
    fn ignores_wrong_tr_id_zero_count_and_malformed_or_non_positive_records() {
        assert!(parse_night_futures_ticks(&frame("H0STCNT0", 1, record_fields("A01612", "180100", "1.00", "2", "564.00", "10", "20"))).is_empty());
        assert!(parse_night_futures_ticks(&frame(NIGHT_FUTURES_TR_ID, 0, record_fields("A01612", "180100", "1.00", "2", "564.00", "10", "20"))).is_empty());
        assert!(parse_night_futures_ticks(&frame(NIGHT_FUTURES_TR_ID, 1, vec!["A01612".into(); 5])).is_empty());
        assert!(parse_night_futures_ticks(&frame(NIGHT_FUTURES_TR_ID, 1, record_fields("", "180100", "1.00", "2", "564.00", "10", "20"))).is_empty());
        assert!(parse_night_futures_ticks(&frame(NIGHT_FUTURES_TR_ID, 1, record_fields("A01612", "250000", "1.00", "2", "564.00", "10", "20"))).is_empty());
        assert!(parse_night_futures_ticks(&frame(NIGHT_FUTURES_TR_ID, 1, record_fields("A01612", "180100", "abc", "2", "564.00", "10", "20"))).is_empty());
        assert!(parse_night_futures_ticks(&frame(NIGHT_FUTURES_TR_ID, 1, record_fields("A01612", "180100", "1.00", "2", "0.00", "10", "20"))).is_empty());
        assert!(parse_night_futures_ticks(&frame(NIGHT_FUTURES_TR_ID, 1, record_fields("A01612", "180100", "600.00", "2", "564.00", "10", "20"))).is_empty());
    }
}
