use diffest_core::{Application, FileDetails, FileDetailsSource};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::{Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, ipc::Response};

#[derive(Default)]
pub struct ImageViewers {
    next_id: AtomicU64,
    payloads: Mutex<HashMap<String, String>>,
}

impl ImageViewers {
    pub fn remove(&self, label: &str) {
        if let Ok(mut payloads) = self.payloads.lock() {
            payloads.remove(label);
        }
    }
}

#[tauri::command]
pub async fn open_image_viewer(
    window: WebviewWindow,
    app: State<'_, Application>,
    viewers: State<'_, ImageViewers>,
    checkout: PathBuf,
    source: FileDetailsSource,
    options: Value,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Open image viewers from the review window.".to_owned());
    }
    let checkout = app.require_registered_checkout(&checkout, false)?;
    let details = app.file_details(&checkout, source)?;
    show_image_viewer(&window, &viewers, details, options)
}

pub(crate) fn show_image_viewer(
    window: &WebviewWindow,
    viewers: &ImageViewers,
    details: FileDetails,
    options: Value,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Open image viewers from the review window.".to_owned());
    }
    let file = [&details.after, &details.before]
        .into_iter()
        .filter_map(Option::as_ref)
        .find(|version| version.preview.is_some())
        .ok_or("The image preview is unavailable.")?;
    let file_name = file.path.rsplit('/').next().unwrap_or(&file.path);
    let title = format!("{file_name} · Diffest");
    let payload = serde_json::to_string(&serde_json::json!({ "details": details, "options": options }))
        .map_err(|error| error.to_string())?;
    let label = format!(
        "image-viewer-{}",
        viewers.next_id.fetch_add(1, Ordering::Relaxed),
    );
    viewers
        .payloads
        .lock()
        .map_err(|error| error.to_string())?
        .insert(label.clone(), payload);

    // Save the versions before creating the window so it can load immediately and outlive the review.
    let viewer = WebviewWindowBuilder::new(
        window.app_handle(),
        &label,
        WebviewUrl::App("image-viewer".into()),
    )
    .title(title)
    .inner_size(1240.0, 840.0)
    .min_inner_size(400.0, 300.0)
    .center()
    .build();
    if let Err(error) = viewer {
        viewers.remove(&label);
        return Err(error.to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn read_image_viewer(
    window: WebviewWindow,
    viewers: State<'_, ImageViewers>,
) -> Result<Response, String> {
    viewers
        .payloads
        .lock()
        .map_err(|error| error.to_string())?
        .get(window.label())
        .cloned()
        .map(Response::new)
        .ok_or_else(|| "This image viewer is no longer available.".to_owned())
}
