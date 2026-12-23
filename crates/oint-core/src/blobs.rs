use super::*;

impl Workbench {
    /// Writes bytes to a temporary file, fsyncs, atomically installs the hash
    /// path, then records the object. A database row is never created first.
    pub fn put_blob(&self, bytes: &[u8]) -> Result<String> {
        if bytes.len() > MAX_BLOB_BYTES {
            return Err(Error::LimitExceeded(format!(
                "blob is larger than {MAX_BLOB_BYTES} bytes"
            )));
        }
        let hash = digest_hex(bytes);
        let destination = blob_path(&self.inner.blob_dir, &hash)?;
        if destination.exists() {
            let metadata = fs::metadata(&destination)?;
            if metadata.len() != bytes.len() as u64 {
                return Err(Error::Integrity(format!("blob hash collision at {hash}")));
            }
        } else {
            let temporary = self
                .inner
                .blob_dir
                .join(format!(".{hash}.{}.tmp", new_id()));
            let write_result = (|| -> io::Result<()> {
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&temporary)?;
                file.write_all(bytes)?;
                file.sync_all()?;
                match fs::rename(&temporary, &destination) {
                    Ok(()) => Ok(()),
                    Err(error) if destination.exists() => {
                        let _ = fs::remove_file(&temporary);
                        if fs::metadata(&destination)?.len() == bytes.len() as u64 {
                            Ok(())
                        } else {
                            Err(error)
                        }
                    }
                    Err(error) => Err(error),
                }
            })();
            if write_result.is_err() {
                let _ = fs::remove_file(&temporary);
            }
            write_result?;
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(size) = transaction
            .query_row("SELECT size FROM blobs WHERE hash = ?1", [&hash], |row| {
                row.get::<_, i64>(0)
            })
            .optional()?
        {
            if size != bytes.len() as i64 {
                return Err(Error::Integrity(format!("blob size collision at {hash}")));
            }
            transaction.commit()?;
            return Ok(hash);
        }
        transaction.execute(
            "INSERT INTO blobs(hash, size, created_at) VALUES (?1, ?2, ?3)",
            params![hash, bytes.len() as i64, now_millis()],
        )?;
        bump_revision(&transaction)?;
        transaction.commit()?;
        Ok(hash)
    }

    pub fn read_blob(&self, hash: &str, offset: u64, length: usize) -> Result<Vec<u8>> {
        validate_hash(hash)?;
        validate_read_range(offset, length)?;
        let path = blob_path(&self.inner.blob_dir, hash)?;
        let metadata = fs::metadata(&path).map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                Error::BlobMissing(hash.to_owned())
            } else {
                Error::Io(error)
            }
        })?;
        if metadata.len() > MAX_BLOB_BYTES as u64 {
            return Err(Error::Integrity(format!(
                "blob {hash} exceeds configured size"
            )));
        }
        let mut file = File::open(path)?;
        if offset >= metadata.len() || length == 0 {
            return Ok(Vec::new());
        }
        file.seek(SeekFrom::Start(offset))?;
        let to_read = length.min((metadata.len() - offset) as usize);
        let mut output = vec![0; to_read];
        file.read_exact(&mut output)?;
        Ok(output)
    }

}
