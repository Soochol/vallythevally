use std::path::Path;

use server::symbol_logos::LOGO_FOLDER;

use crate::market;
use crate::scene::Launch;
use crate::table::Read;

pub const LOGOS: usize = 400;
const SHARED_DIR: &str = "shared";
const ROUTE: &str = "/api/symbol-logos";

pub fn build(dir: &Path) {
    let files = dir.join(SHARED_DIR).join(LOGO_FOLDER).join("files");
    std::fs::create_dir_all(&files).unwrap();
    let svg = format!("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><path d=\"{}\"/></svg>", "M8 8h48v48H8z".repeat(100));
    for code in market::codes().into_iter().take(LOGOS) {
        std::fs::write(files.join(format!("{code}.svg")), &svg).unwrap();
    }
}

pub fn arm(seed: &Path, read: &Read, launch: &mut Launch) {
    if read.route == ROUTE {
        launch.overrides.push(("VALLY_SHARED_DATA_DIR", seed.join(SHARED_DIR).into_os_string()));
    }
}
