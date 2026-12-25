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

pub(crate) fn particle<'p>(word: &str, after_batchim: &'p str, after_vowel: &'p str) -> &'p str {
    if final_sound(word) == FinalSound::Vowel { after_vowel } else { after_batchim }
}

pub(crate) fn toward(word: &str) -> &'static str {
    if final_sound(word) == FinalSound::Batchim { "으로" } else { "로" }
}
