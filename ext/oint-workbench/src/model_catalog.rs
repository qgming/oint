use crate::{
    dto::{BackendView, ModelCatalogView},
    runtime::resolve_launcher,
};
use oint_cli::{launcher::Launcher, models::ModelCatalog};
use std::path::Path;

pub(crate) fn read(
    entry: &BackendView,
    root: &Path,
    selected: &str,
) -> Result<ModelCatalogView, String> {
    read_with(entry, root, selected, oint_cli::models::read)
}

fn read_with(
    entry: &BackendView,
    root: &Path,
    selected: &str,
    reader: impl FnOnce(&Launcher, &Path, &str) -> Result<ModelCatalog, String>,
) -> Result<ModelCatalogView, String> {
    let launcher = resolve_launcher(entry)?;
    reader(&launcher, root, selected).map(Into::into)
}

#[cfg(test)]
mod tests;
