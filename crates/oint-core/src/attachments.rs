use super::*;
use std::collections::HashMap;

pub(crate) fn create_schema(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS message_attachments (
            message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
            position INTEGER NOT NULL CHECK(position >= 0),
            id TEXT NOT NULL,
            name TEXT NOT NULL,
            media_type TEXT NOT NULL,
            size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 10485760),
            hash TEXT NOT NULL REFERENCES blobs(hash),
            PRIMARY KEY(message_id, position),
            UNIQUE(message_id, position)
        ) WITHOUT ROWID;",
    )?;
    let existing: Option<String> = connection
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'message_attachments'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if existing.is_some_and(|sql| sql.contains("BETWEEN 0 AND 7")) {
        connection.execute_batch(
            "ALTER TABLE message_attachments RENAME TO message_attachments_limited;
             CREATE TABLE message_attachments (
                 message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
                 position INTEGER NOT NULL CHECK(position >= 0),
                 id TEXT NOT NULL,
                 name TEXT NOT NULL,
                 media_type TEXT NOT NULL,
                 size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 10485760),
                 hash TEXT NOT NULL REFERENCES blobs(hash),
                 PRIMARY KEY(message_id, position),
                 UNIQUE(message_id, position)
             ) WITHOUT ROWID;
             INSERT INTO message_attachments SELECT * FROM message_attachments_limited;
             DROP TABLE message_attachments_limited;",
        )?;
    }
    Ok(())
}

fn validate_name(name: &str) -> Result<()> {
    validate_display_name(name, "attachment name", 255)?;
    if name == "."
        || name == ".."
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|character| character.is_control() || r#"/\:<>"|?*"#.contains(character))
        || Path::new(name).components().count() != 1
    {
        return Err(Error::InvalidInput(
            "attachment name must be a safe filename".into(),
        ));
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    if ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|suffix| {
                suffix.len() == 1 && suffix.as_bytes()[0].is_ascii_digit() && suffix != "0"
            })
        })
    {
        return Err(Error::InvalidInput(
            "attachment name is reserved by the operating system".into(),
        ));
    }
    Ok(())
}

fn validate_media_type(media_type: &str) -> Result<()> {
    validate_text(media_type, "attachment media type", 128)?;
    let mut parts = media_type.split('/');
    let main = parts.next().unwrap_or_default();
    let subtype = parts.next().unwrap_or_default();
    let valid = |part: &str| {
        !part.is_empty()
            && part.bytes().all(|byte| {
                byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"!#$&^_.+-".contains(&byte)
            })
    };
    if parts.next().is_some() || !valid(main) || !valid(subtype) {
        return Err(Error::InvalidInput(
            "attachment media type must be a normalized MIME type".into(),
        ));
    }
    Ok(())
}

fn validate_attachment(attachment: &MessageAttachment) -> Result<()> {
    validate_name(&attachment.name)?;
    validate_media_type(&attachment.media_type)?;
    validate_hash(&attachment.hash)?;
    if attachment.id != attachment.hash
        || attachment
            .hash
            .bytes()
            .any(|byte| byte.is_ascii_uppercase())
    {
        return Err(Error::InvalidInput(
            "attachment id must equal its lowercase content hash".into(),
        ));
    }
    if attachment.size == 0 || attachment.size > MAX_ATTACHMENT_BYTES as u64 {
        return Err(Error::LimitExceeded(
            "attachment must contain 1 byte to 10 MiB".into(),
        ));
    }
    Ok(())
}

pub(crate) fn validate_attachments(attachments: &[MessageAttachment]) -> Result<()> {
    if attachments.len() > MAX_MESSAGE_ATTACHMENTS {
        return Err(Error::LimitExceeded(
            "message exceeds the 4096-attachment transport safety limit".into(),
        ));
    }
    let mut total = 0_u64;
    for attachment in attachments {
        validate_attachment(attachment)?;
        total = total.saturating_add(attachment.size);
    }
    if total > MAX_MESSAGE_ATTACHMENT_BYTES as u64 {
        return Err(Error::LimitExceeded(
            "message attachments exceed 10 MiB".into(),
        ));
    }
    Ok(())
}

pub(crate) fn validate_stored_attachment(
    connection: &Connection,
    blob_dir: &Path,
    attachment: &MessageAttachment,
) -> Result<()> {
    validate_attachment(attachment)?;
    let size: Option<i64> = connection
        .query_row(
            "SELECT size FROM blobs WHERE hash = ?1",
            [&attachment.hash],
            |row| row.get(0),
        )
        .optional()?;
    match size {
        Some(size) if size >= 0 && size as u64 == attachment.size => {}
        Some(_) => {
            return Err(Error::Integrity(
                "attachment metadata does not match stored blob size".into(),
            ));
        }
        None => return Err(Error::BlobMissing(attachment.hash.clone())),
    }
    let path = blob_path(blob_dir, &attachment.hash)?;
    let metadata = fs::metadata(path).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            Error::BlobMissing(attachment.hash.clone())
        } else {
            Error::Io(error)
        }
    })?;
    if !metadata.is_file() || metadata.len() != attachment.size {
        return Err(Error::Integrity(
            "attachment blob is missing or has an incorrect size".into(),
        ));
    }
    Ok(())
}

pub(crate) fn turn_fingerprint(input: &str, attachments: &[MessageAttachment]) -> String {
    if attachments.is_empty() {
        return digest_hex(input.as_bytes());
    }
    let mut fingerprint = Vec::new();
    fingerprint.extend_from_slice(b"oint:turn:attachments:v1");
    let mut append = |value: &[u8]| {
        fingerprint.extend_from_slice(&(value.len() as u64).to_le_bytes());
        fingerprint.extend_from_slice(value);
    };
    append(input.as_bytes());
    for attachment in attachments {
        append(attachment.id.as_bytes());
        append(attachment.name.as_bytes());
        append(attachment.media_type.as_bytes());
        append(&attachment.size.to_le_bytes());
        append(attachment.hash.as_bytes());
    }
    digest_hex(&fingerprint)
}

pub(crate) fn insert_message_attachments(
    transaction: &Transaction<'_>,
    message_id: &str,
    attachments: &[MessageAttachment],
) -> Result<()> {
    let mut statement = transaction.prepare_cached(
        "INSERT INTO message_attachments(message_id, position, id, name, media_type, size, hash)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )?;
    for (position, attachment) in attachments.iter().enumerate() {
        statement.execute(params![
            message_id,
            position as i64,
            attachment.id,
            attachment.name,
            attachment.media_type,
            attachment.size as i64,
            attachment.hash
        ])?;
    }
    Ok(())
}

pub(crate) fn load_message_attachments(
    connection: &Connection,
    messages: &mut [Message],
) -> Result<()> {
    let (Some(first), Some(last)) = (messages.first(), messages.last()) else {
        return Ok(());
    };
    let mut statement = connection.prepare_cached(
        "SELECT attachments.message_id, attachments.id, attachments.name, attachments.media_type,
                attachments.size, attachments.hash
         FROM message_attachments attachments JOIN messages ON messages.id = attachments.message_id
         WHERE messages.session_id = ?1 AND messages.sequence BETWEEN ?2 AND ?3
         ORDER BY messages.sequence, attachments.position",
    )?;
    let rows = statement.query_map(
        params![first.session_id, first.sequence, last.sequence],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                MessageAttachment {
                    id: row.get(1)?,
                    name: row.get(2)?,
                    media_type: row.get(3)?,
                    size: u64::try_from(row.get::<_, i64>(4)?).map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(
                            4,
                            rusqlite::types::Type::Integer,
                            error.into(),
                        )
                    })?,
                    hash: row.get(5)?,
                },
            ))
        },
    )?;
    let mut indexes: Option<HashMap<String, usize>> = None;
    for row in rows {
        let (message_id, attachment) = row?;
        let map = indexes.get_or_insert_with(|| {
            messages
                .iter()
                .enumerate()
                .map(|(index, message)| (message.id.clone(), index))
                .collect()
        });
        if let Some(index) = map.get(&message_id) {
            messages[*index].attachments.push(attachment);
        }
    }
    Ok(())
}

impl Workbench {
    pub fn store_attachment(
        &self,
        name: &str,
        media_type: &str,
        bytes: &[u8],
    ) -> Result<MessageAttachment> {
        validate_name(name)?;
        validate_media_type(media_type)?;
        if bytes.is_empty() || bytes.len() > MAX_ATTACHMENT_BYTES {
            return Err(Error::LimitExceeded(
                "attachment must contain 1 byte to 10 MiB".into(),
            ));
        }
        let hash = self.put_blob(bytes)?;
        Ok(MessageAttachment {
            id: hash.clone(),
            name: name.to_owned(),
            media_type: media_type.to_owned(),
            size: bytes.len() as u64,
            hash,
        })
    }

    pub fn read_attachment(&self, attachment: &MessageAttachment) -> Result<Vec<u8>> {
        {
            let connection = self.lock_connection()?;
            validate_stored_attachment(&connection, &self.inner.blob_dir, attachment)?;
        }
        let mut bytes = Vec::with_capacity(attachment.size as usize);
        while bytes.len() < attachment.size as usize {
            let remaining = attachment.size as usize - bytes.len();
            let chunk = self.read_blob(
                &attachment.hash,
                bytes.len() as u64,
                remaining.min(MAX_READ_BYTES),
            )?;
            if chunk.is_empty() {
                return Err(Error::Integrity("attachment blob has missing bytes".into()));
            }
            bytes.extend_from_slice(&chunk);
        }
        if digest_hex(&bytes) != attachment.hash {
            return Err(Error::Integrity(
                "attachment content does not match its hash".into(),
            ));
        }
        Ok(bytes)
    }

    pub fn materialize_attachment(&self, attachment: &MessageAttachment) -> Result<PathBuf> {
        let bytes = self.read_attachment(attachment)?;
        let root = safe_directory(
            &self.inner.data_dir.join("attachments"),
            &self.inner.data_dir,
        )?;
        let directory = safe_directory(&root.join(&attachment.hash), &root)?;
        let destination = directory.join(&attachment.name);
        match fs::symlink_metadata(&destination) {
            Ok(metadata) => {
                if metadata.file_type().is_symlink()
                    || !metadata.is_file()
                    || metadata.len() != attachment.size
                    || fs::canonicalize(&destination)?.parent() != Some(directory.as_path())
                {
                    return Err(Error::Integrity(
                        "attachment cache path is not a regular local file".into(),
                    ));
                }
                if fs::read(&destination)? != bytes {
                    return Err(Error::Integrity(
                        "attachment cache content has changed".into(),
                    ));
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&destination)?;
                file.write_all(&bytes)?;
                file.sync_all()?;
            }
            Err(error) => return Err(Error::Io(error)),
        }
        Ok(destination)
    }
}

fn safe_directory(path: &Path, parent: &Path) -> Result<PathBuf> {
    fs::create_dir_all(path)?;
    let resolved = fs::canonicalize(path)?;
    if !resolved.starts_with(parent) || resolved == parent || resolved != path {
        return Err(Error::Integrity(
            "attachment cache directory leaves its data root".into(),
        ));
    }
    Ok(resolved)
}
