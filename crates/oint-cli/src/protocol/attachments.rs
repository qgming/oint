use super::*;
use std::path::Path;

pub const MAX_PROMPT_ATTACHMENTS: usize = 4096;
pub const MAX_ATTACHMENT_DATA_BYTES: usize = 14 * 1024 * 1024;
pub const MAX_PROMPT_TEXT_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_ATTACHMENT_TEXT_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_ATTACHMENT_CONTEXT_BYTES: usize =
    MAX_ATTACHMENT_TEXT_BYTES + MAX_PROMPT_ATTACHMENTS * 1536;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptAttachment {
    pub name: String,
    pub media_type: String,
    pub data: String,
    pub path: String,
    pub text_content: Option<String>,
}

pub(super) fn prompt_content(
    backend: Backend,
    capabilities: &Value,
    text: &str,
    attachments: &[PromptAttachment],
) -> Result<Vec<Value>, ProtocolError> {
    if attachments.len() > MAX_PROMPT_ATTACHMENTS {
        return Err(ProtocolError::InvalidInput(
            "a prompt exceeds the attachment transport count limit",
        ));
    }
    if attachments.is_empty() && text.is_empty() {
        return Err(ProtocolError::InvalidInput(
            "prompt must include text or an attachment",
        ));
    }
    let mut data_bytes = 0usize;
    if text.len() > MAX_PROMPT_TEXT_BYTES {
        return Err(ProtocolError::InvalidInput("prompt exceeds 10 MiB"));
    }
    let mut attachment_text_bytes = 0usize;
    for attachment in attachments {
        if attachment.name.is_empty()
            || attachment.name.len() > 1024
            || attachment.media_type.is_empty()
            || attachment.media_type.len() > 128
            || attachment.path.len() > 32 * 1024
        {
            return Err(ProtocolError::InvalidInput(
                "attachment metadata is missing or too large",
            ));
        }
        if !attachment.path.is_empty() && !Path::new(&attachment.path).is_absolute() {
            return Err(ProtocolError::InvalidInput(
                "attachment path must be absolute",
            ));
        }
        let text_media = attachment.media_type.starts_with("text/")
            || matches!(
                attachment.media_type.as_str(),
                "application/json" | "application/xml" | "application/x-ndjson"
            );
        if text_media {
            let content = attachment
                .text_content
                .as_deref()
                .ok_or(ProtocolError::InvalidInput(
                    "text attachments must include decoded UTF-8 content",
                ))?;
            attachment_text_bytes = attachment_text_bytes.saturating_add(content.len());
        } else if attachment.text_content.is_some() {
            return Err(ProtocolError::InvalidInput(
                "decoded text is only valid for text attachments",
            ));
        }
        data_bytes = data_bytes.saturating_add(attachment.data.len());
    }
    if data_bytes > MAX_ATTACHMENT_DATA_BYTES {
        return Err(ProtocolError::InvalidInput(
            "total encoded attachment data exceeds 14 MiB",
        ));
    }
    if attachment_text_bytes > MAX_ATTACHMENT_TEXT_BYTES {
        return Err(ProtocolError::InvalidInput(
            "decoded text attachments exceed 10 MiB",
        ));
    }

    let mut blocks = Vec::with_capacity(1 + attachments.len());
    if !text.is_empty() {
        blocks.push(json!({"type":"text","text":text}));
    }
    for attachment in attachments {
        if let Some(content) = attachment.text_content.as_deref() {
            blocks.push(json!({
                "type":"text",
                "text":format!("[附件：{}]\n{}", attachment.name, content)
            }));
            continue;
        }
        let image = attachment.media_type.starts_with("image/");
        let audio = attachment.media_type.starts_with("audio/");
        let pdf = attachment.media_type == "application/pdf";
        if image
            && matches!(backend, Backend::Claude | Backend::Codex | Backend::Pi)
            && !matches!(
                attachment.media_type.as_str(),
                "image/png" | "image/jpeg" | "image/gif" | "image/webp"
            )
        {
            return Err(ProtocolError::InvalidInput(
                "this CLI accepts only PNG, JPEG, GIF or WebP image attachments",
            ));
        }
        if (image || audio || pdf) && attachment.data.is_empty() {
            return Err(ProtocolError::InvalidInput(
                "media attachments must include encoded content",
            ));
        }
        let block = match backend {
            Backend::Claude if image => json!({
                "type":"image",
                "source":{"type":"base64","media_type":attachment.media_type,"data":attachment.data}
            }),
            Backend::Claude if pdf => json!({
                "type":"document",
                "source":{"type":"base64","media_type":attachment.media_type,"data":attachment.data}
            }),
            Backend::Codex if image => json!({
                "type":"image",
                "url":format!("data:{};base64,{}", attachment.media_type, attachment.data)
            }),
            Backend::Pi if image => json!({
                "type":"image",
                "data":attachment.data,
                "mimeType":attachment.media_type
            }),
            Backend::Antigravity | Backend::OpenCode | Backend::Omp if image => {
                if !acp_prompt_capability(capabilities, "image") {
                    return Err(ProtocolError::InvalidInput(
                        "ACP agent does not advertise image prompt support",
                    ));
                }
                json!({
                    "type":"image",
                    "mimeType":attachment.media_type,
                    "data":attachment.data
                })
            }
            Backend::Antigravity | Backend::OpenCode | Backend::Omp if audio => {
                if !acp_prompt_capability(capabilities, "audio") {
                    return Err(ProtocolError::InvalidInput(
                        "ACP agent does not advertise audio prompt support",
                    ));
                }
                json!({
                    "type":"audio",
                    "mimeType":attachment.media_type,
                    "data":attachment.data
                })
            }
            Backend::Antigravity | Backend::OpenCode | Backend::Omp
                if pdf && acp_prompt_capability(capabilities, "embeddedContext") =>
            {
                json!({
                    "type":"resource",
                    "resource":{
                        "uri":resource_uri(&attachment.path)?,
                        "mimeType":attachment.media_type,
                        "blob":attachment.data
                    }
                })
            }
            _ => {
                if attachment.path.is_empty() {
                    return Err(ProtocolError::InvalidInput(
                        "CLI cannot embed this attachment and no absolute local path was provided",
                    ));
                }
                json!({
                    "type":"text",
                    "text":format!("[附件无法内嵌，请从本地路径读取]\n名称：{}\nMIME 类型：{}\n绝对路径：{}", attachment.name, attachment.media_type, attachment.path)
                })
            }
        };
        blocks.push(block);
    }
    let attachment_context_bytes = blocks
        .iter()
        .skip(usize::from(!text.is_empty()))
        .filter_map(|block| block["text"].as_str())
        .fold(0usize, |total, content| total.saturating_add(content.len()));
    if attachment_context_bytes > MAX_ATTACHMENT_CONTEXT_BYTES {
        return Err(ProtocolError::InvalidInput(
            "attachment text and path context exceed the transport safety limit",
        ));
    }
    Ok(blocks)
}

fn acp_prompt_capability(capabilities: &Value, name: &str) -> bool {
    capabilities
        .pointer(&format!("/agentCapabilities/promptCapabilities/{name}"))
        .is_some_and(|value| value == true || value.is_object())
}

fn resource_uri(path: &str) -> Result<String, ProtocolError> {
    url::Url::from_file_path(path)
        .map(|uri| uri.to_string())
        .map_err(|()| ProtocolError::InvalidInput("attachment path cannot form a file URI"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn attachment(name: &str, media_type: &str, path: &str) -> PromptAttachment {
        PromptAttachment {
            name: name.into(),
            media_type: media_type.into(),
            data: "aGVsbG8=".into(),
            path: path.into(),
            text_content: None,
        }
    }

    #[test]
    fn text_attachments_are_named_independent_text_blocks() {
        let document = PromptAttachment {
            text_content: Some("body".into()),
            ..attachment("notes.md", "text/markdown", "")
        };
        let blocks = prompt_content(Backend::Codex, &Value::Null, "question", &[document]).unwrap();
        assert_eq!(blocks[0]["text"], "question");
        assert_eq!(blocks[1]["text"], "[附件：notes.md]\nbody");
    }

    #[test]
    fn claude_pdf_and_acp_resources_keep_real_content_blocks() {
        let pdf = attachment("manual.pdf", "application/pdf", "C:/docs/manual.pdf");
        let claude = prompt_content(
            Backend::Claude,
            &Value::Null,
            "",
            std::slice::from_ref(&pdf),
        )
        .unwrap();
        assert_eq!(claude[0]["type"], "document");
        assert_eq!(claude[0]["source"]["media_type"], "application/pdf");

        let capabilities = json!({
            "agentCapabilities":{"promptCapabilities":{"embeddedContext":true}}
        });
        let acp = prompt_content(Backend::OpenCode, &capabilities, "", &[pdf]).unwrap();
        assert_eq!(acp[0]["type"], "resource");
        assert_eq!(acp[0]["resource"]["mimeType"], "application/pdf");
        assert_eq!(acp[0]["resource"]["blob"], "aGVsbG8=");
    }

    #[test]
    fn unsupported_acp_multimodal_capability_is_not_downgraded() {
        let image = attachment("photo.png", "image/png", "C:/docs/photo.png");
        let error = prompt_content(Backend::Antigravity, &Value::Null, "", &[image]).unwrap_err();
        assert!(matches!(error, ProtocolError::InvalidInput(_)));
    }

    #[test]
    fn unsupported_binary_uses_only_the_absolute_path_context() {
        let archive = attachment("data.zip", "application/zip", "C:/docs/data.zip");
        let blocks = prompt_content(Backend::Pi, &Value::Null, "", &[archive]).unwrap();
        assert_eq!(blocks[0]["type"], "text");
        assert!(
            blocks[0]["text"]
                .as_str()
                .unwrap()
                .contains("C:/docs/data.zip")
        );
        assert!(!blocks[0].to_string().contains("aGVsbG8="));
    }

    #[test]
    fn acp_only_embeds_pdf_binary_resources() {
        let capabilities = json!({
            "agentCapabilities":{"promptCapabilities":{"embeddedContext":true}}
        });
        let archive = attachment("data.zip", "application/zip", "C:/docs/data.zip");
        let blocks = prompt_content(Backend::OpenCode, &capabilities, "", &[archive]).unwrap();
        assert_eq!(blocks[0]["type"], "text");
        assert!(
            blocks[0]["text"]
                .as_str()
                .unwrap()
                .contains("C:/docs/data.zip")
        );
        assert!(!blocks[0].to_string().contains("aGVsbG8="));
    }

    #[test]
    fn attachment_and_content_budgets_are_checked_before_message_creation() {
        let items = vec![attachment("x.png", "image/png", "C:/x.png"); MAX_PROMPT_ATTACHMENTS + 1];
        assert!(matches!(
            prompt_content(Backend::Claude, &Value::Null, "", &items),
            Err(ProtocolError::InvalidInput(_))
        ));
        let mut text = attachment("large.md", "text/markdown", "");
        text.text_content = Some("x".repeat(MAX_ATTACHMENT_TEXT_BYTES + 1));
        assert!(matches!(
            prompt_content(Backend::Pi, &Value::Null, "", &[text]),
            Err(ProtocolError::InvalidInput(_))
        ));
        let text = "x".repeat(MAX_PROMPT_TEXT_BYTES + 1);
        assert!(matches!(
            prompt_content(Backend::Claude, &Value::Null, &text, &[]),
            Err(ProtocolError::InvalidInput(_))
        ));
    }
}
