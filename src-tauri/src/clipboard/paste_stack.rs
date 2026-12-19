//! 顺序粘贴队列（Paste Stack）：支持填表/连续搬运场景按先进先出或后进先出依次出栈粘贴。

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use serde::Serialize;
use sqlx::SqlitePool;
use tauri::{AppHandle, Emitter, Manager};

use crate::db::items::{find_item_by_id, list_items_by_ids};
use crate::db::models::{ClipboardItemSort, ClipboardKind};

pub const PASTE_STACK_UPDATED_EVENT: &str = "paste-stack://updated";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteStackPreviewItem {
    pub id: String,
    pub kind: ClipboardKind,
    pub label: String,
    pub is_sensitive: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteStackSnapshot {
    pub enabled: bool,
    pub fifo: bool,
    pub count: usize,
    pub items: Vec<String>,
    pub previews: Vec<PasteStackPreviewItem>,
}

#[derive(Debug, Default)]
struct PasteStackInner {
    enabled: bool,
    fifo: bool,
    queue: VecDeque<String>,
}

pub struct PasteStackState {
    inner: Mutex<PasteStackInner>,
}

impl Default for PasteStackState {
    fn default() -> Self {
        Self::new()
    }
}

impl PasteStackState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(PasteStackInner {
                enabled: false,
                fifo: true,
                queue: VecDeque::new(),
            }),
        }
    }

    pub fn snapshot(&self) -> PasteStackSnapshot {
        self.with_inner(|inner| snapshot_from(inner))
    }

    pub fn set_enabled(&self, enabled: bool) -> PasteStackSnapshot {
        self.with_inner(|inner| {
            inner.enabled = enabled;
            if !enabled {
                inner.queue.clear();
            }
            snapshot_from(inner)
        })
    }

    pub fn set_fifo(&self, fifo: bool) -> PasteStackSnapshot {
        self.with_inner(|inner| {
            inner.fifo = fifo;
            snapshot_from(inner)
        })
    }

    pub fn push_if_enabled(&self, id: &str) -> Option<PasteStackSnapshot> {
        self.with_inner(|inner| {
            if !inner.enabled {
                return None;
            }
            if !inner.queue.iter().any(|existing| existing == id) {
                inner.queue.push_back(id.to_owned());
            }
            Some(snapshot_from(inner))
        })
    }

    pub fn push_items(&self, ids: &[String]) -> PasteStackSnapshot {
        self.with_inner(|inner| {
            inner.enabled = true;
            for id in ids {
                if !inner.queue.iter().any(|existing| existing == id) {
                    inner.queue.push_back(id.clone());
                }
            }
            snapshot_from(inner)
        })
    }

    pub fn clear(&self) -> PasteStackSnapshot {
        self.with_inner(|inner| {
            inner.queue.clear();
            snapshot_from(inner)
        })
    }

    pub fn remove_item(&self, id: &str) -> PasteStackSnapshot {
        self.with_inner(|inner| {
            inner.queue.retain(|existing| existing != id);
            snapshot_from(inner)
        })
    }

    pub fn pop_next(&self) -> (Option<String>, PasteStackSnapshot) {
        self.with_inner(|inner| {
            let next = if inner.fifo {
                inner.queue.pop_front()
            } else {
                inner.queue.pop_back()
            };
            (next, snapshot_from(inner))
        })
    }

    fn with_inner<R>(&self, f: impl FnOnce(&mut PasteStackInner) -> R) -> R {
        let mut guard = self.inner.lock().unwrap_or_else(|poisoned| {
            log::error!("paste stack mutex poisoned, recovering");
            poisoned.into_inner()
        });
        f(&mut guard)
    }
}

fn snapshot_from(inner: &PasteStackInner) -> PasteStackSnapshot {
    PasteStackSnapshot {
        enabled: inner.enabled,
        fifo: inner.fifo,
        count: inner.queue.len(),
        items: inner.queue.iter().cloned().collect(),
        previews: Vec::new(),
    }
}

/// 按当前出栈顺序（FIFO 从队首、LIFO 从队尾）为粘贴栈条目填充可读摘要预览。
pub async fn enrich_snapshot(
    pool: &SqlitePool,
    mut snapshot: PasteStackSnapshot,
) -> PasteStackSnapshot {
    if snapshot.items.is_empty() {
        snapshot.previews.clear();
        return snapshot;
    }

    let Ok(items) = list_items_by_ids(pool, &snapshot.items, ClipboardItemSort::UpdatedAt).await
    else {
        return snapshot;
    };
    let map: HashMap<String, _> = items.into_iter().map(|it| (it.id.clone(), it)).collect();

    let ordered_ids: Vec<String> = if snapshot.fifo {
        snapshot.items.clone()
    } else {
        snapshot.items.iter().rev().cloned().collect()
    };

    let mut previews = Vec::with_capacity(ordered_ids.len());
    for id in ordered_ids {
        let Some(item) = map.get(&id) else {
            continue;
        };
        let label = if item.is_sensitive {
            "••••••".to_owned()
        } else if let Some(note) = item
            .note
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            note.chars().take(60).collect()
        } else {
            match item.kind {
                ClipboardKind::Text => item
                    .summary
                    .as_deref()
                    .or(item.search_text.as_deref())
                    .unwrap_or(&item.content)
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(60)
                    .collect(),
                ClipboardKind::Image => match (item.width, item.height) {
                    (Some(w), Some(h)) => format!("[Image {w}×{h}]"),
                    _ => "[Image]".to_owned(),
                },
                ClipboardKind::Files => {
                    let first = item
                        .content
                        .lines()
                        .find(|l| !l.trim().is_empty())
                        .unwrap_or("");
                    let name = std::path::Path::new(first)
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or(first);
                    let count = item
                        .content
                        .lines()
                        .filter(|l| !l.trim().is_empty())
                        .count();
                    if count > 1 {
                        format!("{name} (+{})", count - 1)
                    } else {
                        name.to_owned()
                    }
                }
            }
        };
        previews.push(PasteStackPreviewItem {
            id,
            kind: item.kind,
            label,
            is_sensitive: item.is_sensitive,
        });
    }
    snapshot.previews = previews;
    snapshot
}

pub fn emit_updated(app: &AppHandle, snapshot: &PasteStackSnapshot) {
    if !snapshot.items.is_empty() && snapshot.previews.is_empty() {
        let app_handle = app.clone();
        let snapshot_owned = snapshot.clone();
        tauri::async_runtime::spawn(async move {
            let enriched = if let Some(db) = app_handle.try_state::<crate::db::DatabaseState>() {
                let pool = db.pool().await;
                enrich_snapshot(&pool, snapshot_owned).await
            } else {
                snapshot_owned
            };
            if let Err(err) = app_handle.emit(PASTE_STACK_UPDATED_EVENT, &enriched) {
                log::warn!("emit {PASTE_STACK_UPDATED_EVENT} failed: {err}");
            }
        });
        return;
    }
    if let Err(err) = app.emit(PASTE_STACK_UPDATED_EVENT, snapshot) {
        log::warn!("emit {PASTE_STACK_UPDATED_EVENT} failed: {err}");
    }
}

/// 当队列头部/尾部因删除不再存在时，跳过失效 id 取到首个仍存在数据库的条目。
pub async fn pop_next_existing_item(
    state: &PasteStackState,
    pool: &SqlitePool,
) -> crate::core::Result<(Option<crate::db::models::ClipboardItem>, PasteStackSnapshot)> {
    loop {
        let (candidate, snapshot) = state.pop_next();
        let Some(id) = candidate else {
            return Ok((None, snapshot));
        };
        if let Some(item) = find_item_by_id(pool, &id).await? {
            return Ok((Some(item), snapshot));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paste_stack_supports_fifo_and_lifo_without_duplicates() {
        let state = PasteStackState::new();
        assert!(state.push_if_enabled("ignored").is_none());

        state.push_items(&[
            "a".to_owned(),
            "b".to_owned(),
            "a".to_owned(),
            "c".to_owned(),
        ]);
        assert_eq!(state.snapshot().items, ["a", "b", "c"]);

        let (first, _) = state.pop_next();
        assert_eq!(first.as_deref(), Some("a"));

        state.set_fifo(false);
        let (last, snap) = state.pop_next();
        assert_eq!(last.as_deref(), Some("c"));
        assert_eq!(snap.items, ["b"]);
    }
}
