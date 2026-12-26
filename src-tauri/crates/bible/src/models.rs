use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Translation {
    pub id: i64,
    pub abbreviation: String,
    pub title: String,
    pub language: String,
    pub is_copyrighted: bool,
    pub is_downloaded: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Book {
    pub id: i64,
    pub translation_id: i64,
    pub book_number: i32,
    pub name: String,
    pub abbreviation: String,
    pub testament: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Passage {
    pub verse_start: i32,
    pub verse_end: i32,
    pub start_part: Option<String>,
    pub end_part: Option<String>,
    #[serde(default)]
    pub alternate_ending: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Verse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub passage: Option<Passage>,
    pub id: i64,
    pub translation_id: i64,
    pub book_number: i32,
    pub book_name: String,
    pub book_abbreviation: String,
    pub chapter: i32,
    pub verse: i32,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CrossReference {
    pub from_ref: String,
    pub to_ref: String,
    pub votes: i32,
}

/// A verse row used for quotation matching index construction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuotationVerse {
    pub id: i64,
    pub book_number: i32,
    pub book_name: String,
    pub chapter: i32,
    pub verse: i32,
    pub text: String,
}

/// A compact verse row used for client-side search indexing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchVerse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub passage: Option<Passage>,
    pub book_number: i32,
    pub book_name: String,
    pub chapter: i32,
    pub verse: i32,
    pub text: String,
}

/// Numeric verse identity used to align translation indexes without loading text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerseLocation {
    pub id: i64,
    pub book_number: i32,
    pub chapter: i32,
    pub verse: i32,
}
