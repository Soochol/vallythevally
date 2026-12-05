use server::kiwoom::error::Category;
use server::kiwoom::rest::KiwoomError;

pub fn is_upstream_down(error: &KiwoomError) -> bool {
    error.failure().is_some_and(|failure| failure.category() == Category::UpstreamDown)
}
