//! Build replacements without blocking readers or allowing older builds to win.
use rhema_songmatch::lyrics::{LyricsConfig, LyricsIndex, SongLyrics};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

#[derive(Default)]
pub(super) struct LyricsCache {
    index: Mutex<Option<(String, Arc<LyricsIndex>)>>,
    rebuilding: Mutex<()>,
    dirty: AtomicBool,
}

impl LyricsCache {
    pub fn snapshot(&self) -> Option<Arc<LyricsIndex>> {
        self.index
            .lock()
            .ok()?
            .as_ref()
            .map(|(_, index)| Arc::clone(index))
    }
    pub fn invalidate(&self) -> Result<(), String> {
        let _building = self.rebuilding.lock().map_err(|e| e.to_string())?;
        self.dirty.store(true, Ordering::Relaxed);
        let previous = self.index.lock().map_err(|e| e.to_string())?.take();
        drop(previous);
        Ok(())
    }
    /// Call on a blocking worker. `load` takes a consistent database snapshot.
    pub fn refresh(
        &self,
        force: bool,
        load: impl FnOnce() -> Result<(String, Vec<SongLyrics>), String>,
    ) -> Result<usize, String> {
        let _building = self.rebuilding.lock().map_err(|e| e.to_string())?;
        if force {
            self.dirty.store(true, Ordering::Relaxed);
        }
        let (stamp, songs) = load()?;
        if !self.dirty.load(Ordering::Relaxed) {
            let slot = self.index.lock().map_err(|e| e.to_string())?;
            if let Some((built, current)) = slot.as_ref() {
                if *built == stamp {
                    return Ok(current.len());
                }
            }
        }
        let index = LyricsIndex::new(songs, LyricsConfig::default());
        let count = index.len();
        let mut slot = self.index.lock().map_err(|e| e.to_string())?;
        let previous = slot.replace((stamp, Arc::new(index)));
        self.dirty.store(false, Ordering::Relaxed);
        drop(slot);
        drop(previous);
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn index(id: &str) -> Vec<SongLyrics> {
        vec![SongLyrics {
            song_id: id.into(),
            title: id.into(),
            stanzas: vec![vec!["bright stars shining in the evening sky".into()]],
            preferred: true,
        }]
    }
    #[test]
    fn readers_keep_the_old_index_during_a_blocked_refresh_then_see_the_replacement() {
        let cache = Arc::new(LyricsCache::default());
        cache
            .refresh(true, || Ok(("a".into(), index("old"))))
            .unwrap();
        let original = cache.snapshot().unwrap();
        let (started_tx, started_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let worker = Arc::clone(&cache);
        let task = std::thread::spawn(move || {
            worker.refresh(true, || {
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(("b".into(), index("new")))
            })
        });
        started_rx.recv().unwrap();
        let (read_tx, read_rx) = std::sync::mpsc::channel();
        let reader = Arc::clone(&cache);
        let read = std::thread::spawn(move || read_tx.send(reader.snapshot()).unwrap());
        let during = read_rx.recv_timeout(std::time::Duration::from_secs(1));
        release_tx.send(()).unwrap();
        task.join().unwrap().unwrap();
        read.join().unwrap();
        assert!(Arc::ptr_eq(&original, &during.unwrap().unwrap()));
        assert_eq!(
            original
                .search("bright stars shining in the evening sky")
                .matches[0]
                .song_id,
            "old"
        );
        assert_eq!(
            cache
                .snapshot()
                .unwrap()
                .search("bright stars shining in the evening sky")
                .matches[0]
                .song_id,
            "new"
        );
    }
    #[test]
    fn overlapping_refreshes_publish_in_snapshot_order() {
        let cache = Arc::new(LyricsCache::default());
        let (started_tx, started_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let first = Arc::clone(&cache);
        let a = std::thread::spawn(move || {
            first.refresh(true, || {
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(("a".into(), index("first")))
            })
        });
        started_rx.recv().unwrap();
        let next = Arc::clone(&cache);
        let b =
            std::thread::spawn(move || next.refresh(true, || Ok(("b".into(), index("latest")))));
        release_tx.send(()).unwrap();
        a.join().unwrap().unwrap();
        b.join().unwrap().unwrap();
        assert_eq!(
            cache
                .snapshot()
                .unwrap()
                .search("bright stars shining in the evening sky")
                .matches[0]
                .song_id,
            "latest"
        );
    }
    #[test]
    fn failed_rebuild_keeps_the_working_index() {
        let cache = LyricsCache::default();
        cache
            .refresh(true, || Ok(("a".into(), index("old"))))
            .unwrap();
        let original = cache.snapshot().unwrap();
        assert!(cache
            .refresh(true, || Err("database unavailable".into()))
            .is_err());
        assert!(Arc::ptr_eq(&original, &cache.snapshot().unwrap()));
        cache
            .refresh(false, || Ok(("a".into(), index("new"))))
            .unwrap();
        assert_eq!(
            cache
                .snapshot()
                .unwrap()
                .search("bright stars shining in the evening sky")
                .matches[0]
                .song_id,
            "new"
        );
    }
}
