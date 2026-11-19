// NiSH PDF Viewer — native side.
// The window shows the web UI in src/. This file only does what a web page can't:
// reading and writing files, the NiSH library (companion .nishpdf notes in app data),
// file dialogs, bundles, and receiving files from "Open with" / double-click.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

struct AppState {
    startup: Mutex<Vec<String>>,
    pending_save: Mutex<Option<PathBuf>>,
}

const AUDIO_EXTS: [&str; 8] = ["mp3", "wav", "ogg", "m4a", "flac", "aac", "opus", "webm"];

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// Turns command-line arguments into existing file paths (skips the exe and flags).
fn args_to_paths(args: &[String], cwd: Option<&str>) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter_map(|a| {
            let p = PathBuf::from(a);
            let p = if p.is_relative() {
                match cwd {
                    Some(c) => Path::new(c).join(p),
                    None => std::env::current_dir().ok()?.join(p),
                }
            } else {
                p
            };
            if p.is_file() {
                Some(p.to_string_lossy().to_string())
            } else {
                None
            }
        })
        .collect()
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app.path().app_data_dir().map_err(err)?;
    fs::create_dir_all(&d).map_err(err)?;
    Ok(d)
}

fn library_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = data_dir(app)?.join("library");
    fs::create_dir_all(d.join("audio")).map_err(err)?;
    fs::create_dir_all(d.join("bundles")).map_err(err)?;
    Ok(d)
}

/// Ids are file names we create ourselves; never let a path through.
fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && !s.starts_with('.')
        && !s.contains("..")
        && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp-nish");
    {
        let mut f = fs::File::create(&tmp).map_err(err)?;
        f.write_all(bytes).map_err(err)?;
        f.sync_all().map_err(err)?;
    }
    fs::rename(&tmp, path).map_err(err)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

fn notes_path(app: &AppHandle, fingerprint: &str) -> Result<PathBuf, String> {
    if !valid_id(fingerprint) {
        return Err("Invalid fingerprint".into());
    }
    Ok(library_dir(app)?.join(format!("{fingerprint}.nishpdf")))
}

// ---------- startup / files ----------

#[tauri::command]
fn startup_files(state: State<'_, AppState>) -> Vec<String> {
    std::mem::take(&mut *state.startup.lock().unwrap())
}

#[tauri::command]
fn read_file_bytes(path: String) -> Result<Response, String> {
    let bytes = fs::read(&path).map_err(err)?;
    Ok(Response::new(bytes))
}

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(err)
}

#[tauri::command]
fn file_exists(path: String) -> bool {
    Path::new(&path).is_file()
}

#[tauri::command]
fn is_zip(path: String) -> bool {
    let mut head = [0u8; 4];
    match fs::File::open(&path) {
        Ok(mut f) => f.read_exact(&mut head).is_ok() && head == [0x50, 0x4b, 0x03, 0x04],
        Err(_) => false,
    }
}

// ---------- library: companion notes ----------

#[tauri::command]
fn load_notes(app: AppHandle, fingerprint: String) -> Result<Option<String>, String> {
    let p = notes_path(&app, &fingerprint)?;
    if p.is_file() {
        Ok(Some(fs::read_to_string(p).map_err(err)?))
    } else {
        Ok(None)
    }
}

#[tauri::command]
fn save_notes(app: AppHandle, fingerprint: String, json: String) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(&json).map_err(err)?;
    let p = notes_path(&app, &fingerprint)?;
    write_atomic(&p, json.as_bytes())
}

/// Finds notes written for the same path when the PDF's contents changed since.
#[tauri::command]
fn find_notes_by_path(app: AppHandle, path: String) -> Result<Option<String>, String> {
    let dir = library_dir(&app)?;
    let wanted = path.to_lowercase();
    let mut best: Option<(String, String)> = None; // (updatedAt, json)
    for entry in fs::read_dir(dir).map_err(err)?.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("nishpdf") {
            continue;
        }
        let Ok(text) = fs::read_to_string(&p) else { continue };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else { continue };
        let last = v.get("lastPath").and_then(|x| x.as_str()).unwrap_or("").to_lowercase();
        if last == wanted {
            let updated = v.get("updatedAt").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if best.as_ref().map(|(u, _)| updated > *u).unwrap_or(true) {
                best = Some((updated, text));
            }
        }
    }
    Ok(best.map(|(_, t)| t))
}

// ---------- small JSON stores: settings, recent ----------

#[tauri::command]
fn read_store(app: AppHandle, name: String) -> Result<Option<String>, String> {
    if !valid_id(&name) {
        return Err("Invalid store".into());
    }
    let p = data_dir(&app)?.join(format!("{name}.json"));
    if p.is_file() {
        Ok(Some(fs::read_to_string(p).map_err(err)?))
    } else {
        Ok(None)
    }
}

#[tauri::command]
fn write_store(app: AppHandle, name: String, json: String) -> Result<(), String> {
    if !valid_id(&name) {
        return Err("Invalid store".into());
    }
    serde_json::from_str::<serde_json::Value>(&json).map_err(err)?;
    let p = data_dir(&app)?.join(format!("{name}.json"));
    write_atomic(&p, json.as_bytes())
}

// ---------- audio ----------

#[derive(Serialize)]
struct AudioInfo {
    id: String,
    name: String,
}

#[tauri::command]
fn import_audio(app: AppHandle, path: String) -> Result<AudioInfo, String> {
    let src = PathBuf::from(&path);
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    if !AUDIO_EXTS.contains(&ext.as_str()) {
        return Err(format!("Not an audio file: {path}"));
    }
    let bytes = fs::read(&src).map_err(err)?;
    let id = format!("{}.{}", &sha256_hex(&bytes)[..32], ext);
    let dst = library_dir(&app)?.join("audio").join(&id);
    if !dst.is_file() {
        write_atomic(&dst, &bytes)?;
    }
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| id.clone());
    Ok(AudioInfo { id, name })
}

#[tauri::command]
fn read_audio(app: AppHandle, id: String) -> Result<Response, String> {
    if !valid_id(&id) {
        return Err("Invalid audio id".into());
    }
    let p = library_dir(&app)?.join("audio").join(id);
    Ok(Response::new(fs::read(p).map_err(err)?))
}

// ---------- dialogs ----------

fn file_paths(list: Option<Vec<tauri_plugin_dialog::FilePath>>) -> Vec<String> {
    list.unwrap_or_default()
        .into_iter()
        .filter_map(|f| f.into_path().ok())
        .map(|p| p.to_string_lossy().to_string())
        .collect()
}

#[tauri::command]
async fn pick_pdfs(app: AppHandle) -> Vec<String> {
    file_paths(
        app.dialog()
            .file()
            .set_title("Open PDF")
            .add_filter("PDF and NiSH files", &["pdf", "nishpdf"])
            .blocking_pick_files(),
    )
}

#[tauri::command]
async fn pick_audio(app: AppHandle) -> Vec<String> {
    file_paths(
        app.dialog()
            .file()
            .set_title("Stamp audio")
            .add_filter("Audio", &AUDIO_EXTS)
            .blocking_pick_files(),
    )
}

/// Asks where to save; the bytes follow in write_pending.
#[tauri::command]
async fn choose_save_path(
    app: AppHandle,
    default_name: String,
    filter_name: String,
    ext: String,
) -> Option<String> {
    let picked = app
        .dialog()
        .file()
        .set_title("Export")
        .set_file_name(&default_name)
        .add_filter(&filter_name, &[ext.as_str()])
        .blocking_save_file()?;
    let path = picked.into_path().ok()?;
    let shown = path.to_string_lossy().to_string();
    *app.state::<AppState>().pending_save.lock().unwrap() = Some(path);
    Some(shown)
}

#[tauri::command]
fn write_pending(request: Request<'_>, state: State<'_, AppState>) -> Result<(), String> {
    let path = state
        .pending_save
        .lock()
        .unwrap()
        .take()
        .ok_or("No save location chosen")?;
    match request.body() {
        InvokeBody::Raw(bytes) => write_atomic(&path, bytes),
        _ => Err("Expected raw bytes".into()),
    }
}

// ---------- NiSH bundle: PDF + notes + audio in one .nishpdf zip ----------

#[tauri::command]
async fn export_bundle(
    app: AppHandle,
    fingerprint: String,
    pdf_path: String,
    default_name: String,
) -> Result<Option<String>, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Export NiSH bundle")
        .set_file_name(&default_name)
        .add_filter("NiSH bundle", &["nishpdf"])
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let dest = picked.into_path().map_err(err)?;
    let pdf = fs::read(&pdf_path).map_err(err)?;
    let notes_file = notes_path(&app, &fingerprint)?;
    let notes = if notes_file.is_file() {
        fs::read_to_string(&notes_file).map_err(err)?
    } else {
        "{}".to_string()
    };
    let parsed: serde_json::Value = serde_json::from_str(&notes).unwrap_or(serde_json::json!({}));
    let audio_dir = library_dir(&app)?.join("audio");

    let tmp = dest.with_extension("tmp-nish");
    {
        let file = fs::File::create(&tmp).map_err(err)?;
        let mut zip = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("document.pdf", opts).map_err(err)?;
        zip.write_all(&pdf).map_err(err)?;
        zip.start_file("notes.json", opts).map_err(err)?;
        zip.write_all(notes.as_bytes()).map_err(err)?;
        if let Some(stamps) = parsed.get("stamps").and_then(|s| s.as_array()) {
            let mut done: Vec<String> = Vec::new();
            for s in stamps {
                let Some(id) = s.get("audio").and_then(|a| a.as_str()) else { continue };
                if !valid_id(id) || done.iter().any(|d| d == id) {
                    continue;
                }
                let Ok(bytes) = fs::read(audio_dir.join(id)) else { continue };
                zip.start_file(format!("audio/{id}"), opts).map_err(err)?;
                zip.write_all(&bytes).map_err(err)?;
                done.push(id.to_string());
            }
        }
        zip.finish().map_err(err)?;
    }
    fs::rename(&tmp, &dest).map_err(err)?;
    Ok(Some(dest.to_string_lossy().to_string()))
}

/// Unpacks a bundle into the library and returns the path of its PDF.
#[tauri::command]
fn import_bundle(app: AppHandle, path: String) -> Result<String, String> {
    let lib = library_dir(&app)?;
    let file = fs::File::open(&path).map_err(err)?;
    let mut zip = zip::ZipArchive::new(file).map_err(err)?;

    let mut pdf = Vec::new();
    zip.by_name("document.pdf").map_err(err)?.read_to_end(&mut pdf).map_err(err)?;
    let fingerprint = sha256_hex(&pdf);

    let mut notes = String::new();
    if let Ok(mut f) = zip.by_name("notes.json") {
        f.read_to_string(&mut notes).map_err(err)?;
    }
    let mut v: serde_json::Value = serde_json::from_str(&notes).unwrap_or(serde_json::json!({}));

    let raw_name = v
        .get("fileName")
        .and_then(|n| n.as_str())
        .unwrap_or("Document.pdf")
        .to_string();
    let safe: String = raw_name
        .chars()
        .map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '_' } else { c })
        .collect();
    let safe = if safe.to_lowercase().ends_with(".pdf") { safe } else { format!("{safe}.pdf") };
    let folder = lib.join("bundles").join(&fingerprint[..16]);
    fs::create_dir_all(&folder).map_err(err)?;
    let pdf_path = folder.join(safe);
    if !pdf_path.is_file() {
        write_atomic(&pdf_path, &pdf)?;
    }

    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(err)?;
        let name = f.name().to_string();
        let Some(id) = name.strip_prefix("audio/") else { continue };
        if !valid_id(id) {
            continue;
        }
        let dst = lib.join("audio").join(id);
        if dst.is_file() {
            continue;
        }
        let mut bytes = Vec::new();
        f.read_to_end(&mut bytes).map_err(err)?;
        write_atomic(&dst, &bytes)?;
    }

    if v.is_object() && v.get("format").is_some() {
        let shown = pdf_path.to_string_lossy().to_string();
        v["fingerprint"] = serde_json::json!(fingerprint);
        v["lastPath"] = serde_json::json!(shown);
        let target = notes_path(&app, &fingerprint)?;
        // Keep notes already in the library; the bundle only fills in what's missing.
        if !target.is_file() {
            write_atomic(&target, serde_json::to_string(&v).map_err(err)?.as_bytes())?;
        }
    }
    Ok(pdf_path.to_string_lossy().to_string())
}

// ---------- shell ----------

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let lower = url.to_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")) {
        return Err("Only web and mail links open".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(err)
}

#[tauri::command]
fn reveal(path: String) -> Result<(), String> {
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(err)
}

#[tauri::command]
fn set_title(window: tauri::WebviewWindow, title: String) -> Result<(), String> {
    window.set_title(&title).map_err(err)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let startup = args_to_paths(&args, None);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths = args_to_paths(&argv, Some(&cwd));
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let _ = app.emit("open-files", paths);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            startup: Mutex::new(startup),
            pending_save: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            startup_files,
            read_file_bytes,
            read_text,
            file_exists,
            is_zip,
            load_notes,
            save_notes,
            find_notes_by_path,
            read_store,
            write_store,
            import_audio,
            read_audio,
            pick_pdfs,
            pick_audio,
            choose_save_path,
            write_pending,
            export_bundle,
            import_bundle,
            open_url,
            reveal,
            set_title
        ])
        .run(tauri::generate_context!())
        .expect("error while running NiSH PDF Viewer");
}
