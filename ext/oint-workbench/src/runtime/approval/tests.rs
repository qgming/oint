use super::*;
use serde_json::json;

#[test]
fn required_fields_and_native_option_ids_are_preserved() {
    let input = json!({"mode":"form","requestedSchema":{"type":"object","properties":{
        "value":{"type":"string","oneOf":[{"const":"native-id","title":"Visible label"}]}
    },"required":["value"]}});
    let request = PendingApproval::new("native-request".into(), "elicitation", &input, vec![]);
    assert!(request.questions[0].required);
    assert_eq!(request.questions[0].options[0].id, "native-id");
    assert_eq!(request.questions[0].options[0].label, "Visible label");
    let answer = |value| ApprovalAnswer {
        choice: "accept".into(),
        answers: vec![],
        form_answers: vec![value],
    };
    assert!(request.resolve(answer(None)).is_err());
    assert!(
        request
            .resolve(answer(Some(vec!["Visible label".into()])))
            .is_err()
    );
    assert_eq!(
        request
            .resolve(answer(Some(vec!["native-id".into()])))
            .unwrap(),
        (ApprovalDecision::Elicit(json!({"value":"native-id"})), true)
    );
}
