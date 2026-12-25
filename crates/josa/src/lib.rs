#[derive(Clone, Copy, PartialEq, Eq)]
enum FinalSound {
    Vowel,
    Rieul,
    Batchim,
}

fn final_sound(word: &str) -> FinalSound {
    const RIEUL: u32 = 8;
    let lower = word.to_ascii_lowercase();
    match lower.chars().last() {
        Some('1' | '7' | '8' | 'l') => FinalSound::Rieul,
        Some('0' | '3' | '6' | 'm' | 'n') => FinalSound::Batchim,
        Some(syllable @ '가'..='힣') => match (syllable as u32 - '가' as u32) % 28 {
            0 => FinalSound::Vowel,
            RIEUL => FinalSound::Rieul,
            _ => FinalSound::Batchim,
        },
        Some('e') if lower.ends_with("le") => FinalSound::Rieul,
        Some('e') if lower.ends_with("me") || lower.ends_with("ne") => FinalSound::Batchim,
        Some('g') if lower.ends_with("ng") => FinalSound::Batchim,
        _ => FinalSound::Vowel,
    }
}

pub fn particle<'p>(word: &str, after_batchim: &'p str, after_vowel: &'p str) -> &'p str {
    if final_sound(word) == FinalSound::Vowel { after_vowel } else { after_batchim }
}

pub fn toward(word: &str) -> &'static str {
    if final_sound(word) == FinalSound::Batchim { "으로" } else { "로" }
}

#[cfg(test)]
mod tests {
    use super::{particle, toward};

    fn object(word: &str) -> String {
        format!("{word}{}", particle(word, "을", "를"))
    }

    #[test]
    fn particle_follows_the_final_sound() {
        assert_eq!(["거래대금 상위", "프로그램 매매", "특징 종목", "지표 본문"].map(object), ["거래대금 상위를", "프로그램 매매를", "특징 종목을", "지표 본문을"]);
        assert_eq!(["005930", "2026-01-05", "2026-01-06", "0.5", "7"].map(object), ["005930을", "2026-01-05를", "2026-01-06을", "0.5를", "7을"]);
        assert_eq!(["from", "to", "symbol", "period", "KOSPI"].map(object), ["from을", "to를", "symbol을", "period를", "KOSPI를"]);
    }

    #[test]
    fn toward_drops_the_vowel_after_rieul() {
        assert_eq!(["분봉", "일", "코드 1", "코드 3", "main", "rest-2"].map(toward), ["으로", "로", "로", "으로", "으로", "로"]);
    }
}
