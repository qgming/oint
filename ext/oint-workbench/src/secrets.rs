const PROVIDERS: [&str; 3] = ["tavily", "bocha", "deepseek"];

fn target(provider: &str) -> Result<Vec<u16>, String> {
    if !PROVIDERS.contains(&provider) {
        return Err("不支持的网络搜索服务".into());
    }
    Ok(format!("Oint:Search:{provider}")
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect())
}

#[cfg(windows)]
pub fn configured(provider: &str) -> Result<bool, String> {
    read(provider).map(|credential| credential.is_some())
}

#[cfg(not(windows))]
pub fn configured(provider: &str) -> Result<bool, String> {
    let _ = target(provider)?;
    Err("网络搜索密钥存储仅支持 Windows 凭据管理器".into())
}

#[cfg(windows)]
pub fn load(provider: &str) -> Result<Option<String>, String> {
    read(provider)
}

#[cfg(not(windows))]
pub fn load(provider: &str) -> Result<Option<String>, String> {
    let _ = target(provider)?;
    Err("网络搜索密钥存储仅支持 Windows 凭据管理器".into())
}

#[cfg(windows)]
pub fn save(provider: &str, value: &str) -> Result<bool, String> {
    use windows_sys::Win32::{
        Foundation::GetLastError,
        Security::Credentials::{
            CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredWriteW,
        },
    };

    let mut target = target(provider)?;
    let value = value.trim();
    if value.is_empty() || value.len() > 2560 || value.chars().any(char::is_control) {
        return Err("API Key 为空、过长或包含控制字符".into());
    }
    let mut blob = value.as_bytes().to_vec();
    let mut credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_mut_ptr(),
        CredentialBlobSize: blob.len() as u32,
        CredentialBlob: blob.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    let succeeded = unsafe { CredWriteW(&mut credential, 0) } != 0;
    blob.fill(0);
    if succeeded {
        Ok(true)
    } else {
        let _ = unsafe { GetLastError() };
        Err("无法保存 API Key 到 Windows 凭据管理器".into())
    }
}

#[cfg(not(windows))]
pub fn save(provider: &str, _value: &str) -> Result<bool, String> {
    let _ = target(provider)?;
    Err("网络搜索密钥存储仅支持 Windows 凭据管理器".into())
}

#[cfg(windows)]
pub fn remove(provider: &str) -> Result<bool, String> {
    use windows_sys::Win32::{
        Foundation::{ERROR_NOT_FOUND, GetLastError},
        Security::Credentials::{CRED_TYPE_GENERIC, CredDeleteW},
    };

    let target = target(provider)?;
    if unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) } != 0 {
        return Ok(true);
    }
    if unsafe { GetLastError() } == ERROR_NOT_FOUND {
        Ok(true)
    } else {
        Err("无法从 Windows 凭据管理器删除 API Key".into())
    }
}

#[cfg(not(windows))]
pub fn remove(provider: &str) -> Result<bool, String> {
    let _ = target(provider)?;
    Err("网络搜索密钥存储仅支持 Windows 凭据管理器".into())
}

#[cfg(windows)]
fn read(provider: &str) -> Result<Option<String>, String> {
    use std::slice;
    use windows_sys::Win32::{
        Foundation::{ERROR_NOT_FOUND, GetLastError},
        Security::Credentials::{CRED_TYPE_GENERIC, CREDENTIALW, CredFree, CredReadW},
    };

    let target = target(provider)?;
    let mut credential = std::ptr::null_mut::<CREDENTIALW>();
    if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) } == 0 {
        return if unsafe { GetLastError() } == ERROR_NOT_FOUND {
            Ok(None)
        } else {
            Err("无法从 Windows 凭据管理器读取 API Key".into())
        };
    }
    let credential_ref = unsafe { &*credential };
    if credential_ref.CredentialBlobSize > 2560 {
        unsafe { CredFree(credential.cast()) };
        return Err("保存的 API Key 超过 Windows 凭据管理器限制".into());
    }
    if credential_ref.CredentialBlobSize == 0 {
        unsafe { CredFree(credential.cast()) };
        return Ok(None);
    }
    if credential_ref.CredentialBlob.is_null() {
        unsafe { CredFree(credential.cast()) };
        return Err("保存的 API Key 数据无效".into());
    }
    let bytes = unsafe {
        slice::from_raw_parts(
            credential_ref.CredentialBlob,
            credential_ref.CredentialBlobSize as usize,
        )
    };
    let value = std::str::from_utf8(bytes)
        .map(str::to_owned)
        .map_err(|_| "保存的 API Key 不是有效 UTF-8".to_owned());
    unsafe { CredFree(credential.cast()) };
    value.map(|value| (!value.is_empty()).then_some(value))
}

#[cfg(test)]
mod tests {
    use super::target;

    #[test]
    fn only_allowlisted_provider_names_have_credential_targets() {
        assert!(target("tavily").is_ok());
        assert!(target("bocha").is_ok());
        assert!(target("deepseek").is_ok());
        assert!(target("custom").is_err());
    }
}
