use std::{
    fs,
    path::{Component, Path, PathBuf},
};

const MAX_SKILL_BYTES: u64 = 16 * 1024 * 1024;
const MAX_SKILL_FILES: usize = 256;
const MAX_DESCRIPTION_CHARS: usize = 1024;
const MAX_BODY_CHARS: usize = 128 * 1024;

const BUILTINS: &[BuiltinSkill] = &[
    BuiltinSkill {
        id: "grilling",
        root: include_str!("../../../../assets/skills/grilling/SKILL.md"),
        companion: &[(
            "agents/openai.yaml",
            include_str!("../../../../assets/skills/grilling/agents/openai.yaml"),
        )],
    },
    BuiltinSkill {
        id: "domain-modeling",
        root: include_str!("../../../../assets/skills/domain-modeling/SKILL.md"),
        companion: &[
            (
                "ADR-FORMAT.md",
                include_str!("../../../../assets/skills/domain-modeling/ADR-FORMAT.md"),
            ),
            (
                "GLOSSARY-FORMAT.md",
                include_str!("../../../../assets/skills/domain-modeling/GLOSSARY-FORMAT.md"),
            ),
            (
                "agents/openai.yaml",
                include_str!("../../../../assets/skills/domain-modeling/agents/openai.yaml"),
            ),
        ],
    },
];

struct BuiltinSkill {
    id: &'static str,
    root: &'static str,
    companion: &'static [(&'static str, &'static str)],
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct Metadata {
    builtin: bool,
    enabled: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SkillSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub builtin: bool,
    pub enabled: bool,
    pub files: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SkillDocument {
    pub skill: SkillSummary,
    pub path: String,
    pub content: String,
}

#[derive(Clone, Debug)]
pub(crate) struct SkillLibrary {
    root: PathBuf,
}

impl SkillLibrary {
    pub fn open(data_dir: impl AsRef<Path>) -> Result<Self, String> {
        let root = data_dir.as_ref().join("skills");
        fs::create_dir_all(&root).map_err(|error| format!("无法创建全局技能目录：{error}"))?;
        let library = Self { root };
        library.install_builtins()?;
        Ok(library)
    }

    pub fn list(&self) -> Result<Vec<SkillSummary>, String> {
        let mut skills = Vec::new();
        let entries =
            fs::read_dir(&self.root).map_err(|error| format!("无法读取全局技能目录：{error}"))?;
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    eprintln!("[oint-skills] skipping unreadable directory entry: {error}");
                    continue;
                }
            };
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(error) => {
                    eprintln!(
                        "[oint-skills] skipping unreadable entry {}: {error}",
                        entry.path().display()
                    );
                    continue;
                }
            };
            if !file_type.is_dir() || file_type.is_symlink() {
                continue;
            }
            let id = entry.file_name().to_string_lossy().into_owned();
            if !valid_id(&id) {
                continue;
            }
            match self.summary(&id) {
                Ok(skill) => skills.push(skill),
                Err(error) => eprintln!("[oint-skills] skipping invalid skill {id}: {error}"),
            }
        }
        skills.sort_by(|left, right| {
            right
                .builtin
                .cmp(&left.builtin)
                .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        });
        Ok(skills)
    }

    pub fn list_enabled(&self) -> Result<Vec<SkillSummary>, String> {
        Ok(self
            .list()?
            .into_iter()
            .filter(|skill| skill.enabled)
            .collect())
    }

    pub fn handle_tool(&self, input: &serde_json::Value) -> Result<String, String> {
        let action = input
            .get("action")
            .and_then(serde_json::Value::as_str)
            .ok_or("技能工具需要 action")?;
        let result = match action {
            "list" => {
                serde_json::json!({"skills": self.list()?.iter().map(summary_json).collect::<Vec<_>>() })
            }
            "read" => {
                let id = required_string(input, "id", 64)?;
                let path = optional_string(input, "path", 1024)?;
                let document = self.read_file(id, path)?;
                serde_json::json!({"skill":summary_json(&document.skill), "path":document.path, "content":document.content})
            }
            "create" => {
                let skill = self.create(
                    required_string(input, "name", 64)?,
                    required_string(input, "description", MAX_DESCRIPTION_CHARS)?,
                    required_string(input, "content", MAX_BODY_CHARS)?,
                )?;
                serde_json::json!({"skill":summary_json(&skill)})
            }
            "update" => {
                let skill = self.update(
                    required_string(input, "id", 64)?,
                    required_string(input, "name", 64)?,
                    required_string(input, "description", MAX_DESCRIPTION_CHARS)?,
                    required_string(input, "content", MAX_BODY_CHARS)?,
                )?;
                serde_json::json!({"skill":summary_json(&skill)})
            }
            "enable" | "disable" => {
                let skill =
                    self.set_enabled(required_string(input, "id", 64)?, action == "enable")?;
                serde_json::json!({"skill":summary_json(&skill)})
            }
            "delete" => {
                self.delete(required_string(input, "id", 64)?)?;
                serde_json::json!({"deleted":true})
            }
            _ => return Err(format!("未知技能操作：{action}")),
        };
        serde_json::to_string(&result).map_err(|error| format!("无法编码技能结果：{error}"))
    }

    pub fn copy_builtin(
        &self,
        id: &str,
        name: &str,
        description: &str,
        body: &str,
    ) -> Result<SkillSummary, String> {
        validate_metadata(name, description, body)?;
        let source_skill = self.summary(id)?;
        if !source_skill.builtin {
            return Err("只能复制内置技能".into());
        }
        let next_id = make_id(name)?;
        let destination = self.root.join(&next_id);
        if destination.exists() {
            return Err(format!("技能「{name}」已存在"));
        }
        fs::create_dir(&destination).map_err(|error| format!("无法创建技能副本：{error}"))?;
        let result = (|| {
            for relative in source_skill
                .files
                .iter()
                .filter(|path| path.as_str() != "SKILL.md")
            {
                let source = self.root.join(&source_skill.id).join(relative);
                let target = destination.join(relative);
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|error| format!("无法创建技能资源目录：{error}"))?;
                }
                fs::copy(source, target).map_err(|error| format!("无法复制技能资源：{error}"))?;
            }
            write_skill_file(&destination.join("SKILL.md"), name, description, body)?;
            write_metadata(
                &destination,
                &Metadata {
                    builtin: false,
                    enabled: true,
                },
            )?;
            self.summary(&next_id)
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&destination);
        }
        result
    }

    pub fn read(&self, name_or_id: &str) -> Result<SkillDocument, String> {
        let skill = self.resolve(name_or_id)?;
        self.read_file(&skill.id, None)
    }

    pub fn read_file(&self, id: &str, path: Option<&str>) -> Result<SkillDocument, String> {
        let skill = self.summary(id)?;
        let relative = path.unwrap_or("SKILL.md");
        validate_relative_path(relative)?;
        let target = self.root.join(&skill.id).join(relative);
        let root = self
            .root
            .join(&skill.id)
            .canonicalize()
            .map_err(|error| format!("无法解析技能目录：{error}"))?;
        let canonical = target
            .canonicalize()
            .map_err(|error| format!("无法读取技能文件 {relative}：{error}"))?;
        if !canonical.starts_with(&root) || !canonical.is_file() {
            return Err("技能文件路径无效".into());
        }
        let bytes = fs::read(&canonical).map_err(|error| format!("无法读取技能文件：{error}"))?;
        if bytes.len() as u64 > MAX_SKILL_BYTES {
            return Err("技能文件超过 16 MiB 限制".into());
        }
        let raw = String::from_utf8(bytes).map_err(|_| "技能文件必须是 UTF-8 文本".to_owned())?;
        let content = if relative == "SKILL.md" {
            parse_frontmatter(&raw)
                .map(|(_, _, body)| body.trim_end_matches(['\r', '\n']).to_owned())?
        } else {
            raw
        };
        Ok(SkillDocument {
            skill,
            path: relative.to_owned(),
            content,
        })
    }

    pub fn create(
        &self,
        name: &str,
        description: &str,
        body: &str,
    ) -> Result<SkillSummary, String> {
        validate_metadata(name, description, body)?;
        let id = make_id(name)?;
        if self.root.join(&id).exists() {
            return Err(format!("技能「{name}」已存在"));
        }
        let directory = self.root.join(&id);
        fs::create_dir(&directory).map_err(|error| format!("无法创建技能目录：{error}"))?;
        let write_result = (|| {
            write_skill_file(&directory.join("SKILL.md"), name, description, body)?;
            write_metadata(
                &directory,
                &Metadata {
                    builtin: false,
                    enabled: true,
                },
            )?;
            self.summary(&id)
        })();
        if write_result.is_err() {
            let _ = fs::remove_dir_all(&directory);
        }
        write_result
    }

    pub fn update(
        &self,
        id: &str,
        name: &str,
        description: &str,
        body: &str,
    ) -> Result<SkillSummary, String> {
        validate_metadata(name, description, body)?;
        let current = self.summary(id)?;
        if current.builtin {
            return Err("内置技能不可直接编辑，请先创建副本".into());
        }
        let next_id = make_id(name)?;
        if next_id != current.id && self.root.join(&next_id).exists() {
            return Err(format!("技能「{name}」已存在"));
        }
        let directory = self.root.join(&current.id);
        let skill_path = directory.join("SKILL.md");
        let temporary = directory.join(".SKILL.md.tmp");
        if let Err(error) = write_skill_file(&temporary, name, description, body) {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
        let renamed = next_id != current.id;
        let destination = self.root.join(&next_id);
        if renamed && let Err(error) = fs::rename(&directory, &destination) {
            let _ = fs::remove_file(&temporary);
            return Err(format!("无法更新技能名称：{error}"));
        }
        let (temporary, skill_path) = if renamed {
            (
                destination.join(".SKILL.md.tmp"),
                destination.join("SKILL.md"),
            )
        } else {
            (temporary, skill_path)
        };
        if let Err(error) = replace_file(&temporary, &skill_path) {
            let _ = fs::remove_file(&temporary);
            if renamed && let Err(rollback) = fs::rename(&destination, &directory) {
                return Err(format!(
                    "无法保存技能：{error}；无法恢复技能目录名称：{rollback}"
                ));
            }
            return Err(format!("无法保存技能：{error}"));
        }
        // The document was round-trip validated before replacing SKILL.md.
        // Returning the prepared summary avoids a fallible read after commit.
        Ok(SkillSummary {
            id: next_id,
            name: name.into(),
            description: description.into(),
            ..current
        })
    }

    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<SkillSummary, String> {
        let skill = self.summary(id)?;
        write_metadata(
            &self.root.join(&skill.id),
            &Metadata {
                builtin: skill.builtin,
                enabled,
            },
        )?;
        self.summary(&skill.id)
    }

    pub fn delete(&self, id: &str) -> Result<bool, String> {
        if BUILTINS.iter().any(|skill| skill.id == id) {
            return Err("内置技能不可删除".into());
        }
        let directory = self.skill_directory(id)?;
        match read_metadata(&directory) {
            Ok(metadata) if metadata.builtin => return Err("内置技能不可删除".into()),
            Ok(_) => {}
            Err(error) => {
                eprintln!("[oint-skills] removing user skill {id} with invalid metadata: {error}")
            }
        }
        fs::remove_dir_all(directory).map_err(|error| format!("无法删除技能：{error}"))?;
        Ok(true)
    }

    pub fn import(&self, source: &Path) -> Result<SkillSummary, String> {
        let source = source
            .canonicalize()
            .map_err(|error| format!("无法打开技能目录：{error}"))?;
        if !source.is_dir() {
            return Err("请选择包含 SKILL.md 的技能目录".into());
        }
        let source_skill = source.join("SKILL.md");
        let source_metadata =
            fs::metadata(&source_skill).map_err(|error| format!("无法读取 SKILL.md：{error}"))?;
        if source_metadata.len() > MAX_SKILL_BYTES {
            return Err("技能 SKILL.md 超过 16 MiB 限制".into());
        }
        let raw = fs::read_to_string(&source_skill)
            .map_err(|error| format!("无法读取 SKILL.md：{error}"))?;
        let (name, description, body) = parse_frontmatter(&raw)?;
        validate_metadata(&name, &description, body)?;
        let id = make_id(&name)?;
        if self.root.join(&id).exists() {
            return Err(format!("技能「{name}」已存在"));
        }
        let destination = self.root.join(&id);
        fs::create_dir(&destination).map_err(|error| format!("无法创建技能目录：{error}"))?;
        let result = copy_skill_directory(&source, &destination)
            .and_then(|_| {
                write_metadata(
                    &destination,
                    &Metadata {
                        builtin: false,
                        enabled: true,
                    },
                )
            })
            .and_then(|_| self.summary(&id));
        if result.is_err() {
            let _ = fs::remove_dir_all(&destination);
        }
        result
    }

    fn install_builtins(&self) -> Result<(), String> {
        for builtin in BUILTINS {
            let directory = self.root.join(builtin.id);
            if directory.exists() {
                let metadata = read_metadata(&directory)?;
                if metadata.builtin {
                    continue;
                }
                return Err(format!("技能目录 {} 与内置技能 ID 冲突", builtin.id));
            }
            fs::create_dir(&directory).map_err(|error| format!("无法安装内置技能：{error}"))?;
            let installed = (|| {
                fs::write(directory.join("SKILL.md"), builtin.root)
                    .map_err(|error| format!("无法安装内置技能正文：{error}"))?;
                for (path, content) in builtin.companion {
                    let path = directory.join(path);
                    if let Some(parent) = path.parent() {
                        fs::create_dir_all(parent)
                            .map_err(|error| format!("无法安装技能资源：{error}"))?;
                    }
                    fs::write(path, content)
                        .map_err(|error| format!("无法安装技能资源：{error}"))?;
                }
                write_metadata(
                    &directory,
                    &Metadata {
                        builtin: true,
                        enabled: true,
                    },
                )?;
                Ok::<(), String>(())
            })();
            if let Err(error) = installed {
                let _ = fs::remove_dir_all(&directory);
                return Err(error);
            }
        }
        Ok(())
    }

    fn resolve(&self, name_or_id: &str) -> Result<SkillSummary, String> {
        if valid_id(name_or_id) && self.root.join(name_or_id).is_dir() {
            return self.summary(name_or_id);
        }
        self.list()?
            .into_iter()
            .find(|skill| skill.name.eq_ignore_ascii_case(name_or_id))
            .ok_or_else(|| format!("找不到技能「{name_or_id}」"))
    }

    fn skill_directory(&self, id: &str) -> Result<PathBuf, String> {
        if !valid_id(id) {
            return Err("技能 ID 无效".into());
        }
        let directory = self.root.join(id);
        let metadata = fs::symlink_metadata(&directory)
            .map_err(|error| format!("无法读取技能目录「{id}」：{error}"))?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("技能目录路径无效".into());
        }
        let library_root = self
            .root
            .canonicalize()
            .map_err(|error| format!("无法定位技能库：{error}"))?;
        let directory = directory
            .canonicalize()
            .map_err(|error| format!("无法解析技能目录：{error}"))?;
        if directory == library_root || !directory.starts_with(&library_root) {
            return Err("技能目录路径无效".into());
        }
        Ok(directory)
    }

    fn summary(&self, id: &str) -> Result<SkillSummary, String> {
        let directory = self.skill_directory(id)?;
        let skill_path = directory.join("SKILL.md");
        let skill_metadata = fs::metadata(&skill_path)
            .map_err(|error| format!("无法读取技能「{id}」的 SKILL.md：{error}"))?;
        if skill_metadata.len() > MAX_SKILL_BYTES {
            return Err("技能 SKILL.md 超过 16 MiB 限制".into());
        }
        let raw = fs::read_to_string(skill_path)
            .map_err(|error| format!("无法读取技能「{id}」的 SKILL.md：{error}"))?;
        let (name, description, body) = parse_frontmatter(&raw)?;
        validate_metadata(&name, &description, body)?;
        let metadata = read_metadata(&directory)?;
        let mut files = Vec::new();
        collect_files(&directory, &directory, &mut files)?;
        files.sort();
        Ok(SkillSummary {
            id: id.into(),
            name,
            description,
            builtin: metadata.builtin,
            enabled: metadata.enabled,
            files,
        })
    }
}

fn summary_json(skill: &SkillSummary) -> serde_json::Value {
    serde_json::json!({"id":skill.id, "name":skill.name, "description":skill.description, "builtin":skill.builtin, "enabled":skill.enabled, "files":skill.files})
}

fn required_string<'a>(
    input: &'a serde_json::Value,
    key: &str,
    max: usize,
) -> Result<&'a str, String> {
    let value = input
        .get(key)
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| format!("缺少技能字段 {key}"))?;
    if value.is_empty()
        || value.len() > max
        || value.chars().any(char::is_control) && key != "content"
    {
        return Err(format!("技能字段 {key} 无效"));
    }
    Ok(value)
}

fn optional_string<'a>(
    input: &'a serde_json::Value,
    key: &str,
    max: usize,
) -> Result<Option<&'a str>, String> {
    match input.get(key) {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(value) => {
            let value = value
                .as_str()
                .ok_or_else(|| format!("技能字段 {key} 无效"))?;
            if value.len() > max {
                return Err(format!("技能字段 {key} 超过长度限制"));
            }
            Ok(Some(value))
        }
    }
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        && value.as_bytes()[0].is_ascii_alphanumeric()
}

fn make_id(name: &str) -> Result<String, String> {
    let id = name.trim().to_ascii_lowercase().replace(['_', ' '], "-");
    if !valid_id(&id) {
        return Err("技能名称只能包含小写字母、数字和连字符".into());
    }
    Ok(id)
}

fn validate_metadata(name: &str, description: &str, body: &str) -> Result<(), String> {
    let body = body.trim();
    if make_id(name)? != name {
        return Err("技能名称必须是小写字母、数字和连字符组成的名称".into());
    }
    if name.len() > 64
        || description.trim().is_empty()
        || description.chars().count() > MAX_DESCRIPTION_CHARS
    {
        return Err("技能简介为空或超过 1024 个字符".into());
    }
    if body.is_empty() || body.chars().count() > MAX_BODY_CHARS {
        return Err("技能正文为空或超过 128 KiB".into());
    }
    if body.starts_with("---\n") || body.starts_with("---\r\n") {
        return Err("技能正文中不能包含 frontmatter，请将名称和简介分别填写".into());
    }
    Ok(())
}

fn write_skill_file(path: &Path, name: &str, description: &str, body: &str) -> Result<(), String> {
    let body = body.trim();
    validate_metadata(name, description, body)?;
    // JSON string escaping is a subset of YAML's double-quoted scalar format.
    let encoded_description =
        serde_json::to_string(description).map_err(|error| format!("无法编码技能简介：{error}"))?;
    let content = format!("---\nname: {name}\ndescription: {encoded_description}\n---\n\n{body}\n");
    let (saved_name, saved_description, saved_body) = parse_frontmatter(&content)?;
    validate_metadata(&saved_name, &saved_description, saved_body)?;
    if saved_name != name || saved_description != description || saved_body != body {
        return Err("技能内容无法完整保存".into());
    }
    fs::write(path, content).map_err(|error| format!("无法保存 SKILL.md：{error}"))
}

fn parse_frontmatter(raw: &str) -> Result<(String, String, &str), String> {
    let normalized = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let rest = normalized
        .strip_prefix("---\n")
        .or_else(|| normalized.strip_prefix("---\r\n"))
        .ok_or("SKILL.md 缺少 YAML frontmatter")?;
    let mut offset = 0;
    let mut name = None;
    let mut description = None;
    for line in rest.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed == "---" {
            let body = &rest[offset + line.len()..];
            return Ok((
                name.ok_or("SKILL.md 缺少 name")?,
                description.ok_or("SKILL.md 缺少 description")?,
                body.trim_start_matches(['\r', '\n'])
                    .trim_end_matches(['\r', '\n']),
            ));
        }
        if let Some((key, value)) = trimmed.split_once(':') {
            let value = value.trim();
            match key.trim() {
                "name" => name = Some(unquote(value)?),
                "description" => description = Some(unquote(value)?),
                _ => {}
            }
        }
        offset += line.len();
    }
    Err("SKILL.md 的 YAML frontmatter 未结束".into())
}

fn unquote(value: &str) -> Result<String, String> {
    if value.len() >= 2 && value.starts_with('"') && value.ends_with('"') {
        serde_json::from_str(value).map_err(|error| format!("技能 frontmatter 字符串无效：{error}"))
    } else if value.len() >= 2 && value.starts_with('\'') && value.ends_with('\'') {
        Ok(value[1..value.len() - 1].replace("''", "'"))
    } else {
        Ok(value.to_owned())
    }
}

fn read_metadata(directory: &Path) -> Result<Metadata, String> {
    let path = directory.join(".oint-skill.json");
    match fs::read(path) {
        Ok(contents) => {
            serde_json::from_slice(&contents).map_err(|error| format!("技能元数据无效：{error}"))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Metadata {
            builtin: false,
            enabled: true,
        }),
        Err(error) => Err(format!("无法读取技能元数据：{error}")),
    }
}

fn write_metadata(directory: &Path, metadata: &Metadata) -> Result<(), String> {
    let content = serde_json::to_vec_pretty(metadata).map_err(|error| error.to_string())?;
    let temporary = directory.join(".oint-skill.json.tmp");
    fs::write(&temporary, content).map_err(|error| format!("无法保存技能设置：{error}"))?;
    replace_file(&temporary, &directory.join(".oint-skill.json"))
        .map_err(|error| format!("无法保存技能设置：{error}"))
}

fn replace_file(source: &Path, destination: &Path) -> Result<(), std::io::Error> {
    let backup = destination.with_extension("oint-skill.bak");
    let had_destination = destination.exists();
    if had_destination {
        let _ = fs::remove_file(&backup);
        fs::rename(destination, &backup)?;
    }
    match fs::rename(source, destination) {
        Ok(()) => {
            if had_destination {
                let _ = fs::remove_file(backup);
            }
            Ok(())
        }
        Err(error) => {
            let _ = fs::remove_file(destination);
            if had_destination {
                let _ = fs::rename(&backup, destination);
            }
            Err(error)
        }
    }
}

fn validate_relative_path(path: &str) -> Result<(), String> {
    let candidate = Path::new(path);
    if path.is_empty()
        || candidate
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
        || path == ".oint-skill.json"
        || path == ".oint-skill.json.tmp"
    {
        return Err("技能文件路径无效".into());
    }
    Ok(())
}

fn collect_files(root: &Path, directory: &Path, output: &mut Vec<String>) -> Result<(), String> {
    let entries = fs::read_dir(directory).map_err(|error| format!("无法枚举技能资源：{error}"))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("无法枚举技能资源：{error}"))?;
        let kind = entry
            .file_type()
            .map_err(|error| format!("无法读取技能资源类型：{error}"))?;
        let name = entry.file_name();
        if name == ".oint-skill.json" || name == ".oint-skill.json.tmp" {
            continue;
        }
        if kind.is_symlink() {
            return Err("技能目录不能包含符号链接".into());
        }
        if kind.is_dir() {
            collect_files(root, &entry.path(), output)?;
        } else if kind.is_file() {
            let entry_path = entry.path();
            let relative = entry_path
                .strip_prefix(root)
                .map_err(|_| "技能资源路径无效")?;
            output.push(relative.to_string_lossy().replace('\\', "/"));
        }
        if output.len() > MAX_SKILL_FILES {
            return Err("技能目录文件数量超过 256".into());
        }
    }
    Ok(())
}

fn copy_skill_directory(source: &Path, destination: &Path) -> Result<(), String> {
    let source = source
        .canonicalize()
        .map_err(|error| format!("无法解析技能源目录：{error}"))?;
    if !source.is_dir() {
        return Err("技能源目录无效".into());
    }
    let mut files = Vec::new();
    collect_files(&source, &source, &mut files)?;
    let mut total = 0_u64;
    for relative in files {
        let source_path = source.join(&relative);
        let metadata = fs::symlink_metadata(&source_path)
            .map_err(|error| format!("无法读取技能资源：{error}"))?;
        total = total.saturating_add(metadata.len());
        if total > MAX_SKILL_BYTES {
            return Err("技能目录总大小超过 16 MiB".into());
        }
        let destination_path = destination.join(&relative);
        if let Some(parent) = destination_path.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("无法复制技能资源：{error}"))?;
        }
        fs::copy(source_path, destination_path)
            .map_err(|error| format!("无法复制技能资源：{error}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            let path =
                std::env::temp_dir().join(format!("oint-skills-test-{}-{id}", std::process::id()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    static NEXT: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn builtins_are_installed_and_can_only_be_toggled() {
        let temp = TempDir::new();
        let library = SkillLibrary::open(&temp.0).unwrap();
        let skills = library.list().unwrap();
        assert_eq!(skills.iter().filter(|skill| skill.builtin).count(), 2);
        let domain = skills
            .iter()
            .find(|skill| skill.id == "domain-modeling")
            .unwrap();
        assert!(domain.files.contains(&"ADR-FORMAT.md".to_owned()));
        assert!(
            library
                .update("grilling", "grilling", "Changed", "changed")
                .is_err()
        );
        assert!(library.delete("grilling").is_err());
        assert!(!library.set_enabled("grilling", false).unwrap().enabled);
        assert_eq!(library.list_enabled().unwrap().len(), 1);
    }

    #[test]
    fn creates_updates_reads_and_deletes_user_skills() {
        let temp = TempDir::new();
        let library = SkillLibrary::open(&temp.0).unwrap();
        let skill = library
            .create("test-skill", "Test description", "Do the test.")
            .unwrap();
        assert_eq!(library.read("test-skill").unwrap().content, "Do the test.");
        assert_eq!(
            library
                .update(&skill.id, "renamed-skill", "New description", "New body.")
                .unwrap()
                .id,
            "renamed-skill"
        );
        assert!(library.delete("renamed-skill").unwrap());
        assert!(
            library
                .list()
                .unwrap()
                .iter()
                .all(|item| item.id != "renamed-skill")
        );
    }

    #[test]
    fn invalid_normalized_updates_leave_the_previous_file_unchanged() {
        let temp = TempDir::new();
        let library = SkillLibrary::open(&temp.0).unwrap();
        let skill = library
            .create("review", "Original description", "Original body.")
            .unwrap();
        let path = library.root.join(&skill.id).join("SKILL.md");
        let original = fs::read(&path).unwrap();
        for body in ["\n---\n# body", " \t\r\n---\r\n# body"] {
            assert!(
                library
                    .update(&skill.id, "review", "Changed", body)
                    .is_err()
            );
            assert_eq!(fs::read(&path).unwrap(), original);
            assert_eq!(library.read(&skill.id).unwrap().content, "Original body.");
            assert!(library.create("bad-body", "Invalid", body).is_err());
            assert!(!library.root.join("bad-body").exists());
        }
        library
            .update(&skill.id, "review", "Changed", " \n# Valid body\n ")
            .unwrap();
        assert_eq!(library.read(&skill.id).unwrap().content, "# Valid body");
    }

    #[test]
    fn descriptions_round_trip_without_accumulating_escapes() {
        let temp = TempDir::new();
        let library = SkillLibrary::open(&temp.0).unwrap();
        let skill = library.create("quoted", "Initial", "Body.").unwrap();
        for description in [
            "\"".repeat(600),
            "\\".repeat(600),
            "Review \"quoted\" paths: C:\\work\\repo\nNext line\twith a tab and \u{0001}"
                .to_owned(),
        ] {
            for _ in 0..3 {
                let updated = library
                    .update(&skill.id, "quoted", &description, "Body.")
                    .unwrap();
                assert_eq!(updated.description, description);
                assert_eq!(
                    library.read(&skill.id).unwrap().skill.description,
                    description
                );
            }
        }
    }

    #[test]
    fn frontmatter_preserves_plain_and_single_quoted_descriptions() {
        for (scalar, expected) in [
            (
                "Review C:\\work\\repo and \"quotes\"",
                "Review C:\\work\\repo and \"quotes\"",
            ),
            ("'Review C:\\work\\repo'", "Review C:\\work\\repo"),
            ("'Review the user''s plan'", "Review the user's plan"),
        ] {
            let raw = format!("---\nname: 'review'\ndescription: {scalar}\n---\n\nBody.\n");
            let (name, description, body) = parse_frontmatter(&raw).unwrap();
            assert_eq!(name, "review");
            assert_eq!(description, expected);
            assert_eq!(body, "Body.");
        }
    }

    #[test]
    fn replacement_failure_preserves_the_document_and_rolls_back_a_rename() {
        let temp = TempDir::new();
        let library = SkillLibrary::open(&temp.0).unwrap();
        let skill = library
            .create("review", "Original", "Original body.")
            .unwrap();
        let directory = library.root.join(&skill.id);
        let path = directory.join("SKILL.md");
        let original = fs::read(&path).unwrap();
        // A directory at the reserved backup path makes replacement fail on
        // Windows and Unix without relying on file permissions or races.
        fs::create_dir(path.with_extension("oint-skill.bak")).unwrap();
        for name in ["review", "renamed-review"] {
            assert!(
                library
                    .update(&skill.id, name, "Changed", "Changed body.")
                    .is_err()
            );
            assert_eq!(fs::read(&path).unwrap(), original);
            assert!(!directory.join(".SKILL.md.tmp").exists());
            assert!(!library.root.join("renamed-review").exists());
            assert_eq!(library.read(&skill.id).unwrap().content, "Original body.");
        }
    }

    #[test]
    fn corrupt_user_skills_do_not_block_discovery_and_can_be_deleted() {
        let temp = TempDir::new();
        let library = SkillLibrary::open(&temp.0).unwrap();
        library.create("healthy", "Valid", "Body.").unwrap();
        library.create("disabled", "Hidden", "Body.").unwrap();
        library.set_enabled("disabled", false).unwrap();
        for (id, file, contents) in [
            ("bad-body", "SKILL.md", "missing frontmatter"),
            ("bad-metadata", ".oint-skill.json", "invalid JSON"),
        ] {
            library.create(id, "Will be damaged", "Body.").unwrap();
            fs::write(library.root.join(id).join(file), contents).unwrap();
        }
        assert_eq!(library.list().unwrap().len(), 4);
        let reopened = SkillLibrary::open(&temp.0).unwrap();
        let enabled = reopened.list_enabled().unwrap();
        assert_eq!(enabled.len(), 3);
        assert!(enabled.iter().any(|skill| skill.id == "healthy"));
        assert!(enabled.iter().any(|skill| skill.id == "grilling"));
        assert!(enabled.iter().any(|skill| skill.id == "domain-modeling"));
        assert!(
            reopened
                .handle_tool(&serde_json::json!({"action":"list"}))
                .is_ok()
        );
        assert!(reopened.delete("bad-body").unwrap());
        assert!(reopened.delete("bad-metadata").unwrap());
        assert!(reopened.delete("../outside").is_err());
        assert!(!reopened.root.join("bad-body").exists());
        assert!(!reopened.root.join("bad-metadata").exists());
        // Built-in IDs stay protected even if their metadata is damaged.
        fs::write(
            reopened.root.join("grilling/.oint-skill.json"),
            "invalid JSON",
        )
        .unwrap();
        assert!(reopened.delete("grilling").is_err());
        assert!(reopened.root.join("grilling/SKILL.md").exists());
    }

    #[test]
    fn imports_companion_files_and_rejects_path_escape() {
        let temp = TempDir::new();
        let source = temp.0.join("source");
        fs::create_dir_all(source.join("references")).unwrap();
        fs::write(
            source.join("SKILL.md"),
            "---\nname: imported-skill\ndescription: Imported\n---\n\nBody",
        )
        .unwrap();
        fs::write(source.join("references/guide.md"), "Guide").unwrap();
        let library = SkillLibrary::open(temp.0.join("data")).unwrap();
        let imported = library.import(&source).unwrap();
        assert!(imported.files.contains(&"references/guide.md".into()));
        assert_eq!(
            library
                .read_file(&imported.id, Some("references/guide.md"))
                .unwrap()
                .content,
            "Guide"
        );
        assert!(library.read_file(&imported.id, Some("../outside")).is_err());
    }
}
