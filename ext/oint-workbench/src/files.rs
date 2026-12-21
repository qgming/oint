//! Bounded, read-only project browsing. A caller supplies a registered project
//! root, never an arbitrary UI-provided absolute path. No directory is scanned
//! until the person opens it; files are read only after an explicit selection.
use std::{
    fs::{self, File},
    io::Read,
    path::{Component, Path, PathBuf},
};

use nsh_core::{
    element::{JsHost, JsIn, JsOwned, JsValue, PropError, TsTypes},
    file_dialog::OpenDialog,
    image::ImageData,
    prelude::*,
};

const MAX_ENTRIES: usize = 500;
const MAX_PREVIEW: usize = 256 * 1024;

#[derive(Clone, Debug, JsObject)]
pub struct FileEntryView {
    pub name: String,
    pub path: String,
    pub directory: bool,
    pub link: bool,
    pub bytes: u64,
}

#[derive(Clone, Debug, JsObject)]
pub struct DirectoryPage {
    pub path: String,
    pub entries: Vec<FileEntryView>,
    pub truncated: bool,
}

#[derive(Clone, Debug, JsObject)]
pub struct FilePreview {
    pub path: String,
    pub text: String,
    pub bytes: u64,
    pub kind: String,
    pub truncated: bool,
}

#[derive(Clone)]
pub struct VerifiedImage {
    data: ImageData,
    pub(crate) mime: &'static str,
}

impl VerifiedImage {
    fn new(data: Vec<u8>, mime: &'static str) -> Self {
        Self {
            data: ImageData::new(data),
            mime,
        }
    }

    pub(crate) fn from_verified_bytes(data: Vec<u8>, mime: &'static str) -> Self {
        Self::new(data, mime)
    }

    #[cfg(test)]
    pub(crate) fn bytes(&self) -> &[u8] {
        self.data.bytes()
    }
}

impl JsValue for VerifiedImage {
    fn ts_type(_types: &mut TsTypes) -> String {
        "Blob".into()
    }

    fn from_js(value: JsIn<'_>) -> Result<Self, PropError> {
        Err(value.expected("a native image Blob"))
    }

    fn to_js<'a>(&self, host: &'a dyn JsHost) -> Result<JsOwned<'a>, PropError> {
        Ok(JsOwned::new(host, host.new_blob(&self.data, self.mime)?))
    }
}

pub async fn choose_directory() -> Result<Option<String>, String> {
    let answer = pick_paths(
        OpenDialog::folders()
            .title("打开项目 / Open project")
            .button_label("打开 / Open"),
    );
    Ok(answer
        .await?
        .and_then(|paths| paths.into_iter().next())
        .map(|path| path.to_string_lossy().into_owned()))
}

pub async fn open_folder(root: PathBuf) -> Result<bool, String> {
    let answer = open_path(root);
    answer.await?;
    Ok(true)
}

/// Opens a verified local image file in the system default image viewer.
pub async fn open_local_image(root: Option<PathBuf>, path: String) -> Result<bool, String> {
    let resolved = resolve_local_image_path(root, &path)?;
    // Verify it is indeed a supported image file before delegating to the OS shell.
    let _ = read_verified_image(&resolved)?;
    let answer = open_path(resolved);
    answer.await?;
    Ok(true)
}

fn resolve_local_image_path(root: Option<PathBuf>, path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.len() > 32_768 || trimmed.chars().any(char::is_control) {
        return Err("图片路径无效".into());
    }
    let normalized = trimmed
        .strip_prefix("file:///")
        .or_else(|| trimmed.strip_prefix("file://"))
        .unwrap_or(trimmed);
    let candidate = PathBuf::from(normalized);
    if candidate.is_absolute() {
        candidate
            .canonicalize()
            .map_err(|e| format!("无法找到图片文件: {e}"))
    } else if let Some(root) = root {
        resolve(&root, normalized)
    } else {
        Err("需要绝对路径或已关联项目才能读取图片".into())
    }
}

fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
    if relative.len() > 4096 || relative.contains('\0') {
        return Err("文件路径超过限制或包含无效字符".into());
    }
    let path = Path::new(relative);
    if path
        .components()
        .any(|part| !matches!(part, Component::Normal(_) | Component::CurDir))
    {
        return Err("只能浏览项目内的相对路径".into());
    }
    let root = root
        .canonicalize()
        .map_err(|e| format!("项目目录不可用: {e}"))?;
    let target = root
        .join(path)
        .canonicalize()
        .map_err(|e| format!("路径不可用: {e}"))?;
    if !target.starts_with(&root) {
        return Err("不能通过链接浏览项目目录之外的文件".into());
    }
    Ok(target)
}

fn child_path(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.into()
    } else {
        format!("{parent}/{name}")
    }
}

pub fn list_directory(root: PathBuf, relative: String) -> Result<DirectoryPage, String> {
    let target = resolve(&root, &relative)?;
    let reader = fs::read_dir(target).map_err(|e| format!("无法读取目录: {e}"))?;
    let mut entries = Vec::new();
    let mut truncated = false;
    for item in reader.take(MAX_ENTRIES + 1) {
        let item = item.map_err(|e| format!("无法读取目录项: {e}"))?;
        if entries.len() == MAX_ENTRIES {
            truncated = true;
            break;
        }
        let name = item.file_name().to_string_lossy().into_owned();
        let metadata =
            fs::symlink_metadata(item.path()).map_err(|e| format!("无法读取文件信息: {e}"))?;
        let link = metadata.file_type().is_symlink();
        entries.push(FileEntryView {
            path: child_path(&relative, &name),
            name,
            directory: metadata.is_dir(),
            link,
            bytes: metadata.len(),
        });
    }
    entries.sort_by(|a, b| {
        b.directory
            .cmp(&a.directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(DirectoryPage {
        path: relative,
        entries,
        truncated,
    })
}

pub fn read_file(root: PathBuf, relative: String) -> Result<FilePreview, String> {
    let target = resolve(&root, &relative)?;
    let file = File::open(target).map_err(|e| format!("无法打开文件: {e}"))?;
    let metadata = file
        .metadata()
        .map_err(|e| format!("无法读取文件信息: {e}"))?;
    if !metadata.is_file() {
        return Err("所选路径不是普通文件".into());
    }
    let mut data = Vec::with_capacity((metadata.len() as usize).min(MAX_PREVIEW + 1));
    file.take((MAX_PREVIEW + 1) as u64)
        .read_to_end(&mut data)
        .map_err(|e| format!("无法读取文件: {e}"))?;
    let truncated = data.len() > MAX_PREVIEW;
    data.truncate(MAX_PREVIEW);
    // A cut may land inside the last UTF-8 scalar, but invalid bytes elsewhere
    // must not be silently presented as valid source text.
    let text = if data.contains(&0) {
        None
    } else {
        match std::str::from_utf8(&data) {
            Ok(text) => Some(text),
            Err(error) if truncated && error.error_len().is_none() => {
                std::str::from_utf8(&data[..error.valid_up_to()]).ok()
            }
            Err(_) => None,
        }
    };
    Ok(FilePreview {
        path: relative,
        bytes: metadata.len(),
        kind: if text.is_some() { "text" } else { "binary" }.into(),
        text: text.unwrap_or("").trim_start_matches('\u{feff}').to_owned(),
        truncated,
    })
}

pub fn read_image(root: PathBuf, relative: String) -> Result<VerifiedImage, String> {
    let target = resolve(&root, &relative)?;
    read_verified_image(&target)
}

/// Reads an image from either a relative project path or any verified local absolute path.
/// Magic bytes, dimensions, and byte size are validated before creating a native Blob.
pub fn read_local_image(root: Option<PathBuf>, path: String) -> Result<VerifiedImage, String> {
    let resolved = resolve_local_image_path(root, &path)?;
    read_verified_image(&resolved)
}

fn read_verified_image(target: &Path) -> Result<VerifiedImage, String> {
    const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
    const MAX_IMAGE_PIXELS: usize = 100_000_000;
    let file = File::open(target).map_err(|e| format!("无法打开图片: {e}"))?;
    let metadata = file
        .metadata()
        .map_err(|e| format!("无法读取图片信息: {e}"))?;
    if !metadata.is_file() || metadata.len() > MAX_IMAGE_BYTES {
        return Err("图片不是普通文件或超过 20 MiB 预览限制".into());
    }
    let mut data = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|e| format!("无法读取图片: {e}"))?;
    if data.len() as u64 > MAX_IMAGE_BYTES {
        return Err("图片超过 20 MiB 预览限制".into());
    }
    let ext = target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" if data.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) => "image/png",
        "jpg" | "jpeg" if data.starts_with(&[255, 216, 255]) => "image/jpeg",
        "gif" if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") => "image/gif",
        "webp" if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") => "image/webp",
        "bmp" if data.starts_with(b"BM") => "image/bmp",
        "avif"
            if data.get(4..8) == Some(b"ftyp")
                && data.get(8..32).is_some_and(|bytes| {
                    bytes
                        .windows(4)
                        .any(|part| part == b"avif" || part == b"avis")
                }) =>
        {
            "image/avif"
        }
        _ => {
            if data.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) {
                "image/png"
            } else if data.starts_with(&[255, 216, 255]) {
                "image/jpeg"
            } else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
                "image/gif"
            } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
                "image/webp"
            } else if data.starts_with(b"BM") {
                "image/bmp"
            } else {
                return Err("不支持此图片格式，或文件内容与扩展名不匹配".into());
            }
        }
    };
    let dimensions = imagesize::blob_size(&data).map_err(|_| "图片格式无效或数据不完整")?;
    if dimensions.width == 0
        || dimensions.height == 0
        || dimensions
            .width
            .checked_mul(dimensions.height)
            .is_none_or(|pixels| pixels > MAX_IMAGE_PIXELS)
    {
        return Err("图片尺寸无效或超过 100 百万像素预览限制".into());
    }
    Ok(VerifiedImage::new(data, mime))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

            loop {
                let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
                let path =
                    std::env::temp_dir().join(format!("oint-files-{}-{id}", std::process::id()));
                match fs::create_dir(&path) {
                    Ok(()) => return Self(path),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(error) => panic!("failed to create test directory: {error}"),
                }
            }
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn browsing_is_scoped_sorted_and_read_only() {
        let temp = Temp::new();
        fs::create_dir(temp.0.join("src")).unwrap();
        fs::write(temp.0.join("README.md"), "# Hello\n你好").unwrap();
        let page = list_directory(temp.0.clone(), "".into()).unwrap();
        assert_eq!(page.entries.len(), 2);
        assert!(page.entries[0].directory);
        assert_eq!(page.entries[1].path, "README.md");
        let preview = read_file(temp.0.clone(), "README.md".into()).unwrap();
        assert_eq!(preview.text, "# Hello\n你好");
        assert!(!preview.truncated);
        assert!(read_file(temp.0.clone(), "../outside".into()).is_err());
        assert!(list_directory(temp.0.clone(), temp.0.to_string_lossy().into_owned()).is_err());
    }

    #[test]
    fn previews_and_directory_results_are_bounded() {
        let temp = Temp::new();
        let mut text = vec![b'a'; MAX_PREVIEW - 1];
        text.extend_from_slice("你好".as_bytes());
        fs::write(temp.0.join("large.txt"), text).unwrap();
        fs::write(temp.0.join("binary.bin"), [1, 0, 2]).unwrap();
        let preview = read_file(temp.0.clone(), "large.txt".into()).unwrap();
        assert!(preview.truncated);
        assert_eq!(preview.text.len(), MAX_PREVIEW - 1);
        assert_eq!(
            read_file(temp.0.clone(), "binary.bin".into()).unwrap().kind,
            "binary"
        );
        for index in 0..MAX_ENTRIES {
            fs::write(temp.0.join(format!("{index}.txt")), "").unwrap();
        }
        let page = list_directory(temp.0.clone(), "".into()).unwrap();
        assert!(page.truncated);
        assert_eq!(page.entries.len(), MAX_ENTRIES);
    }

    #[cfg(windows)]
    #[test]
    fn junction_cannot_escape_registered_project() {
        let temp = Temp::new();
        let root = temp.0.join("root");
        let outside = temp.0.join("outside");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("test.txt"), "outside").unwrap();
        // Tests never require symlink privilege; a junction is supported for
        // ordinary Windows users. Only these test-owned directories are used.
        let status = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(root.join("link"))
            .arg(&outside)
            .output()
            .unwrap();
        assert!(
            status.status.success(),
            "{}",
            String::from_utf8_lossy(&status.stderr)
        );
        assert!(read_file(root.clone(), "link/test.txt".into()).is_err());
        fs::remove_dir(root.join("link")).unwrap();
    }

    #[test]
    fn images_are_read_only_from_the_registered_project_and_verified() {
        let temp = Temp::new();
        fs::write(
            temp.0.join("pixel.png"),
            [
                137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0,
                1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248,
                207, 192, 240, 31, 0, 5, 0, 1, 255, 137, 153, 61, 29, 0, 0, 0, 0, 73, 69, 78, 68,
                174, 66, 96, 130,
            ],
        )
        .unwrap();
        fs::write(temp.0.join("fake.txt"), b"not an image").unwrap();
        fs::write(temp.0.join("fake.png"), b"not an image").unwrap();
        assert_eq!(
            read_image(temp.0.clone(), "pixel.png".into()).unwrap().mime,
            "image/png"
        );
        assert!(read_image(temp.0.clone(), "fake.png".into()).is_err());
        assert!(read_image(temp.0.clone(), "fake.txt".into()).is_err());
        assert!(read_image(temp.0.clone(), "../outside.png".into()).is_err());
        assert!(
            read_image(
                temp.0.clone(),
                temp.0.join("pixel.png").to_string_lossy().into_owned()
            )
            .is_err()
        );
        fs::create_dir(temp.0.join("folder.png")).unwrap();
        assert!(read_image(temp.0.clone(), "folder.png".into()).is_err());
    }

    #[test]
    fn local_images_are_resolved_relative_to_the_session_root_for_reading_and_opening() {
        let home = Temp::new();
        let path = home.0.join("pixel.png");
        fs::write(
            &path,
            [
                137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0,
                1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248,
                207, 192, 240, 31, 0, 5, 0, 1, 255, 137, 153, 61, 29, 0, 0, 0, 0, 73, 69, 78, 68,
                174, 66, 96, 130,
            ],
        )
        .unwrap();
        assert_eq!(
            read_local_image(Some(home.0.clone()), "pixel.png".into())
                .unwrap()
                .mime,
            "image/png"
        );
        assert_eq!(
            resolve_local_image_path(Some(home.0.clone()), "pixel.png").unwrap(),
            path.canonicalize().unwrap()
        );
        assert!(read_local_image(Some(home.0.clone()), "../outside.png".into()).is_err());
        assert!(resolve_local_image_path(Some(home.0.clone()), "../outside.png").is_err());
    }

    #[test]
    fn local_images_outside_project_are_verified_and_readable() {
        let project = Temp::new();
        let outside = Temp::new();
        let outside_png = outside.0.join("capture.png");
        fs::write(
            &outside_png,
            [
                137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0,
                1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248,
                207, 192, 240, 31, 0, 5, 0, 1, 255, 137, 153, 61, 29, 0, 0, 0, 0, 73, 69, 78, 68,
                174, 66, 96, 130,
            ],
        )
        .unwrap();
        let result = read_local_image(
            Some(project.0.clone()),
            outside_png.to_string_lossy().into_owned(),
        )
        .unwrap();
        assert_eq!(result.mime, "image/png");
        let fake_outside = outside.0.join("bad.png");
        fs::write(&fake_outside, b"plain text").unwrap();
        assert!(
            read_local_image(
                Some(project.0.clone()),
                fake_outside.to_string_lossy().into_owned(),
            )
            .is_err()
        );
    }

    #[test]
    fn images_over_the_byte_limit_are_rejected() {
        let temp = Temp::new();
        let mut image = vec![0; 20 * 1024 * 1024 + 1];
        image[..8].copy_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
        fs::write(temp.0.join("large.png"), image).unwrap();
        assert!(read_image(temp.0.clone(), "large.png".into()).is_err());
    }
}
