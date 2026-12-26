use crate::db::BibleDb;
use crate::error::BibleError;
use crate::models::{Book, QuotationVerse, SearchVerse, Translation, Verse, VerseLocation};

impl BibleDb {
    /// Look up a verse by its database primary key (verses.id).
    ///
    /// # Panics
    ///
    /// Panics if the internal mutex is poisoned (i.e., a thread panicked
    /// while holding the database lock). This applies to all `BibleDb` methods.
    pub fn get_verse_by_id(&self, id: i64) -> Result<Option<Verse>, BibleError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, translation_id, book_number, book_name, book_abbreviation, chapter, verse, text \
             FROM verses WHERE id = ?1",
        )?;
        let mut rows = stmt.query_map(rusqlite::params![id], |row: &rusqlite::Row| {
            Ok(Verse {
                passage: None,
                id: row.get(0)?,
                translation_id: row.get(1)?,
                book_number: row.get(2)?,
                book_name: row.get(3)?,
                book_abbreviation: row.get(4)?,
                chapter: row.get(5)?,
                verse: row.get(6)?,
                text: row.get(7)?,
            })
        })?;
        match rows.next() {
            Some(row) => Ok(Some(row?)),
            None => Ok(None),
        }
    }

    pub fn get_verse(
        &self,
        translation_id: i64,
        book_number: i32,
        chapter: i32,
        verse: i32,
    ) -> Result<Option<Verse>, BibleError> {
        if let Some(local) = self.local(translation_id) {
            return Ok(local.resolve(book_number, chapter, verse));
        }
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, translation_id, book_number, book_name, book_abbreviation, chapter, verse, text \
             FROM verses \
             WHERE translation_id = ?1 AND book_number = ?2 AND chapter = ?3 AND verse = ?4",
        )?;
        let mut rows = stmt.query_map(
            rusqlite::params![translation_id, book_number, chapter, verse],
            |row: &rusqlite::Row| {
                Ok(Verse {
                    passage: None,
                    id: row.get(0)?,
                    translation_id: row.get(1)?,
                    book_number: row.get(2)?,
                    book_name: row.get(3)?,
                    book_abbreviation: row.get(4)?,
                    chapter: row.get(5)?,
                    verse: row.get(6)?,
                    text: row.get(7)?,
                })
            },
        )?;
        match rows.next() {
            Some(row) => Ok(Some(row?)),
            None => Ok(None),
        }
    }

    pub fn get_chapter(
        &self,
        translation_id: i64,
        book_number: i32,
        chapter: i32,
    ) -> Result<Vec<Verse>, BibleError> {
        if let Some(local) = self.local(translation_id) {
            return Ok(local.chapters.get(&(book_number, chapter)).cloned().unwrap_or_default());
        }
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, translation_id, book_number, book_name, book_abbreviation, chapter, verse, text \
             FROM verses \
             WHERE translation_id = ?1 AND book_number = ?2 AND chapter = ?3 \
             ORDER BY verse",
        )?;
        let rows = stmt.query_map(
            rusqlite::params![translation_id, book_number, chapter],
            |row: &rusqlite::Row| {
                Ok(Verse {
                    passage: None,
                    id: row.get(0)?,
                    translation_id: row.get(1)?,
                    book_number: row.get(2)?,
                    book_name: row.get(3)?,
                    book_abbreviation: row.get(4)?,
                    chapter: row.get(5)?,
                    verse: row.get(6)?,
                    text: row.get(7)?,
                })
            },
        )?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn get_verse_range(
        &self,
        translation_id: i64,
        book_number: i32,
        chapter: i32,
        verse_start: i32,
        verse_end: i32,
    ) -> Result<Vec<Verse>, BibleError> {
        if let Some(local) = self.local(translation_id) {
            return Ok(local.range(book_number, chapter, verse_start, verse_end));
        }
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, translation_id, book_number, book_name, book_abbreviation, chapter, verse, text \
             FROM verses \
             WHERE translation_id = ?1 AND book_number = ?2 AND chapter = ?3 \
               AND verse >= ?4 AND verse <= ?5 \
             ORDER BY verse",
        )?;
        let rows = stmt.query_map(
            rusqlite::params![translation_id, book_number, chapter, verse_start, verse_end],
            |row: &rusqlite::Row| {
                Ok(Verse {
                    passage: None,
                    id: row.get(0)?,
                    translation_id: row.get(1)?,
                    book_number: row.get(2)?,
                    book_name: row.get(3)?,
                    book_abbreviation: row.get(4)?,
                    chapter: row.get(5)?,
                    verse: row.get(6)?,
                    text: row.get(7)?,
                })
            },
        )?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Load all verses for quotation matching index.
    /// Filters to a specific language if provided.
    pub fn load_all_verses_for_quotation(
        &self,
        language: Option<&str>,
    ) -> Result<Vec<QuotationVerse>, BibleError> {
        let conn = self.conn.lock().unwrap();

        let mapper = |row: &rusqlite::Row| {
            Ok(QuotationVerse {
                id: row.get(0)?,
                book_number: row.get(1)?,
                book_name: row.get(2)?,
                chapter: row.get(3)?,
                verse: row.get(4)?,
                text: row.get(5)?,
            })
        };

        if let Some(lang) = language {
            let mut stmt = conn.prepare(
                "SELECT v.id, v.book_number, v.book_name, v.chapter, v.verse, v.text \
                 FROM verses v \
                 JOIN translations t ON v.translation_id = t.id \
                 WHERE t.language = ?1"
            )?;
            let rows = stmt.query_map([lang], mapper)?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        } else {
            let mut stmt = conn.prepare(
                "SELECT id, book_number, book_name, chapter, verse, text FROM verses"
            )?;
            let rows = stmt.query_map([], mapper)?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        }
    }

    /// Load only numeric verse coordinates for translations in the given language.
    ///
    /// # Panics
    ///
    /// Panics if the database lock is poisoned, like the other lookup methods.
    pub fn load_verse_locations(&self, language: &str) -> Result<Vec<VerseLocation>, BibleError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT v.id, v.book_number, v.chapter, v.verse \
             FROM verses v \
             JOIN translations t ON v.translation_id = t.id \
             WHERE t.language = ?1",
        )?;
        let rows = stmt.query_map([language], |row| {
            Ok(VerseLocation {
                id: row.get(0)?,
                book_number: row.get(1)?,
                chapter: row.get(2)?,
                verse: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Load all verses for one translation for client-side context search indexing.
    pub fn load_translation_verses_for_search(
        &self,
        translation_id: i64,
    ) -> Result<Vec<SearchVerse>, BibleError> {
        if let Some(local) = self.local(translation_id) {
            return Ok(local.chapters.values().flatten().map(|v| SearchVerse {
                book_number: v.book_number, book_name: v.book_name.clone(), chapter: v.chapter,
                verse: v.verse, text: v.text.clone(), passage: v.passage.clone(),
            }).collect());
        }
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT book_number, book_name, chapter, verse, text \
             FROM verses \
             WHERE translation_id = ?1 \
             ORDER BY book_number, chapter, verse",
        )?;
        let rows = stmt.query_map([translation_id], |row: &rusqlite::Row| {
            Ok(SearchVerse {
                passage: None,
                book_number: row.get(0)?,
                book_name: row.get(1)?,
                chapter: row.get(2)?,
                verse: row.get(3)?,
                text: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn list_translations(&self) -> Result<Vec<Translation>, BibleError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, abbreviation, title, language, is_copyrighted, is_downloaded \
             FROM translations",
        )?;
        let rows = stmt.query_map([], |row: &rusqlite::Row| {
            Ok(Translation {
                id: row.get(0)?,
                abbreviation: row.get(1)?,
                title: row.get(2)?,
                language: row.get(3)?,
                is_copyrighted: row.get(4)?,
                is_downloaded: row.get(5)?,
            })
        })?;
        let mut translations = rows.collect::<Result<Vec<_>, _>>()?;
        if let Some(local) = &self.cev {
            translations.push(local.translation());
        }
        Ok(translations)
    }

    pub fn list_books(&self, translation_id: i64) -> Result<Vec<Book>, BibleError> {
        if let Some(local) = self.local(translation_id) {
            return Ok(local.books.clone());
        }
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, translation_id, book_number, name, abbreviation, testament \
             FROM books \
             WHERE translation_id = ?1 \
             ORDER BY book_number",
        )?;
        let rows = stmt.query_map(rusqlite::params![translation_id], |row: &rusqlite::Row| {
            Ok(Book {
                id: row.get(0)?,
                translation_id: row.get(1)?,
                book_number: row.get(2)?,
                name: row.get(3)?,
                abbreviation: row.get(4)?,
                testament: row.get(5)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
}

#[cfg(test)]
mod location_tests {
    use super::*;
    use std::sync::Mutex;

    fn database() -> BibleDb {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        // No verse text or book-name columns: this lookup needs numeric metadata only.
        conn.execute_batch(
            "CREATE TABLE translations (id INTEGER PRIMARY KEY, language TEXT);
             CREATE TABLE verses (id INTEGER PRIMARY KEY, translation_id INTEGER,
                                  book_number INTEGER, chapter INTEGER, verse INTEGER);
             INSERT INTO translations VALUES (1, 'en'), (2, 'en'), (3, 'en'), (4, 'fr');
             INSERT INTO verses VALUES (1, 1, 1, 1, 1), (2, 2, 1, 1, 1),
                 (9000000000, 3, 43, 3, 16), (4, 4, 1, 1, 1), (5, 99, 1, 1, 1);",
        ).unwrap();
        BibleDb { cev: None, conn: Mutex::new(conn) }
    }

    #[test]
    fn locations_keep_each_english_translation_and_full_width_ids() {
        let db = database();
        let mut rows = db.load_verse_locations("en").unwrap();
        rows.sort_by_key(|v| v.id);
        assert_eq!(rows, vec![
            crate::VerseLocation { id: 1, book_number: 1, chapter: 1, verse: 1 },
            crate::VerseLocation { id: 2, book_number: 1, chapter: 1, verse: 1 },
            crate::VerseLocation { id: 9_000_000_000, book_number: 43, chapter: 3, verse: 16 },
        ]);
    }

    #[test]
    fn locations_filter_by_language() {
        assert_eq!(database().load_verse_locations("fr").unwrap(), vec![
            crate::VerseLocation { id: 4, book_number: 1, chapter: 1, verse: 1 },
        ]);
    }

    #[test]
    fn unavailable_language_has_no_locations() {
        assert!(database().load_verse_locations("missing").unwrap().is_empty());
    }

    #[test]
    fn invalid_database_returns_error() {
        let db = BibleDb { cev: None, conn: Mutex::new(rusqlite::Connection::open_in_memory().unwrap()) };
        assert!(db.load_verse_locations("en").is_err());
    }
}
