use super::*;
use std::collections::HashSet;

fn strict(value: &Value, keys: &[&str]) -> Result<(), String> {
    let object = value.as_object().ok_or("expected an object")?;
    if let Some(key) = object.keys().find(|key| !keys.contains(&key.as_str())) {
        return Err(format!("{key}: unsupported constraint"));
    }
    Ok(())
}

fn optional<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    value.get(key).filter(|value| !value.is_null())
}

fn text(value: &Value, key: &str) -> Result<Option<String>, String> {
    optional(value, key)
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| format!("{key}: expected a string"))
        })
        .transpose()
}

fn number(value: &Value, key: &str) -> Result<Option<f64>, String> {
    optional(value, key)
        .map(|value| {
            value
                .as_f64()
                .ok_or_else(|| format!("{key}: expected a number"))
        })
        .transpose()
}

fn count(value: &Value, key: &str) -> Result<Option<usize>, String> {
    optional(value, key)
        .map(|value| {
            value
                .as_u64()
                .and_then(|value| usize::try_from(value).ok())
                .ok_or_else(|| format!("{key}: expected a nonnegative integer"))
        })
        .transpose()
}

fn strings(value: &Value) -> Result<Vec<String>, String> {
    value
        .as_array()
        .ok_or("expected an array")?
        .iter()
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| "expected string array entries".to_owned())
        })
        .collect()
}

fn options(value: &Value, titled: bool) -> Result<Vec<ElicitationOption>, String> {
    let items = value.as_array().ok_or("expected an option array")?;
    items
        .iter()
        .map(|item| {
            if titled {
                strict(item, &["const", "title"])?;
                Ok(ElicitationOption {
                    id: item["const"]
                        .as_str()
                        .ok_or("const: expected a string")?
                        .into(),
                    label: item["title"]
                        .as_str()
                        .ok_or("title: expected a string")?
                        .into(),
                })
            } else {
                let id = item
                    .as_str()
                    .ok_or("enum: expected string entries")?
                    .to_owned();
                Ok(ElicitationOption {
                    label: id.clone(),
                    id,
                })
            }
        })
        .collect()
}

fn question(id: &str, value: &Value, required: bool) -> Result<ElicitationQuestion, String> {
    let kind = value["type"].as_str().ok_or("type: expected a string")?;
    let (keys, has_options) = match kind {
        "string" if value.get("oneOf").is_some() => (vec!["oneOf"], true),
        "string" if value.get("enum").is_some() || value.get("enumNames").is_some() => {
            (vec!["enum", "enumNames"], true)
        }
        "string" => (vec!["minLength", "maxLength", "format"], false),
        "number" | "integer" => (vec!["minimum", "maximum"], false),
        "boolean" => (vec![], true),
        "array" => (vec!["items", "minItems", "maxItems"], true),
        _ => return Err(format!("type: unsupported field type {kind:?}")),
    };
    let mut allowed = vec!["title", "description", "type", "default"];
    allowed.extend(keys);
    strict(value, &allowed)?;
    let mut choices = Vec::new();
    if kind == "array" {
        let items = &value["items"];
        if items.get("anyOf").is_some() {
            strict(items, &["anyOf"])?;
            choices = options(&items["anyOf"], true)?;
        } else {
            strict(items, &["type", "enum"])?;
            if items["type"] != "string" {
                return Err("items.type: expected string".into());
            }
            choices = options(&items["enum"], false)?;
        }
    } else if kind == "string" && has_options {
        choices = if value.get("oneOf").is_some() {
            options(&value["oneOf"], true)?
        } else {
            options(&value["enum"], false)?
        };
        if let Some(names) = optional(value, "enumNames") {
            let names = strings(names)?;
            if names.len() != choices.len() {
                return Err("enumNames: display titles must match enum values".into());
            }
            for (option, name) in choices.iter_mut().zip(names) {
                option.label = name;
            }
        }
    } else if kind == "boolean" {
        choices = vec![
            ElicitationOption {
                id: "true".into(),
                label: "是".into(),
            },
            ElicitationOption {
                id: "false".into(),
                label: "否".into(),
            },
        ];
    }
    if choices
        .iter()
        .map(|choice| &choice.id)
        .collect::<HashSet<_>>()
        .len()
        != choices.len()
    {
        return Err("duplicate enum values cannot be represented".into());
    }
    let field = ElicitationField {
        kind: if kind == "array" {
            "string_array"
        } else {
            kind
        }
        .into(),
        required,
        default: optional(value, "default").cloned(),
        has_options,
        minimum: number(value, "minimum")?,
        maximum: number(value, "maximum")?,
        min_length: count(value, "minLength")?,
        max_length: count(value, "maxLength")?,
        min_items: count(value, "minItems")?,
        max_items: count(value, "maxItems")?,
        format: text(value, "format")?,
    };
    if field
        .format
        .as_deref()
        .is_some_and(|format| !["email", "uri", "date", "date-time"].contains(&format))
    {
        return Err("format: unsupported string format".into());
    }
    if field
        .minimum
        .zip(field.maximum)
        .is_some_and(|(min, max)| min > max)
        || field
            .min_length
            .zip(field.max_length)
            .is_some_and(|(min, max)| min > max)
        || field
            .min_items
            .zip(field.max_items)
            .is_some_and(|(min, max)| min > max)
    {
        return Err("minimum exceeds maximum".into());
    }
    if let Some(default) = &field.default {
        let valid = match kind {
            "string" => default.is_string(),
            "number" => default.is_number(),
            "integer" => default.as_f64().is_some(),
            "boolean" => default.is_boolean(),
            "array" => default
                .as_array()
                .is_some_and(|items| items.iter().all(Value::is_string)),
            _ => false,
        };
        if !valid {
            return Err("default: does not match the field type".into());
        }
    }
    Ok(ElicitationQuestion {
        id: id.into(),
        label: text(value, "title")?.unwrap_or_else(|| id.into()),
        description: text(value, "description")?,
        options: choices,
        field,
    })
}

pub fn form(schema: &Value) -> ElicitationForm {
    let mut result = ElicitationForm::default();
    let root = (|| -> Result<_, String> {
        strict(schema, &["type", "properties", "required", "$schema"])?;
        if schema["type"] != "object" {
            return Err("type: expected object".into());
        }
        text(schema, "$schema")?;
        let properties = schema["properties"]
            .as_object()
            .ok_or("properties: expected an object")?;
        if properties.len() > 128 {
            return Err("properties: too many fields (maximum 128)".into());
        }
        let required = optional(schema, "required")
            .map(strings)
            .transpose()?
            .unwrap_or_default();
        Ok((properties, required))
    })();
    let (properties, required) = match root {
        Ok(root) => root,
        Err(error) => {
            result.errors.push(format!("requestedSchema.{error}"));
            return result;
        }
    };
    for id in &required {
        if !properties.contains_key(id) {
            result
                .errors
                .push(format!("requestedSchema.required: unknown property {id:?}"));
        }
    }
    for (id, value) in properties {
        match question(id, value, required.contains(id)) {
            Ok(question) => result.questions.push(question),
            Err(error) => result
                .errors
                .push(format!("requestedSchema.properties[{id:?}].{error}")),
        }
    }
    result
}
