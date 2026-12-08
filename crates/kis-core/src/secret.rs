use std::fmt;

#[derive(Clone, PartialEq, Eq)]
pub struct Secret<T>(T);

impl<T> Secret<T> {
    pub fn new(v: T) -> Self {
        Secret(v)
    }

    pub fn expose(&self) -> &T {
        &self.0
    }
}

impl<T> fmt::Debug for Secret<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[가림]")
    }
}

impl<T> fmt::Display for Secret<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[가림]")
    }
}

pub type AccountNumber = Secret<String>;
pub type SecretString = Secret<String>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_debug_and_display_never_print_the_value() {
        let secret = Secret::new("FAKE-KIS-SECRET-9999".to_owned());
        assert_eq!(format!("{secret:?}"), "[가림]");
        assert_eq!(format!("{secret}"), "[가림]");
        assert!(!format!("{secret:?} {secret}").contains("FAKE-KIS-SECRET"));
    }
}
