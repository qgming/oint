use base64::{Engine as _, engine::general_purpose::STANDARD};
use oint_core::{MAX_READ_BYTES, Workbench};

const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
pub(crate) const MAX_ICON_INPUT: usize = MAX_IMAGE_BYTES.div_ceil(3) * 4 + 64;

fn image_type(bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return Err("项目图片不能为空或超过 10 MiB".into());
    }
    let mime = if bytes.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) {
        "image/png"
    } else if bytes.starts_with(&[255, 216, 255]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        "image/gif"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else {
        return Err("项目图片仅支持 PNG、JPEG、GIF 或 WebP".into());
    };
    let dimensions = imagesize::blob_size(bytes).map_err(|_| "项目图片格式无效或数据不完整")?;
    if dimensions.width == 0
        || dimensions.height == 0
        || dimensions.width > 1024
        || dimensions.height > 1024
    {
        return Err("项目图片尺寸必须在 1024 × 1024 像素以内".into());
    }
    Ok(mime)
}

pub(crate) fn save(store: &Workbench, project: &str, icon: &str) -> Result<String, String> {
    if !icon.starts_with("data:") {
        return Ok(icon.into());
    }
    if icon.len() > MAX_ICON_INPUT {
        return Err("项目图片超过大小限制".into());
    }
    store
        .project_path(project)
        .map_err(|error| error.to_string())?;
    let (header, encoded) = icon.split_once(',').ok_or("项目图片数据无效")?;
    if !matches!(
        header,
        "data:image/png;base64"
            | "data:image/jpeg;base64"
            | "data:image/gif;base64"
            | "data:image/webp;base64"
    ) {
        return Err("项目图片格式不受支持".into());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| "项目图片编码无效")?;
    let mime = image_type(&bytes)?;
    if header != format!("data:{mime};base64") {
        return Err("项目图片类型与内容不匹配".into());
    }
    store
        .put_blob(&bytes)
        .map(|hash| format!("image:{hash}"))
        .map_err(|error| error.to_string())
}

pub(crate) fn source(store: &Workbench, icon: &str) -> Result<crate::files::VerifiedImage, String> {
    let hash = icon.strip_prefix("image:").ok_or("项目图片引用无效")?;
    let mut bytes = Vec::new();
    while bytes.len() < MAX_IMAGE_BYTES + 1 {
        let length = (MAX_IMAGE_BYTES + 1 - bytes.len()).min(MAX_READ_BYTES);
        let chunk = store
            .read_blob(hash, bytes.len() as u64, length)
            .map_err(|error| error.to_string())?;
        let reached_end = chunk.len() < length;
        bytes.extend_from_slice(&chunk);
        if reached_end {
            break;
        }
    }
    let mime = image_type(&bytes)?;
    Ok(crate::files::VerifiedImage::from_verified_bytes(
        bytes, mime,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock")
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "oint-project-image-test-{}-{nonce}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("create temporary directory");
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn saved_project_image_can_be_read_back_from_bounded_blob_chunks() {
        let directory = TempDir::new();
        let project_path = directory.0.join("project");
        fs::create_dir_all(&project_path).expect("create project directory");
        let store = Workbench::open(directory.0.join("workbench")).expect("open workbench");
        let project = store
            .add_project(
                project_path.to_str().expect("project path is UTF-8"),
                "Project",
            )
            .expect("add project");
        let png = STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZV8AAAAASUVORK5CYII=")
            .expect("decode fixture image");
        let data_url = format!("data:image/png;base64,{}", STANDARD.encode(&png));
        let icon = save(&store, &project.id, &data_url).expect("save project image");

        assert!(icon.starts_with("image:"));
        let image = source(&store, &icon).expect("read saved project image");
        assert_eq!(image.mime, "image/png");
        assert_eq!(image.bytes(), png);
    }

    #[test]
    fn validates_raster_image_format_dimensions_and_size() {
        let png = STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZV8AAAAASUVORK5CYII=")
            .unwrap();
        assert_eq!(image_type(&png).unwrap(), "image/png");
        assert!(image_type(&[]).is_err());
        let mut max_size_image = vec![0; MAX_IMAGE_BYTES];
        max_size_image[..png.len()].copy_from_slice(&png);
        assert_eq!(image_type(&max_size_image).unwrap(), "image/png");
        assert!(image_type(&vec![0; MAX_IMAGE_BYTES + 1]).is_err());
        assert!(image_type(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>").is_err());
        let mut oversized = png.clone();
        oversized[16..20].copy_from_slice(&1025_u32.to_be_bytes());
        assert!(image_type(&oversized).is_err());
        let mut empty = png;
        empty[20..24].copy_from_slice(&0_u32.to_be_bytes());
        assert!(image_type(&empty).is_err());
    }
}
