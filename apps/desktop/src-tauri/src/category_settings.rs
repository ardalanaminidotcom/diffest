use diffest_core::category_settings::{
    Categorization, CategoryRule, FileCategory, FileSidebarLayout, Theme,
};
use diffest_core::{Application, DiffLayout};
use std::path::PathBuf;
use tauri::State;

#[tauri::command]
pub async fn read_category_settings(
    app: State<'_, Application>,
    main_checkout: Option<PathBuf>,
    paths: Vec<String>,
) -> Result<Categorization, String> {
    let main_checkout = main_checkout
        .as_deref()
        .map(|path| app.require_registered_checkout(path, true))
        .transpose()?;
    app.read_settings(main_checkout.as_deref(), &paths)
}

#[tauri::command]
pub async fn save_category_settings(
    app: State<'_, Application>,
    main_checkout: Option<PathBuf>,
    version: String,
    rules: Option<Vec<CategoryRule>>,
    groups: Option<Vec<FileCategory>>,
) -> Result<(), String> {
    let main_checkout = main_checkout
        .as_deref()
        .map(|path| app.require_registered_checkout(path, true))
        .transpose()?;
    app.settings().save_with_groups(
        main_checkout.as_deref(),
        &version,
        rules,
        groups.unwrap_or_default(),
    )
}

#[tauri::command]
pub async fn save_default_diff_layout(
    app: State<'_, Application>,
    version: String,
    layout: DiffLayout,
) -> Result<(), String> {
    app.settings().save_default_diff_layout(&version, layout)
}

#[tauri::command]
pub async fn save_file_sidebar_layout(
    app: State<'_, Application>,
    version: String,
    layout: FileSidebarLayout,
) -> Result<(), String> {
    app.settings().save_file_sidebar_layout(&version, layout)
}

#[tauri::command]
pub async fn save_theme(
    app: State<'_, Application>,
    version: String,
    theme: Theme,
) -> Result<(), String> {
    app.settings().save_theme(&version, theme)
}
