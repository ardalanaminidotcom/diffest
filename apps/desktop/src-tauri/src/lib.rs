mod category_settings;
mod github;
mod image_viewer;
mod markdown_image;
#[cfg(any(target_os = "macos", test))]
mod window_controls;

use diffest_core::category_settings::CategorySettings;
use diffest_core::{
    Application, CommitHistoryPage, CommitReviewProgress, Comparison, ComparisonMode,
    ComparisonSession, ComparisonUpdate, DiffLayout, FileDetails, FileDetailsSource, GitFetchSettings,
    Project, ProjectVisibility, Registration, ReviewRetention, ReviewSelection, ReviewSession,
    Revisions, SavedReviewSessions, StageWorktreePatchResult, WorktreePatch,
};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::{path::PathBuf, sync::Mutex};
use tauri::{
    AppHandle, Manager, State,
    ipc::Channel,
    utils::{config::BundleType, platform::bundle_type},
};
use tauri_plugin_dialog::DialogExt;

type WorktreeWatcher = Mutex<Option<RecommendedWatcher>>;

fn open_browser(url: &str) -> Result<(), &'static str> {
    open::that_detached(url).map_err(|_| "Diffest could not open your default browser.")
}

#[tauri::command]
fn open_external_url(url: &str) -> Result<(), &'static str> {
    let url = reqwest::Url::parse(url).map_err(|_| "The link is invalid.")?;
    if !matches!(url.scheme(), "https" | "http" | "mailto")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("This link cannot be opened.");
    }
    open_browser(url.as_str())
}

#[tauri::command]
async fn list_projects(app: State<'_, Application>) -> Result<Vec<Project>, String> {
    app.clean_comparison_reviews()?;
    app.list_projects()
}

#[tauri::command]
async fn read_review_sessions(app: State<'_, Application>) -> Result<SavedReviewSessions, String> {
    app.read_review_sessions()
}

#[tauri::command]
async fn remember_review_project(app: State<'_, Application>, project_id: i64) -> Result<(), String> {
    app.remember_review_project(project_id)
}

#[tauri::command]
async fn save_review_session(
    app: State<'_, Application>,
    project_id: i64,
    session: ReviewSession,
) -> Result<(), String> {
    app.save_review_session(project_id, &session)
}

#[tauri::command]
async fn project_icons(
    handle: AppHandle,
    project_id: i64,
) -> Result<diffest_core::ProjectIcons, String> {
    tauri::async_runtime::spawn_blocking(move || {
        handle.state::<Application>().project_icons(project_id)
    })
    .await
    .map_err(|error| format!("Cannot load project icons: {error}"))?
}

#[tauri::command]
async fn choose_project_icon(
    handle: AppHandle,
    app: State<'_, Application>,
    project_id: i64,
) -> Result<Option<diffest_core::IconFile>, String> {
    let root = app.project_icon_root(project_id)?;
    let mut picker = handle
        .dialog()
        .file()
        .set_title("Choose a project icon")
        .add_filter(
            "Images",
            &["png", "ico", "svg", "webp", "jpg", "jpeg", "gif"],
        );
    if let Some(dir) = &root {
        picker = picker.set_directory(dir);
    }
    picker
        .blocking_pick_file()
        .map(|file| {
            let path = file.into_path().map_err(|error| error.to_string())?;
            diffest_core::IconFile::from_selection(root.as_deref(), &path)
        })
        .transpose()
}

#[tauri::command]
async fn save_project_icon(
    app: State<'_, Application>,
    project_id: i64,
    choice: Option<diffest_core::ProjectIcon>,
) -> Result<(), String> {
    app.save_project_icon(project_id, choice)
}

#[tauri::command]
async fn rename_project(
    app: State<'_, Application>,
    project_id: i64,
    name: String,
) -> Result<String, String> {
    app.rename_project(project_id, &name)
}

#[tauri::command]
async fn save_project_sidebar(
    app: State<'_, Application>,
    previous_pinned_project_ids: Vec<i64>,
    pinned_project_ids: Vec<i64>,
    visibility: Option<ProjectVisibility>,
) -> Result<(), String> {
    app.save_project_sidebar(&previous_pinned_project_ids, &pinned_project_ids, visibility)
}

#[tauri::command]
fn checkout_home_prefix(handle: AppHandle) -> Option<String> {
    let home = handle.path().home_dir().ok()?;
    // Match the canonical paths returned by Git checkout discovery.
    let mut home = home.canonicalize().unwrap_or(home);
    // The trailing native separator keeps the prefix on a directory boundary.
    home.push("");
    home.into_os_string().into_string().ok()
}

#[tauri::command]
async fn register_project(
    handle: AppHandle,
    app: State<'_, Application>,
) -> Result<Option<Registration>, String> {
    pick_project_folder(&handle, "Select a Git checkout")?
        .map(|checkout| app.register_project(&checkout))
        .transpose()
}

fn pick_project_folder(handle: &AppHandle, title: &str) -> Result<Option<PathBuf>, String> {
    handle
        .dialog()
        .file()
        .set_title(title)
        .blocking_pick_folder()
        .map(|folder| {
            folder
                .into_path()
                .map_err(|error| format!("Cannot open folder: {error}"))?
                .canonicalize()
                .map_err(|error| format!("Cannot open folder: {error}"))
        })
        .transpose()
}

#[tauri::command]
async fn pick_clone_destination(handle: AppHandle) -> Result<Option<PathBuf>, String> {
    pick_project_folder(&handle, "Select a destination folder")
}

#[tauri::command]
async fn clone_project(
    handle: AppHandle,
    source: String,
    parent: PathBuf,
    name: String,
) -> Result<Registration, String> {
    tauri::async_runtime::spawn_blocking(move || {
        handle
            .state::<Application>()
            .clone_project(&source, &parent, &name)
    })
    .await
    .map_err(|error| format!("Cannot clone repository: {error}"))?
}

#[tauri::command]
async fn open_worktree(
    app: State<'_, Application>,
    checkout: PathBuf,
) -> Result<Revisions, String> {
    let checkout = app.require_registered_checkout(&checkout, false)?;
    app.check_deleted_reviews(&checkout)?;
    app.open_worktree(&checkout)
}

#[tauri::command]
async fn watch_worktree(
    handle: AppHandle,
    checkout: Option<PathBuf>,
    on_change: Channel<()>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<WorktreeWatcher>();
        let mut watcher = state.lock().map_err(|error| error.to_string())?;
        *watcher = None;
        let Some(checkout) = checkout else {
            return Ok(());
        };

        let path = handle.state::<Application>().worktree_head_watch_path(&checkout)?;
        // Watch the parent directory because Git replaces the metadata file on checkout.
        let directory = path.parent().ok_or("Git HEAD has no parent directory")?.to_path_buf();
        let mut next = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            if event.is_ok_and(|event| {
                event.need_rescan() || (!event.kind.is_access() && event.paths.contains(&path))
            }) {
                let _ = on_change.send(());
            }
        })
        .map_err(|error| error.to_string())?;
        next.watch(&directory, RecursiveMode::NonRecursive)
            .map_err(|error| error.to_string())?;
        *watcher = Some(next);
        Ok(())
    })
    .await
    .map_err(|error| format!("Cannot watch worktree: {error}"))?
}

#[tauri::command]
async fn refresh_worktree_head(
    handle: AppHandle,
    checkout: PathBuf,
    current_branch: Option<String>,
    head_commit: Option<String>,
) -> Result<Option<Revisions>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        handle.state::<Application>().refresh_worktree_head(
            &checkout,
            current_branch.as_deref(),
            head_commit.as_deref(),
        )
    })
    .await
    .map_err(|error| format!("Cannot read worktree HEAD: {error}"))?
}

#[tauri::command]
async fn fetch_revisions(
    handle: AppHandle,
    checkout: PathBuf,
    background: Option<bool>,
) -> Result<Revisions, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app = handle.state::<Application>();
        if background.unwrap_or_default() {
            app.fetch_background_revisions(&checkout)
        } else {
            app.fetch_revisions(&checkout)
        }
    })
    .await
    .map_err(|error| format!("Cannot run fetch: {error}"))?
}

#[tauri::command]
async fn read_git_fetch_settings(app: State<'_, Application>) -> Result<GitFetchSettings, String> {
    app.git_fetch_settings()
}

#[tauri::command]
async fn save_git_fetch_interval(
    app: State<'_, Application>,
    project_id: Option<i64>,
    seconds: Option<u32>,
    version: String,
) -> Result<GitFetchSettings, String> {
    app.save_git_fetch_interval(project_id, seconds, Some(&version))
}

#[tauri::command]
async fn switch_branch(handle: AppHandle, checkout: PathBuf, branch: String) -> Result<Revisions, String> {
    tauri::async_runtime::spawn_blocking(move || {
        handle.state::<Application>().switch_branch(&checkout, &branch)
    })
    .await
    .map_err(|error| format!("Cannot switch branch: {error}"))?
}

#[tauri::command]
async fn pull_revisions(handle: AppHandle, checkout: PathBuf, rebase: bool) -> Result<Revisions, String> {
    tauri::async_runtime::spawn_blocking(move || {
        handle.state::<Application>().pull_revisions(&checkout, rebase)
    })
    .await
    .map_err(|error| format!("Cannot run pull: {error}"))?
}

#[tauri::command]
async fn open_commit_history(
    handle: AppHandle,
    checkout: PathBuf,
    selected: Option<String>,
) -> Result<CommitHistoryPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app = handle.state::<Application>();
        let checkout = app.require_registered_checkout(&checkout, false)?;
        app.open_commit_history(&checkout, selected.as_deref())
    })
    .await
    .map_err(|error| format!("Cannot open commit history: {error}"))?
}

#[tauri::command]
async fn commit_history_page(
    handle: AppHandle,
    checkout: PathBuf,
    tip: String,
    offset: usize,
) -> Result<CommitHistoryPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        handle.state::<Application>().commit_history_page(&checkout, &tip, offset)
    })
    .await
    .map_err(|error| format!("Cannot read commit history: {error}"))?
}

async fn review_checkout<T: Send + 'static>(
    handle: AppHandle,
    checkout: PathBuf,
    review: impl FnOnce(&Application, &std::path::Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app = handle.state::<Application>();
        let checkout = app.require_registered_checkout(&checkout, false)?;
        review(&app, &checkout)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn compare_revisions(
    handle: AppHandle,
    checkout: PathBuf,
    base: String,
    target: String,
    mode: ComparisonMode,
    refresh: Option<bool>,
    on_paths: Channel<Vec<String>>,
) -> Result<ComparisonSession, String> {
    review_checkout(handle, checkout, move |app, checkout| {
        app.open_comparison_with_paths(
            checkout,
            &base,
            &target,
            mode,
            refresh.unwrap_or(false),
            |paths| {
                let _ = on_paths.send(paths);
            },
        )
    })
    .await
}

#[tauri::command]
async fn open_commit(
    handle: AppHandle,
    checkout: PathBuf,
    commit: String,
    on_paths: Channel<Vec<String>>,
) -> Result<ComparisonSession, String> {
    review_checkout(handle, checkout, move |app, checkout| {
        app.open_commit_with_paths(checkout, &commit, |paths| {
            let _ = on_paths.send(paths);
        })
    })
    .await
}

#[tauri::command]
async fn read_patch_page(
    webview: tauri::Webview,
    resource: Option<tauri::ResourceId>,
    app: State<'_, Application>,
    key: String,
    page: usize,
) -> Result<diffest_core::PatchPage, String> {
    if let Some(id) = resource {
        let pages = webview
            .resources_table()
            .get::<github::pulls::PullPages>(id)
            .map_err(|error| error.to_string())?;
        return pages.read(&key, page);
    }
    app.read_patch_page(&key, page)
}

#[tauri::command]
async fn start_commit_review(
    handle: AppHandle,
    checkout: PathBuf,
    selection: ReviewSelection,
    mut comparison: Comparison,
    layout: Option<DiffLayout>,
    file_index: Option<usize>,
    file_indices: Option<Vec<usize>>,
) -> Result<CommitReviewProgress, String> {
    review_checkout(handle, checkout, move |app, checkout| {
        let indices = review_items(file_index, file_indices)?;
        for file in &mut comparison.files {
            if let Some(pages) = &file.pages {
                file.pages = Some(app.active_pages(&pages.key)?);
            }
        }
        app.start_comparison_review_with_files(checkout, &selection, &comparison, layout, &indices)
    })
    .await
}

#[tauri::command]
async fn comparison_update(
    app: State<'_, Application>,
    checkout: PathBuf,
    selection: ReviewSelection,
    base: String,
    end: String,
) -> Result<ComparisonUpdate, String> {
    let checkout = app.require_registered_checkout(&checkout, false)?;
    app.comparison_update(&checkout, &selection, &base, &end)
}

#[tauri::command]
async fn leave_comparison_review(app: State<'_, Application>) -> Result<(), String> {
    app.leave_comparison_review()
}

#[tauri::command]
async fn set_commit_file_reviewed(
    app: State<'_, Application>,
    checkout: PathBuf,
    id: i64,
    file_index: Option<usize>,
    file_indices: Option<Vec<usize>>,
    reviewed: bool,
) -> Result<Option<CommitReviewProgress>, String> {
    let checkout = app.require_registered_checkout(&checkout, false)?;
    app.mark_comparison_files(&checkout, id, &review_items(file_index, file_indices)?, reviewed)
}

#[tauri::command]
async fn save_review_retention(
    app: State<'_, Application>,
    main_checkout: Option<PathBuf>,
    days: Option<u32>,
    version: String,
) -> Result<ReviewRetention, String> {
    let checkout = main_checkout
        .as_deref()
        .map(|path| app.require_registered_checkout(path, true))
        .transpose()?;
    app.save_review_retention(checkout.as_deref(), days, Some(&version))
}

#[tauri::command]
async fn open_worktree_review(
    handle: AppHandle,
    checkout: PathBuf,
) -> Result<Vec<WorktreePatch>, String> {
    review_checkout(handle, checkout, move |app, checkout| {
        app.open_worktree_review(checkout)
    })
    .await
}

#[tauri::command]
async fn worktree_update(
    handle: AppHandle,
    checkout: PathBuf,
    fingerprints: Vec<String>,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app = handle.state::<Application>();
        let checkout = app.require_registered_checkout(&checkout, false)?;
        app.worktree_update(&checkout, &fingerprints)
    })
    .await
    .map_err(|error| format!("Cannot check worktree changes: {error}"))?
}

#[tauri::command]
async fn set_worktree_patch_reviewed(
    handle: AppHandle,
    checkout: PathBuf,
    fingerprint: Option<String>,
    fingerprints: Option<Vec<String>>,
    reviewed: bool,
) -> Result<Vec<WorktreePatch>, String> {
    review_checkout(handle, checkout, move |app, checkout| {
        let fingerprints = review_items(fingerprint, fingerprints)?;
        app.set_worktree_patches_reviewed(
            checkout,
            fingerprints.iter().map(String::as_str),
            reviewed,
        )
    })
    .await
}

fn review_items<T>(single: Option<T>, multiple: Option<Vec<T>>) -> Result<Vec<T>, String> {
    match (single, multiple) {
        (Some(item), None) => Ok(vec![item]),
        (None, Some(items)) if !items.is_empty() => Ok(items),
        _ => Err("Choose at least one file to update.".into()),
    }
}

#[tauri::command]
async fn stage_worktree_patch(
    handle: AppHandle,
    checkout: PathBuf,
    fingerprint: String,
) -> Result<StageWorktreePatchResult, String> {
    review_checkout(handle, checkout, move |app, checkout| {
        app.stage_worktree_patch(checkout, &fingerprint)
    })
    .await
}

#[tauri::command]
async fn read_review_layout(
    app: State<'_, Application>,
    checkout: PathBuf,
    id: Option<i64>,
) -> Result<Option<DiffLayout>, String> {
    let checkout = app.require_registered_checkout(&checkout, false)?;
    app.read_review_layout(&checkout, id)
}

#[tauri::command]
async fn set_review_layout(
    app: State<'_, Application>,
    checkout: PathBuf,
    id: Option<i64>,
    layout: DiffLayout,
) -> Result<(), String> {
    let checkout = app.require_registered_checkout(&checkout, false)?;
    app.set_review_layout(&checkout, id, layout)
}

#[tauri::command]
async fn read_file_details(
    app: State<'_, Application>,
    checkout: PathBuf,
    source: FileDetailsSource,
    include_preview: Option<bool>,
) -> Result<FileDetails, String> {
    let checkout = app.require_registered_checkout(&checkout, false)?;
    app.file_details_with_preview(&checkout, source, include_preview.unwrap_or(true))
}

#[tauri::command]
fn desktop_updates_enabled(app: AppHandle) -> bool {
    matches!(
        bundle_type(),
        Some(BundleType::App | BundleType::AppImage | BundleType::Msi | BundleType::Nsis)
    ) && app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config.get("pubkey"))
        .and_then(|key| key.as_str())
        .is_some_and(|key| !key.is_empty())
}

#[tauri::command]
fn show_after_failed_update(window: tauri::WebviewWindow) -> Result<(), String> {
    window.show().map_err(|error| error.to_string())
}

fn window_chrome() -> &'static str {
    match std::env::consts::OS {
        "macos" => "macos",
        "windows" => "windows",
        _ => {
            let desktop = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default();
            if desktop
                .split(':')
                .any(|name| name.eq_ignore_ascii_case("gnome"))
            {
                "gnome"
            } else {
                "linux"
            }
        }
    }
}

#[tauri::command]
fn restart_after_update(app: AppHandle) {
    app.request_restart();
}

#[tauri::command]
async fn read_diff_context(
    app: State<'_, Application>,
    checkout: PathBuf,
    source: FileDetailsSource,
) -> Result<FileDetails, String> {
    let checkout = app.require_registered_checkout(&checkout, false)?;
    app.file_details_with_text(&checkout, source)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The GitHub client and updater share the process-wide TLS provider.
    rustls::crypto::aws_lc_rs::default_provider()
        .install_default()
        .expect("failed to install the Rustls crypto provider");

    let updater = tauri_plugin_updater::Builder::new();
    #[cfg(target_os = "macos")]
    let updater = match option_env!("DIFFEST_MACOS_UPDATER_TARGET") {
        Some(target) => updater.target(target),
        None => updater,
    };

    tauri::Builder::default()
        .plugin(updater.build())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let database = app.path().app_data_dir()?.join("diffest.sqlite3");
            let settings = CategorySettings::new(&app.path().home_dir()?);
            app.manage(Application::with_settings(database, settings));
            app.manage(WorktreeWatcher::default());
            app.manage(image_viewer::ImageViewers::default());
            app.manage(github::GitHub::new()?);
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .expect("main window configuration");
            let window = tauri::WebviewWindowBuilder::from_config(app, config)?.initialization_script(
                format!("window.diffestWindowChrome = '{}';", window_chrome()),
            );
            #[cfg(target_os = "macos")]
            {
                let main = window
                    .title_bar_style(tauri::TitleBarStyle::Overlay)
                    .hidden_title(true)
                    .build()?;
                window_controls::center(&main.as_ref().window());
            }
            #[cfg(not(target_os = "macos"))]
            window.decorations(false).build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::Resized(_)
                        | tauri::WindowEvent::ScaleFactorChanged { .. }
                        | tauri::WindowEvent::Focused(true)
                )
            {
                window_controls::center(window);
            }
            if !matches!(event, tauri::WindowEvent::Destroyed) {
                return;
            }
            if window.label().starts_with("image-viewer-") {
                window.state::<image_viewer::ImageViewers>().remove(window.label());
            } else if window.label() == "main" {
                if let Ok(mut watcher) = window.state::<WorktreeWatcher>().lock() {
                    *watcher = None;
                }
                let _ = window.state::<Application>().leave_comparison_review();
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_external_url,
            markdown_image::load_markdown_image,
            github::github_session,
            github::github_begin_sign_in,
            github::github_poll_sign_in,
            github::github_cancel_sign_in,
            github::github_sign_out,
            github::github_open_device_page,
            github::github_open_organization_approval_help,
            github::github_open_on_web,
            github::github_repository_parent,
            github::github_repositories,
            github::github_repository,
            github::github_add_project,
            github::github_project_repository,
            github::pulls::github_pulls,
            github::pulls::github_open_pull,
            github::pulls::github_snapshot_pages,
            github::pulls::file_contents::github_read_file,
            github::pulls::file_contents::github_open_image_viewer,
            github::pulls::github_viewed,
            github::pulls::github_set_viewed,
            desktop_updates_enabled,
            restart_after_update,
            show_after_failed_update,
            list_projects,
            read_review_sessions,
            remember_review_project,
            save_review_session,
            save_project_sidebar,
            rename_project,
            project_icons,
            choose_project_icon,
            save_project_icon,
            checkout_home_prefix,
            register_project,
            pick_clone_destination,
            clone_project,
            open_worktree,
            watch_worktree,
            refresh_worktree_head,
            fetch_revisions,
            read_git_fetch_settings,
            save_git_fetch_interval,
            switch_branch,
            pull_revisions,
            open_commit_history,
            commit_history_page,
            compare_revisions,
            open_commit,
            read_patch_page,
            start_commit_review,
            comparison_update,
            leave_comparison_review,
            save_review_retention,
            set_commit_file_reviewed,
            open_worktree_review,
            worktree_update,
            set_worktree_patch_reviewed,
            stage_worktree_patch,
            read_review_layout,
            set_review_layout,
            read_file_details,
            image_viewer::open_image_viewer,
            image_viewer::read_image_viewer,
            read_diff_context,
            category_settings::read_category_settings,
            category_settings::save_category_settings,
            category_settings::save_default_diff_layout,
            category_settings::save_file_sidebar_layout,
            category_settings::save_theme,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let _ = handle.state::<Application>().leave_comparison_review();
            }
        });
}
