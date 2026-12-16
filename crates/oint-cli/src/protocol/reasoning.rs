use super::*;

#[derive(Default)]
pub(super) struct ReasoningState {
    pub(super) streamed_blocks: HashSet<String>,
    parts: HashMap<String, String>,
    channels: HashMap<String, &'static str>,
    finished: HashSet<String>,
}

impl ReasoningState {
    pub(super) fn delta(
        &mut self,
        id: &str,
        channel: &'static str,
        index: u64,
        text: &str,
    ) -> Option<(String, String)> {
        self.part(id, channel, index, text, true)
    }

    pub(super) fn complete(&mut self, item: &Value) -> Vec<(String, String)> {
        let id = string(item, "id").unwrap_or_default();
        if id.is_empty() || self.finished.contains(id) {
            return Vec::new();
        }
        let channel = self.channels.get(id).copied().unwrap_or_else(|| {
            if item["summary"].as_array().is_some_and(|parts| {
                parts
                    .iter()
                    .any(|part| part.as_str().is_some_and(|text| !text.is_empty()))
            }) {
                "summary"
            } else {
                "content"
            }
        });
        let mut output = Vec::new();
        if let Some(parts) = item[channel].as_array() {
            for (index, part) in parts.iter().enumerate() {
                if let Some(added) = self.part(
                    id,
                    channel,
                    index as u64,
                    part.as_str().unwrap_or_default(),
                    false,
                ) {
                    output.push(added);
                }
            }
        }
        self.finished.insert(id.into());
        output
    }

    fn part(
        &mut self,
        id: &str,
        channel: &'static str,
        index: u64,
        text: &str,
        delta: bool,
    ) -> Option<(String, String)> {
        if id.is_empty() || text.is_empty() || self.finished.contains(id) {
            return None;
        }
        if self
            .channels
            .get(id)
            .is_some_and(|selected| *selected != channel)
        {
            return None;
        }
        self.channels.insert(id.into(), channel);
        let key = format!("{id}:{channel}:{index}");
        let previous = self.parts.entry(key.clone()).or_default();
        let added = if delta {
            text
        } else {
            text.strip_prefix(previous.as_str()).unwrap_or_default()
        };
        if added.is_empty() {
            return None;
        }
        previous.push_str(added);
        Some((added.into(), key))
    }
}
