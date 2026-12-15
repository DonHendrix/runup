// The app's database: one SQLite file, one connection, used one request at a time.
// The web page sends SQL with "?" placeholders and a list of values, like Cloudflare D1.
use rusqlite::{params_from_iter, types::Value as Sql, Connection};
use serde::Deserialize;
use serde_json::{Map, Number, Value};
use std::sync::Mutex;
use tauri::Manager;

#[derive(Default)]
pub struct Db(Mutex<Option<Connection>>);

#[derive(Deserialize)]
pub struct Stmt {
    sql: String,
    #[serde(default)]
    params: Vec<Value>,
}

fn to_sql(v: &Value) -> Sql {
    match v {
        Value::Null => Sql::Null,
        Value::Bool(b) => Sql::Integer(*b as i64),
        Value::Number(n) => n.as_i64().map(Sql::Integer).unwrap_or_else(|| Sql::Real(n.as_f64().unwrap_or(0.0))),
        Value::String(s) => Sql::Text(s.clone()),
        other => Sql::Text(other.to_string()),
    }
}

fn to_json(v: Sql) -> Value {
    match v {
        Sql::Null => Value::Null,
        Sql::Integer(i) => Value::Number(i.into()),
        Sql::Real(f) => Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null),
        Sql::Text(s) => Value::String(s),
        Sql::Blob(b) => Value::String(String::from_utf8_lossy(&b).into_owned()),
    }
}

fn with<T>(db: &Db, f: impl FnOnce(&mut Connection) -> rusqlite::Result<T>) -> Result<T, String> {
    let mut guard = db.0.lock().map_err(|_| "database lock failed".to_string())?;
    let conn = guard.as_mut().ok_or("database not open yet")?;
    f(conn).map_err(|e| e.to_string())
}

fn all(conn: &Connection, s: &Stmt) -> rusqlite::Result<Vec<Map<String, Value>>> {
    let mut st = conn.prepare_cached(&s.sql)?;
    let names: Vec<String> = st.column_names().map(|c| c.to_string()).collect();
    let mut rows = st.query(params_from_iter(s.params.iter().map(to_sql)))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mut m = Map::new();
        for (i, n) in names.iter().enumerate() {
            m.insert(n.clone(), to_json(row.get::<_, Sql>(i)?));
        }
        out.push(m);
    }
    Ok(out)
}

fn run(conn: &Connection, s: &Stmt) -> rusqlite::Result<Value> {
    if conn.prepare_cached(&s.sql)?.column_count() > 0 {
        // Returns rows (e.g. INSERT ... RETURNING): step through them so it runs.
        let n = all(conn, s)?.len();
        return Ok(serde_json::json!({ "changes": n, "lastRowId": conn.last_insert_rowid() }));
    }
    let changes = conn.prepare_cached(&s.sql)?.execute(params_from_iter(s.params.iter().map(to_sql)))?;
    Ok(serde_json::json!({ "changes": changes, "lastRowId": conn.last_insert_rowid() }))
}

/// Opens (or creates) runup.db in the app's data folder. Returns its path.
#[tauri::command]
pub async fn db_open(app: tauri::AppHandle, db: tauri::State<'_, Db>) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("runup.db");
    let conn = Connection::open(&path).map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;")
        .map_err(|e| e.to_string())?;
    *db.0.lock().map_err(|_| "database lock failed")? = Some(conn);
    Ok(path.to_string_lossy().into_owned())
}

/// Runs a whole SQL file (a migration) in one transaction.
#[tauri::command]
pub async fn db_script(db: tauri::State<'_, Db>, sql: String) -> Result<(), String> {
    with(&db, |c| {
        let tx = c.transaction()?;
        tx.execute_batch(&sql)?;
        tx.commit()
    })
}

#[tauri::command]
pub async fn db_all(db: tauri::State<'_, Db>, stmt: Stmt) -> Result<Vec<Map<String, Value>>, String> {
    with(&db, |c| all(c, &stmt))
}

#[tauri::command]
pub async fn db_run(db: tauri::State<'_, Db>, stmt: Stmt) -> Result<Value, String> {
    with(&db, |c| run(c, &stmt))
}

/// Like D1's batch: every statement succeeds, or none do.
#[tauri::command]
pub async fn db_batch(db: tauri::State<'_, Db>, stmts: Vec<Stmt>) -> Result<Vec<Value>, String> {
    with(&db, |c| {
        let tx = c.transaction()?;
        let mut out = Vec::with_capacity(stmts.len());
        for s in &stmts {
            // A statement that returns rows (SELECT, or ... RETURNING) gives its rows back.
            if tx.prepare_cached(&s.sql)?.column_count() > 0 {
                out.push(Value::Array(all(&tx, s)?.into_iter().map(Value::Object).collect()));
            } else {
                out.push(run(&tx, s)?);
            }
        }
        tx.commit()?;
        Ok(out)
    })
}
