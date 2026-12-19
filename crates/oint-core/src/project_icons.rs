use super::*;

pub(crate) const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
const EMOJI_ICON_IDS: &[&str] = &[
    "emoji-rocket",
    "emoji-sparkles",
    "emoji-laptop",
    "emoji-art",
    "emoji-plant",
    "emoji-globe",
    "emoji-book",
    "emoji-coffee",
    "emoji-robot",
    "emoji-lightbulb",
    "emoji-target",
    "emoji-puzzle",
    "emoji-cube",
    "emoji-music",
    "emoji-star",
    "emoji-mountain",
    "emoji-smile",
    "emoji-grin",
    "emoji-joy",
    "emoji-rolling-laugh",
    "emoji-blush",
    "emoji-heart-eyes",
    "emoji-kiss",
    "emoji-thinking",
    "emoji-sunglasses",
    "emoji-party",
    "emoji-cry",
    "emoji-sob",
    "emoji-angry",
    "emoji-sleep",
    "emoji-mind-blown",
    "emoji-hug",
    "emoji-wave",
    "emoji-thumbs-up",
    "emoji-clap",
    "emoji-pray",
    "emoji-muscle",
    "emoji-eyes",
    "emoji-technologist",
    "emoji-astronaut",
    "emoji-artist",
    "emoji-scientist",
    "emoji-teacher",
    "emoji-dog",
    "emoji-cat",
    "emoji-fox",
    "emoji-panda",
    "emoji-bear",
    "emoji-unicorn",
    "emoji-butterfly",
    "emoji-bee",
    "emoji-fish",
    "emoji-flower",
    "emoji-cherry-blossom",
    "emoji-sunflower",
    "emoji-leaf",
    "emoji-cactus",
    "emoji-rainbow",
    "emoji-sun",
    "emoji-moon",
    "emoji-cloud",
    "emoji-fire",
    "emoji-water",
    "emoji-apple",
    "emoji-avocado",
    "emoji-pizza",
    "emoji-burger",
    "emoji-sushi",
    "emoji-cake",
    "emoji-donut",
    "emoji-boba",
    "emoji-wine",
    "emoji-soccer",
    "emoji-basketball",
    "emoji-game",
    "emoji-dice",
    "emoji-trophy",
    "emoji-medal",
    "emoji-camera",
    "emoji-microphone",
    "emoji-plane",
    "emoji-car",
    "emoji-train",
    "emoji-bicycle",
    "emoji-compass",
    "emoji-camping",
    "emoji-beach",
    "emoji-city",
    "emoji-house",
    "emoji-phone",
    "emoji-keyboard",
    "emoji-mouse",
    "emoji-floppy",
    "emoji-folder",
    "emoji-clipboard",
    "emoji-pencil",
    "emoji-wrench",
    "emoji-lock",
    "emoji-gift",
    "emoji-heart",
    "emoji-orange-heart",
    "emoji-green-heart",
    "emoji-blue-heart",
    "emoji-purple-heart",
    "emoji-check",
    "emoji-warning",
    "emoji-question",
    "emoji-infinity",
    "emoji-peace",
];

pub(crate) fn create_schema(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS project_icons (
            project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            icon TEXT NOT NULL CHECK(length(CAST(icon AS BLOB)) BETWEEN 1 AND 96)
        );",
    )?;
    Ok(())
}

pub(crate) fn is_legacy(icon: &str) -> bool {
    matches!(icon, "folder" | "code" | "terminal" | "git" | "briefcase")
}

pub(crate) fn validate(icon: &str) -> Result<()> {
    if is_legacy(icon)
        || matches!(
            icon,
            "oint" | "claude" | "codex" | "pi" | "antigravity" | "opencode"
        )
        || EMOJI_ICON_IDS.contains(&icon)
    {
        return Ok(());
    }
    if let Some(hash) = icon.strip_prefix("image:") {
        return validate_hash(hash);
    }
    Err(Error::InvalidInput("unsupported project icon".into()))
}

pub(crate) fn validate_image(connection: &Connection, icon: &str) -> Result<()> {
    let Some(hash) = icon.strip_prefix("image:") else {
        return Ok(());
    };
    let size: Option<i64> = connection
        .query_row("SELECT size FROM blobs WHERE hash = ?1", [hash], |row| {
            row.get(0)
        })
        .optional()?;
    match size {
        Some(size) if size > 0 && size <= MAX_IMAGE_BYTES as i64 => Ok(()),
        Some(_) => Err(Error::LimitExceeded("project image exceeds 10 MiB".into())),
        None => Err(Error::BlobMissing(hash.into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emoji_project_icons_preserve_legacy_choices() {
        for icon in EMOJI_ICON_IDS {
            validate(icon).unwrap();
        }
        for icon in ["folder", "code", "oint", "claude"] {
            validate(icon).unwrap();
        }
        assert!(validate("emoji-unknown").is_err());
        assert!(validate("🚀").is_err());
    }
}
