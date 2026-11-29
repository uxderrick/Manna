//! App-owned, content-addressed Bible and detection resources.
//! Sources are used only to install or repair files; runtime paths never point at them.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
struct Manifest {
    version: u32,
    files: BTreeMap<String, String>,
}

pub struct ResourceStore {
    pub root: PathBuf,
    pub issues: Vec<String>,
    unavailable: BTreeSet<String>,
}

impl ResourceStore {
    pub fn prepare(app_data: &Path, source: Option<&Path>) -> Result<Self, String> {
        let directory = app_data.join("resources");
        let current = directory.join("current.json");
        // A packaged manifest selects the installed version, never a stale development set.
        let manifest = if let Some(package) = source
            .map(|p| p.join("standard-package.json"))
            .filter(|p| p.is_file())
        {
            read_manifest(&package)?
        } else if current.is_file() {
            read_manifest(&current)?
        } else {
            let source = source.ok_or(
                "Bible and detection files are missing. Restore them from your Manna installer.",
            )?;
            let mut files = BTreeMap::new();
            if source.join("data/rhema.db").is_file() {
                files.insert(
                    "data/rhema.db".into(),
                    digest(&source.join("data/rhema.db"))?,
                );
            }
            for section in ["models", "embeddings"] {
                collect(source, &source.join(section), &mut files)?;
            }
            Manifest { version: 1, files }
        };
        validate_manifest(&manifest)?;
        let encoded = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
        let identity = format!("{:x}", Sha256::digest(&encoded));
        let root = directory.join("packs").join(identity);
        let mut issues = Vec::new();
        let mut unavailable = BTreeSet::new();
        for (relative, expected) in &manifest.files {
            let target = root.join(relative);
            if target
                .ancestors()
                .take_while(|p| p.starts_with(&directory))
                .any(Path::is_symlink)
            {
                return Err("The resource folder contains an unexpected symbolic link. Restore it from your Manna installer.".into());
            }
            if !target.is_symlink() && digest(&target).as_deref() == Ok(expected.as_str()) {
                continue;
            }
            let result = source
                .ok_or_else(|| "No installation source is available".to_owned())
                .and_then(|source| copy_verified(&source.join(relative), &target, expected));
            if let Err(error) = result {
                unavailable.insert(relative.clone());
                issues.push(format!("Missing or damaged resource: {relative}. {error}"));
            }
        }
        // Failed copies remain visible in the manifest and are checked again next startup.
        if fs::read(&current).ok().as_deref() != Some(encoded.as_slice()) {
            atomic_write(&current, &encoded)?;
        }
        Ok(Self {
            root,
            issues,
            unavailable,
        })
    }

    pub fn unavailable(root: PathBuf, error: String) -> Self {
        Self {
            root,
            issues: vec![error],
            unavailable: BTreeSet::new(),
        }
    }

    pub fn path(&self, relative: &str) -> PathBuf {
        if self.unavailable.contains(relative) {
            self.root.join(".unavailable").join(relative)
        } else {
            self.root.join(relative)
        }
    }
}

fn allowed(relative: &str) -> bool {
    let path = Path::new(relative);
    if path
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
        || relative.contains('\\')
        || path
            .components()
            .any(|part| part.as_os_str().to_string_lossy().starts_with('.'))
    {
        return false;
    }
    relative == "data/rhema.db"
        || ((relative.starts_with("models/") || relative.starts_with("embeddings/"))
            && matches!(
                path.extension().and_then(|s| s.to_str()),
                Some("onnx" | "bin" | "json")
            ))
}

fn validate_manifest(manifest: &Manifest) -> Result<(), String> {
    if manifest.version != 1 || !manifest.files.contains_key("data/rhema.db") {
        return Err("The resource manifest is invalid or has no Bible database. Restore it from your Manna installer.".into());
    }
    for (relative, hash) in &manifest.files {
        if !allowed(relative) || hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!("Invalid resource manifest entry: {relative}"));
        }
    }
    Ok(())
}

fn read_manifest(path: &Path) -> Result<Manifest, String> {
    let bytes = fs::read(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    serde_json::from_slice(&bytes)
        .map_err(|e| format!("Invalid resource manifest at {}: {e}", path.display()))
}

fn collect(
    root: &Path,
    directory: &Path,
    files: &mut BTreeMap<String, String>,
) -> Result<(), String> {
    if !directory.is_dir() {
        return Ok(());
    }
    for item in fs::read_dir(directory).map_err(|e| e.to_string())? {
        let item = item.map_err(|e| e.to_string())?;
        if item.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let path = item.path();
        if item.file_type().map_err(|e| e.to_string())?.is_dir() {
            collect(root, &path, files)?;
        } else if path.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|e| e.to_string())?
                .to_string_lossy()
                .replace('\\', "/");
            if allowed(&relative) {
                files.insert(relative, digest(&path)?);
            }
        }
    }
    Ok(())
}

fn digest(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 65_536];
    loop {
        let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn temporary_path(target: &Path) -> Result<(PathBuf, fs::File), String> {
    let parent = target.parent().ok_or("Resource has no parent folder")?;
    fs::create_dir_all(parent).map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
    let temporary = target.with_extension(format!("copying-{}", std::process::id()));
    // Never follow a pre-existing temporary symlink.
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|e| e.to_string())?;
    Ok((temporary, file))
}

fn copy_verified(source: &Path, target: &Path, expected: &str) -> Result<(), String> {
    if digest(source)? != expected {
        return Err("The installation source failed its integrity check".into());
    }
    let (temporary, mut file) = temporary_path(target)?;
    let result = (|| {
        let mut original = fs::File::open(source).map_err(|e| e.to_string())?;
        std::io::copy(&mut original, &mut file).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        if digest(&temporary)? != expected {
            return Err("The resource copy failed its integrity check".into());
        }
        fs::rename(&temporary, target).map_err(|e| e.to_string())
    })();
    let _ = fs::remove_file(&temporary);
    result
}

fn atomic_write(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let (temporary, mut file) = temporary_path(target)?;
    let result = (|| {
        file.write_all(bytes)
            .and_then(|()| file.sync_all())
            .map_err(|e| e.to_string())?;
        drop(file);
        fs::rename(&temporary, target).map_err(|e| e.to_string())
    })();
    let _ = fs::remove_file(&temporary);
    result
}

#[cfg(test)]
#[path = "resource_store_tests.rs"]
mod tests;
