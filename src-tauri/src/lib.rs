// Runup's desktop shell. Almost everything happens in the web page (src/), including
// the "local Worker" (src/desktop/). This file only does what a web page can't:
//   - the SQLite database file (%APPDATA%\com.runup.desktop\runup.db), see db.rs
//   - plugins: http (fetch weather, NOTAMs and AI answers without the browser's CORS limits),
//     dialog + fs (Backup / Restore files), opener (links open in the normal web browser),
//     updater + process (check GitHub for a new version, install it, restart)
mod db;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(db::Db::default())
        .invoke_handler(tauri::generate_handler![db::db_open, db::db_script, db::db_all, db::db_run, db::db_batch])
        .run(tauri::generate_context!())
        .expect("error while running Runup");
}
