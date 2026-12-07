use std::io;
use std::path::{Path, PathBuf};

pub(super) fn private_file(path: &Path) -> io::Result<()> {
    let mut folder = std::fs::DirBuilder::new();
    folder.recursive(true);
    let mut file = std::fs::OpenOptions::new();
    file.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        folder.mode(0o700);
        file.mode(0o600);
    }
    if let Some(parent) = path.parent() {
        folder.create(parent)?;
    }
    file.open(path).map(drop)
}

fn beside(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

#[cfg(unix)]
fn folder_of(path: &Path) -> &Path {
    path.parent().filter(|parent| !parent.as_os_str().is_empty()).unwrap_or(Path::new("."))
}

#[derive(Debug)]
pub(super) struct NewDatabase {
    target: PathBuf,
    partial: PathBuf,
}

pub(super) enum Reservation {
    Reserved(NewDatabase),
    Taken(PathBuf),
}

impl NewDatabase {
    pub(super) fn reserve(target: &Path) -> io::Result<Reservation> {
        let partial = beside(target, ".partial");
        let occupied = [target.to_path_buf(), beside(target, "-wal"), beside(target, "-shm"), beside(target, "-journal"), partial.clone()].into_iter().find(|path| path.symlink_metadata().is_ok());
        if let Some(path) = occupied {
            return Ok(Reservation::Taken(path));
        }
        private_file(&partial)?;
        Ok(Reservation::Reserved(NewDatabase { target: target.to_path_buf(), partial }))
    }

    pub(super) fn path(&self) -> &Path {
        &self.partial
    }

    pub(super) fn publish(self) -> io::Result<()> {
        let linked = std::fs::File::open(&self.partial).and_then(|file| file.sync_all()).and_then(|()| std::fs::hard_link(&self.partial, &self.target));
        if let Err(error) = linked {
            self.discard();
            return Err(error);
        }
        std::fs::remove_file(&self.partial)?;
        #[cfg(unix)]
        std::fs::File::open(folder_of(&self.target))?.sync_all()?;
        Ok(())
    }

    pub(super) fn discard(self) {
        for path in [self.partial.clone(), beside(&self.partial, "-journal")] {
            if let Err(error) = std::fs::remove_file(&path)
                && error.kind() != io::ErrorKind::NotFound
            {
                tracing::error!(%error, path = %path.display(), "만들다 만 저장 파일을 지우지 못했다");
            }
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_bare_file_name_syncs_the_working_folder() {
        assert_eq!(folder_of(Path::new("api.db")), Path::new("."));
        assert_eq!(folder_of(Path::new("data/api.db")), Path::new("data"));
        assert_eq!(folder_of(Path::new("/srv/api.db")), Path::new("/srv"));
    }
}
