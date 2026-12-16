use super::*;

mod formats;

impl ElicitationQuestion {
    pub fn initial(&self) -> Option<Vec<String>> {
        match &self.field.default {
            Some(Value::Array(entries)) => Some(
                entries
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect(),
            ),
            Some(Value::String(value)) => Some(vec![value.clone()]),
            Some(value) => Some(vec![value.to_string()]),
            None if self.field.required && self.field.kind == "string_array" => Some(vec![]),
            None => None,
        }
    }

    fn convert(&self, answers: &[String]) -> Result<Option<Value>, String> {
        if self.field.kind == "string_array" {
            return Ok(Some(json!(answers)));
        }
        let [raw] = answers else {
            return Err("请检查输入值。".into());
        };
        Ok(Some(match self.field.kind.as_str() {
            "boolean" => json!(raw.parse::<bool>().map_err(|_| "请选择列表中的选项。")?),
            "integer" | "number" => {
                if raw.trim().is_empty() {
                    return Ok(None);
                }
                let number = raw
                    .trim()
                    .parse::<f64>()
                    .ok()
                    .filter(|number| number.is_finite())
                    .ok_or("请输入有效数字。")?;
                if self.field.kind == "integer" {
                    if number.fract() != 0.0 || number.abs() > 9_007_199_254_740_991.0 {
                        return Err("请输入整数。".into());
                    }
                    json!(number as i64)
                } else {
                    json!(number)
                }
            }
            _ => json!(raw),
        }))
    }

    fn check(&self, value: &Value) -> Result<(), String> {
        let field = &self.field;
        let contains = |raw: &str| self.options.iter().any(|choice| choice.id == raw);
        match field.kind.as_str() {
            "boolean" if value.is_boolean() => Ok(()),
            "string_array" => {
                let items = value.as_array().ok_or("请检查输入值。")?;
                if !items.iter().all(|item| item.as_str().is_some_and(contains)) {
                    return Err("请选择列表中的选项。".into());
                }
                if let Some(limit) = field.min_items
                    && items.len() < limit
                {
                    return Err(format!("最少选项数：{limit}"));
                }
                if let Some(limit) = field.max_items
                    && items.len() > limit
                {
                    return Err(format!("最多选项数：{limit}"));
                }
                Ok(())
            }
            "number" | "integer" => {
                let number = value.as_f64().ok_or("请输入有效数字。")?;
                if field.kind == "integer"
                    && (number.fract() != 0.0 || number.abs() > 9_007_199_254_740_991.0)
                {
                    return Err("请输入整数。".into());
                }
                if let Some(limit) = field.minimum
                    && number < limit
                {
                    return Err(format!("最小值：{limit}"));
                }
                if let Some(limit) = field.maximum
                    && number > limit
                {
                    return Err(format!("最大值：{limit}"));
                }
                Ok(())
            }
            "string" => {
                let raw = value.as_str().ok_or("请检查输入值。")?;
                if field.has_options && !contains(raw) {
                    return Err("请选择列表中的选项。".into());
                }
                let size = raw.chars().count();
                if let Some(limit) = field.min_length
                    && size < limit
                {
                    return Err(format!("最少字符数：{limit}"));
                }
                if let Some(limit) = field.max_length
                    && size > limit
                {
                    return Err(format!("最多字符数：{limit}"));
                }
                if let Some(format) = &field.format
                    && !formats::valid(format, raw)
                {
                    return Err(format!("请输入有效的以下格式：{format}"));
                }
                Ok(())
            }
            _ => Err("请检查输入值。".into()),
        }
    }
}

pub fn content(form: &ElicitationForm, answers: &[Option<Vec<String>>]) -> Result<Value, String> {
    if !form.errors.is_empty() || answers.len() != form.questions.len() {
        return Err("请检查输入表单。".into());
    }
    let mut values = json!({});
    for (question, answer) in form.questions.iter().zip(answers) {
        if let Some(answer) = answer
            && let Some(value) = question
                .convert(answer)
                .map_err(|error| format!("{}：{error}", question.label))?
        {
            values[&question.id] = value;
        }
    }
    validate_fields(form, &values)?;
    Ok(values)
}

fn validate_fields(form: &ElicitationForm, values: &Value) -> Result<(), String> {
    let values = values.as_object().ok_or("请检查输入值。")?;
    if !form.errors.is_empty()
        || values
            .keys()
            .any(|key| !form.questions.iter().any(|question| question.id == *key))
    {
        return Err("请检查输入表单。".into());
    }
    for question in &form.questions {
        match values.get(&question.id) {
            Some(value) => question
                .check(value)
                .map_err(|error| format!("{}：{error}", question.label))?,
            None if question.field.required => return Err(format!("{}：必填", question.label)),
            None => {}
        }
    }
    Ok(())
}

pub fn validate(schema: &Value, answers: &Value) -> Result<(), String> {
    validate_fields(&form(schema), answers)
}
