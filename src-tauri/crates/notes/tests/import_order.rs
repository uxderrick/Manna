use rhema_notes::import::{openlp, song_data_json};

#[test]
fn source_order_keeps_repeats_omits_unused_sections_and_does_not_insert_choruses() {
    let sections = openlp::parse_lyrics(r#"<song><lyrics>
      <verse type="v" label="1"><![CDATA[First verse]]></verse>
      <verse type="v" label="2"><![CDATA[Second verse]]></verse>
      <verse type="c" label="1"><![CDATA[Chorus]]></verse>
      <verse type="v" label="3"><![CDATA[Unused verse]]></verse>
      </lyrics></song>"#, "c1 v1 v2 c1 c1 v1");
    let data: serde_json::Value = serde_json::from_str(&song_data_json(&sections)).unwrap();
    let lines: Vec<_> = data["stanzas"].as_array().unwrap().iter().map(|s| s["lines"][0].as_str().unwrap()).collect();
    assert_eq!(lines, ["Chorus", "First verse", "Second verse", "Chorus", "Chorus", "First verse"]);
    assert_eq!(data["autoChorus"], false);
    assert!(data["chorus"].is_null());
}
