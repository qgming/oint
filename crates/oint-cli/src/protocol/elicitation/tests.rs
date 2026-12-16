use super::*;

#[test]
fn typed_answers_round_trip_opaque_ids_and_defaults() {
    let schema = json!({"type":"object","properties":{
        "count":{"type":"integer","minimum":1,"maximum":5,"default":2},
        "enabled":{"type":"boolean","default":false},
        "targets":{"type":"array","items":{"anyOf":[{"const":"a, b","title":"Target A"},{"const":"b","title":"Target B"}]},"default":["a, b"],"minItems":1,"maxItems":2},
        "color":{"type":"string","enum":["blue","green"],"enumNames":["Blue","Green"],"default":"blue"},
        "note":{"type":"string","minLength":1}
    },"required":["count","enabled","targets"]});
    let parsed = form(&schema);
    assert!(parsed.errors.is_empty(), "{:?}", parsed.errors);
    let answers: Vec<_> = parsed
        .questions
        .iter()
        .map(ElicitationQuestion::initial)
        .collect();
    let values = content(&parsed, &answers).unwrap();
    assert_eq!(
        values,
        json!({"count":2,"enabled":false,"targets":["a, b"],"color":"blue"})
    );
    assert!(validate(&schema, &values).is_ok());
    for (key, invalid) in [
        ("count", json!(6)),
        ("count", json!(1.5)),
        ("targets", json!([])),
        ("targets", json!(["Target A"])),
        ("color", json!("Blue")),
        ("enabled", json!("false")),
        ("note", json!("")),
        ("extra", json!(true)),
    ] {
        let mut copy = values.clone();
        copy[key] = invalid;
        assert!(validate(&schema, &copy).is_err(), "{copy}");
    }
}
