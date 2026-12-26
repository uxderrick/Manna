//! Optional local text. Keep the signed database and its matching indexes read-only.
use crate::{BibleDb, BibleError, Book, Passage, Translation, Verse};
use serde::Deserialize;
use std::collections::BTreeMap;

pub(crate) const CEV: i64 = 1_000_392;

#[derive(Deserialize)]
struct Document {
    translation: String,
    books: Vec<SourceBook>,
}
#[derive(Deserialize)]
struct SourceBook {
    name: String,
    chapters: Vec<Chapter>,
}
#[derive(Deserialize)]
struct Chapter {
    chapter: i32,
    verses: Vec<Row>,
}
#[derive(Deserialize)]
struct Row {
    #[serde(flatten)]
    span: Passage,
    text: String,
}

pub(crate) struct LocalBible {
    pub books: Vec<Book>,
    pub chapters: BTreeMap<(i32, i32), Vec<Verse>>,
}

impl LocalBible {
    pub fn translation(&self) -> Translation {
        Translation {
            id: CEV,
            abbreviation: "CEV".into(),
            title: "Contemporary English Version".into(),
            language: "en".into(),
            is_copyrighted: true,
            is_downloaded: true,
        }
    }

    pub fn range(&self, book: i32, chapter: i32, start: i32, end: i32) -> Vec<Verse> {
        self.chapters
            .get(&(book, chapter))
            .into_iter()
            .flatten()
            .filter(|v| {
                v.verse <= end && v.passage.as_ref().map_or(v.verse, |p| p.verse_end) >= start
            })
            .cloned()
            .collect()
    }

    pub fn resolve(&self, book: i32, chapter: i32, requested: i32) -> Option<Verse> {
        let mut matches = self.range(book, chapter, requested, requested).into_iter();
        let mut first = matches.next()?;
        // A split verse can straddle two passages. Keep the request for translation switches.
        first.verse = requested;
        for next in matches {
            first.text.push('\n');
            first.text.push_str(&next.text);
            let span = first.passage.as_mut()?;
            let last = next.passage?;
            span.verse_end = last.verse_end;
            span.end_part = last.end_part;
        }
        Some(first)
    }
}

impl BibleDb {
    pub(crate) fn local(&self, id: i64) -> Option<&LocalBible> {
        self.cev.as_ref().filter(|_| id == CEV)
    }

    pub fn load_local_cev(&mut self, bytes: &[u8]) -> Result<(), BibleError> {
        let invalid = || BibleError::InvalidReference("invalid local CEV data".into());
        let doc: Document = serde_json::from_slice(bytes).map_err(|_| invalid())?;
        let translations = self.list_translations()?;
        if doc.translation != "CEV"
            || doc.books.len() != 66
            || translations
                .iter()
                .any(|t| t.id == CEV || t.abbreviation == "CEV")
        {
            return Err(invalid());
        }
        let kjv = translations
            .iter()
            .find(|t| t.abbreviation == "KJV")
            .ok_or_else(invalid)?;
        let mut books = self.list_books(kjv.id)?;
        if books.len() != 66 {
            return Err(invalid());
        }
        let mut chapters = BTreeMap::new();
        let mut id = 0;
        for (book, source) in books.iter_mut().zip(doc.books) {
            let expected = book
                .name
                .replace("III ", "3 ")
                .replace("II ", "2 ")
                .replace("I ", "1 ")
                .replace("Revelation of John", "Revelation");
            if source.name != expected {
                return Err(invalid());
            }
            book.translation_id = CEV;
            book.id = -i64::from(book.book_number);
            for (index, ch) in source.chapters.into_iter().enumerate() {
                if usize::try_from(ch.chapter).ok() != Some(index + 1) || ch.verses.is_empty() {
                    return Err(invalid());
                }
                let mut verses = Vec::new();
                let mut previous = 0;
                for row in ch.verses {
                    let p = row.span;
                    let split = p.start_part.as_deref() == Some("b");
                    if p.verse_start != previous + i32::from(!split)
                        || p.verse_end < p.verse_start
                        || p.verse_end > 200
                        || row.text.trim().is_empty()
                    {
                        return Err(invalid());
                    }
                    previous = p.verse_end;
                    id -= 1;
                    verses.push(Verse {
                        id,
                        translation_id: CEV,
                        book_number: book.book_number,
                        book_name: book.name.clone(),
                        book_abbreviation: book.abbreviation.clone(),
                        chapter: ch.chapter,
                        verse: p.verse_start,
                        text: row.text,
                        passage: (p.verse_end != p.verse_start).then_some(p),
                    });
                }
                chapters.insert((book.book_number, ch.chapter), verses);
            }
        }
        if chapters.len() != 1189 || id != -28980 {
            return Err(invalid());
        }
        let conn = self.conn.get_mut().map_err(|_| invalid())?;
        let tx = conn.transaction()?;
        tx.execute_batch("CREATE VIRTUAL TABLE temp.cev_search USING fts5(text, book UNINDEXED, chapter UNINDEXED, position UNINDEXED, tokenize='unicode61')")?;
        {
            let mut insert = tx.prepare("INSERT INTO cev_search VALUES(?,?,?,?)")?;
            for rows in chapters.values() {
                for (i, v) in rows.iter().enumerate() {
                    insert.execute(rusqlite::params![v.text, v.book_number, v.chapter, i])?;
                }
            }
        }
        tx.commit()?;
        self.cev = Some(LocalBible { books, chapters });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_reference_keeps_request_and_both_parts() {
        let row = |start: i32, end: i32, text: &str| Verse {
            id: start.into(),
            translation_id: CEV,
            book_number: 40,
            book_name: "Matthew".into(),
            book_abbreviation: "Matt".into(),
            chapter: 1,
            verse: start,
            text: text.into(),
            passage: Some(Passage {
                verse_start: start,
                verse_end: end,
                start_part: (start == 6).then(|| "b".into()),
                end_part: (end == 6).then(|| "a".into()),
                alternate_ending: false,
            }),
        };
        let local = LocalBible {
            books: vec![],
            chapters: BTreeMap::from([((40, 1), vec![row(2, 6, "first"), row(6, 11, "second")])]),
        };
        let v = local.resolve(40, 1, 6).unwrap();
        assert_eq!(v.verse, 6);
        assert_eq!(v.text, "first\nsecond");
        assert_eq!(v.passage.unwrap().verse_end, 11);
        assert_eq!(local.range(40, 1, 3, 7).len(), 2);
        assert_eq!(local.resolve(40, 1, 4).unwrap().verse, 4);
        assert!(local.resolve(40, 1, 12).is_none());
    }

    #[test]
    #[ignore = "requires the local CEV file and development Bible database"]
    fn local_file_round_trip() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../data/rhema.db");
        let mut db = BibleDb::open(&path).unwrap();
        let original = db.list_translations().unwrap();
        let kjv = db.get_verse(1, 13, 1, 2).unwrap().unwrap();
        assert!(db.load_local_cev(b"{}").is_err());
        assert_eq!(db.list_translations().unwrap(), original);
        db.load_local_cev(&std::fs::read(std::env::var_os("CEV_FILE").unwrap()).unwrap())
            .unwrap();
        assert_eq!(db.list_translations().unwrap().len(), original.len() + 1);
        assert_eq!(db.get_verse(1, 13, 1, 2).unwrap().unwrap(), kjv);
        assert_eq!(db.list_books(CEV).unwrap().len(), 66);
        let v = db.get_verse(CEV, 13, 1, 2).unwrap().unwrap();
        assert_eq!(v.verse, 2);
        assert_eq!(v.passage.unwrap().verse_end, 4);
        assert_eq!(db.get_verse_range(CEV, 13, 1, 2, 5).unwrap().len(), 2);
        assert_eq!(
            db.get_verse(CEV, 40, 1, 6)
                .unwrap()
                .unwrap()
                .passage
                .unwrap()
                .verse_end,
            11
        );
        assert!(
            db.get_verse(CEV, 41, 16, 22)
                .unwrap()
                .unwrap()
                .passage
                .unwrap()
                .alternate_ending
        );
        assert_eq!(
            db.get_verse(CEV, 4, 7, 42)
                .unwrap()
                .unwrap()
                .passage
                .unwrap()
                .verse_end,
            83
        );
        assert_eq!(
            db.load_translation_verses_for_search(CEV).unwrap().len(),
            28980
        );
        assert!(!db.search_verses("love", CEV, 5).unwrap().is_empty());
    }
}
