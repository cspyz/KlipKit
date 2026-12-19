use anyhow::Context;
use blake3::Hasher;
use chrono::{DateTime, Utc};
use sqlx::{FromRow, QueryBuilder, Sqlite, SqlitePool};

use crate::core::{AppError, Result};
use crate::db::models::{
    ClipboardGroupFilter, ClipboardItem, ClipboardItemQuery, ClipboardItemSelectionEntry,
    ClipboardItemSort, ClipboardKind, TrashedClipboardItem,
};

const SELECT_ITEM: &str = "SELECT id, kind, sub_kind, group_id, source_app_id, content, \
     content_hash, search_text, summary, file_types, size, width, height, use_count, is_favorite, is_pinned, \
     is_sensitive, platform, note, created_at, updated_at FROM clipboard_items";

/// 列表/单条刷新场景的精简 SELECT：text 类型条目的 `content` 与 `search_text` 一律置空，
/// 由前端用 `summary` 渲染。HTML/RTF/长纯文本可能很大（用户复制整段文档），
/// 整段过 IPC + 进 DOM 是这条链路最昂贵的一环；image/files 的 content 是
/// 文件名 / 路径列表，保留原值。预览/写回走 [`find_item_by_id`] 拿完整 content。
///
/// LEFT JOIN `clipboard_apps` 顺带把来源应用名 / 图标文件名带回，前端直接渲染，
/// 不再额外发 list_clipboard_apps + get_clipboard_app_icon_path 请求。
const LIST_SELECT_ITEM: &str = "SELECT clipboard_items.id, clipboard_items.kind, \
     clipboard_items.sub_kind, clipboard_items.group_id, clipboard_items.source_app_id, \
     CASE WHEN clipboard_items.kind = 'text' THEN '' ELSE clipboard_items.content END AS content, \
     clipboard_items.content_hash, \
     CASE WHEN clipboard_items.kind = 'text' THEN NULL ELSE clipboard_items.search_text END AS search_text, \
     clipboard_items.summary, clipboard_items.file_types, clipboard_items.size, \
     clipboard_items.width, clipboard_items.height, clipboard_items.use_count, \
     clipboard_items.is_favorite, clipboard_items.is_pinned, \
     clipboard_items.is_sensitive, \
     clipboard_items.platform, clipboard_items.note, \
     clipboard_items.created_at, clipboard_items.updated_at, \
     clipboard_apps.name AS source_app_name, \
     clipboard_apps.icon_file AS source_app_icon_file \
     FROM clipboard_items \
     LEFT JOIN clipboard_apps ON clipboard_apps.id = clipboard_items.source_app_id";

/// 入库去重的结果：`id` 为生效行的主键（命中时是已有行，未命中时是新插入行），
/// `deduplicated` 表示是否命中了已有内容（命中则只 `use_count + 1` 未插入新行）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpsertResult {
    pub id: String,
    pub deduplicated: bool,
}

/// 计算去重指纹：`blake3("<kind>:<content>")`。
/// 加 `kind` 前缀，避免 text 与 files 恰好同串内容被误判为重复。
/// text 直接哈希内容串即可；image/files 的 `content` 是落盘引用/路径，
/// 调用方持有原始字节时可改为对原始内容字节哈希后写入 `content_hash`。
pub fn content_hash(kind: ClipboardKind, content: &str) -> String {
    let mut hasher = Hasher::new();
    hasher.update(kind_tag(kind).as_bytes());
    hasher.update(b":");
    hasher.update(content.as_bytes());
    hasher.finalize().to_hex().to_string()
}

fn kind_tag(kind: ClipboardKind) -> &'static str {
    match kind {
        ClipboardKind::Text => "text",
        ClipboardKind::Image => "image",
        ClipboardKind::Files => "files",
    }
}

/// 入库主入口：按 `item.content_hash` 去重。
/// 命中已有记录 → 复用 [`increment_item_use_count`] 累加并刷新 `updated_at`，不插入新行；
/// 未命中 → 调用 [`insert_item`] 插入。返回生效行 id 与是否去重。
pub async fn upsert_item(pool: &SqlitePool, item: &ClipboardItem) -> Result<UpsertResult> {
    if let Some(existing) = find_item_by_content_hash(pool, &item.content_hash).await? {
        increment_item_use_count(pool, &existing.id).await?;
        return Ok(UpsertResult {
            id: existing.id,
            deduplicated: true,
        });
    }

    insert_item(pool, item).await?;
    Ok(UpsertResult {
        id: item.id.clone(),
        deduplicated: false,
    })
}

/// 按 `content_hash` 查最近一条未删除的同内容记录（命中 `idx_clipboard_items_content_hash` 索引）。
pub async fn find_item_by_content_hash(
    pool: &SqlitePool,
    hash: &str,
) -> Result<Option<ClipboardItem>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(SELECT_ITEM);
    qb.push(" WHERE deleted_at IS NULL AND content_hash = ")
        .push_bind(hash.to_owned())
        .push(" ORDER BY created_at DESC LIMIT 1");

    let item = qb
        .build_query_as::<ClipboardItem>()
        .fetch_optional(pool)
        .await
        .context("failed to find clipboard item by content_hash")?;
    Ok(item)
}

/// 插入一条剪贴板记录（不做去重；去重请走 [`upsert_item`]）。
pub async fn insert_item(pool: &SqlitePool, item: &ClipboardItem) -> Result<()> {
    sqlx::query(
        "INSERT INTO clipboard_items \
         (id, kind, sub_kind, group_id, source_app_id, content, content_hash, search_text, \
          summary, file_types, size, width, height, use_count, is_favorite, is_pinned, is_sensitive, platform, note, \
          created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(item.id.as_str())
    .bind(item.kind)
    .bind(item.sub_kind)
    .bind(item.group_id.as_deref())
    .bind(item.source_app_id.as_deref())
    .bind(item.content.as_str())
    .bind(item.content_hash.as_str())
    .bind(item.search_text.as_deref())
    .bind(item.summary.as_deref())
    .bind(item.file_types.as_deref())
    .bind(item.size)
    .bind(item.width)
    .bind(item.height)
    .bind(item.use_count)
    .bind(item.is_favorite)
    .bind(item.is_pinned)
    .bind(item.is_sensitive)
    .bind(item.platform)
    .bind(item.note.as_deref())
    .bind(item.created_at)
    .bind(item.updated_at)
    .execute(pool)
    .await
    .context("failed to insert clipboard item")?;
    Ok(())
}

/// 仅返回项的轻量查询：生产路径走 [`query_items_page`]（顺带返回 total），
/// 本函数留给单元测试做断言。
#[cfg(test)]
pub async fn query_items(pool: &SqlitePool, q: &ClipboardItemQuery) -> Result<Vec<ClipboardItem>> {
    if q.regex {
        let (items, _) = query_items_page(pool, q).await?;
        return Ok(items);
    }
    fetch_items(pool, q, KeywordFilter::from_keyword(q.keyword.as_deref())).await
}

/// 列表 + 总数一次返回，供命令层组装 [`ClipboardItemPage`]：
/// 一次 IPC 拿到「本页项 / 当前过滤下的总数 / 是否还有下一页」。
/// - `q.regex == true`：先按其余过滤条件拉取候选行并用忽略大小写的正则匹配；
/// - `q.regex == false`：≥3 字符走 FTS5（trigram），1–2 字符走 `LIKE '%kw%'`。
pub async fn query_items_page(
    pool: &SqlitePool,
    q: &ClipboardItemQuery,
) -> Result<(Vec<ClipboardItem>, i64)> {
    if q.regex {
        if let Some(pattern) = q
            .keyword
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return query_items_page_regex(pool, q, pattern).await;
        }
    }

    let keyword = KeywordFilter::from_keyword(q.keyword.as_deref());
    let items = fetch_items(pool, q, keyword.clone()).await?;
    let total = fetch_items_count(pool, q, keyword).await?;
    Ok((items, total))
}

/// 按 `id` 查找单条未删除记录，不存在或已在回收站时返回 `None`。
pub async fn find_item_by_id(pool: &SqlitePool, id: &str) -> Result<Option<ClipboardItem>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(SELECT_ITEM);
    qb.push(" WHERE deleted_at IS NULL AND id = ")
        .push_bind(id.to_owned());

    let item = qb
        .build_query_as::<ClipboardItem>()
        .fetch_optional(pool)
        .await
        .context("failed to find clipboard item by id")?;
    Ok(item)
}

/// 查询指定分组内全部媒体记录（仅 `image` 和 `files`），按指定排序规则返回完整字段。
/// 不做分页截断，供分组本地导出使用；跳过 `text` 记录以免加载大段富文本。
pub async fn list_group_media_items(
    pool: &SqlitePool,
    group_id: &str,
    sort: ClipboardItemSort,
) -> Result<Vec<ClipboardItem>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(SELECT_ITEM);
    qb.push(" WHERE clipboard_items.deleted_at IS NULL AND clipboard_items.group_id = ")
        .push_bind(group_id.to_owned())
        .push(" AND clipboard_items.kind IN ('image', 'files')");
    push_order_clause(&mut qb, sort);

    let items = qb
        .build_query_as::<ClipboardItem>()
        .fetch_all(pool)
        .await
        .context("failed to list clipboard group media items")?;
    Ok(items)
}

/// 按 id 集合查询媒体记录（仅 `image` 和 `files`），自动去重并按指定排序规则返回完整字段。
pub async fn list_media_items_by_ids(
    pool: &SqlitePool,
    ids: &[String],
    sort: ClipboardItemSort,
) -> Result<Vec<ClipboardItem>> {
    use std::collections::HashSet;

    let mut seen = HashSet::with_capacity(ids.len());
    let unique_ids: Vec<&str> = ids
        .iter()
        .map(String::as_str)
        .filter(|id| seen.insert(*id))
        .collect();

    if unique_ids.is_empty() {
        return Ok(Vec::new());
    }

    let mut items = Vec::new();
    for chunk in unique_ids.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(SELECT_ITEM);
        qb.push(
            " WHERE clipboard_items.deleted_at IS NULL AND clipboard_items.kind IN ('image', 'files') AND clipboard_items.id IN (",
        );
        let mut separated = qb.separated(", ");
        for id in chunk {
            separated.push_bind((*id).to_owned());
        }
        qb.push(")");

        let mut batch = qb
            .build_query_as::<ClipboardItem>()
            .fetch_all(pool)
            .await
            .context("failed to list selected clipboard media items")?;
        items.append(&mut batch);
    }

    items.sort_by(|a, b| {
        b.is_pinned
            .cmp(&a.is_pinned)
            .then_with(|| match sort {
                ClipboardItemSort::CreatedAt => b.created_at.cmp(&a.created_at),
                ClipboardItemSort::UpdatedAt => b
                    .updated_at
                    .cmp(&a.updated_at)
                    .then_with(|| b.created_at.cmp(&a.created_at)),
                ClipboardItemSort::UseCount => b
                    .use_count
                    .cmp(&a.use_count)
                    .then_with(|| b.created_at.cmp(&a.created_at)),
            })
            .then_with(|| a.id.cmp(&b.id))
    });

    Ok(items)
}

/// 按 id 集合查询全部条目（不限 `kind`），自动去重并按指定排序规则返回完整字段。
/// 主要供多选拖出等多条目合并写入或预览构造复用。
pub async fn list_items_by_ids(
    pool: &SqlitePool,
    ids: &[String],
    sort: ClipboardItemSort,
) -> Result<Vec<ClipboardItem>> {
    use std::collections::HashSet;

    let mut seen = HashSet::with_capacity(ids.len());
    let unique_ids: Vec<&str> = ids
        .iter()
        .map(String::as_str)
        .filter(|id| seen.insert(*id))
        .collect();

    if unique_ids.is_empty() {
        return Ok(Vec::new());
    }

    let mut items = Vec::new();
    for chunk in unique_ids.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(SELECT_ITEM);
        qb.push(" WHERE clipboard_items.deleted_at IS NULL AND clipboard_items.id IN (");
        let mut separated = qb.separated(", ");
        for id in chunk {
            separated.push_bind((*id).to_owned());
        }
        qb.push(")");

        let mut batch = qb
            .build_query_as::<ClipboardItem>()
            .fetch_all(pool)
            .await
            .context("failed to list clipboard items by ids")?;
        items.append(&mut batch);
    }

    items.sort_by(|a, b| {
        b.is_pinned
            .cmp(&a.is_pinned)
            .then_with(|| match sort {
                ClipboardItemSort::CreatedAt => b.created_at.cmp(&a.created_at),
                ClipboardItemSort::UpdatedAt => b
                    .updated_at
                    .cmp(&a.updated_at)
                    .then_with(|| b.created_at.cmp(&a.created_at)),
                ClipboardItemSort::UseCount => b
                    .use_count
                    .cmp(&a.use_count)
                    .then_with(|| b.created_at.cmp(&a.created_at)),
            })
            .then_with(|| a.id.cmp(&b.id))
    });

    Ok(items)
}

/// 按 `id` 查找单条记录的「列表视图」副本——与 [`fetch_items`] 走同款 [`LIST_SELECT_ITEM`] 裁剪：
/// text 类型条目的 `content` / `search_text` 一律置空，由前端用 `summary` 渲染。
/// 供前端响应 `clipboard://updated` 事件时按 id 拉取使用，避免事件驱动刷新整页 refetch
/// 时回传整段 HTML/RTF。需要完整 `content` 的写回 / 预览路径请走 [`find_item_by_id`]。
pub async fn find_item_for_list_by_id(
    pool: &SqlitePool,
    id: &str,
) -> Result<Option<ClipboardItem>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(LIST_SELECT_ITEM);
    qb.push(" WHERE clipboard_items.deleted_at IS NULL AND clipboard_items.id = ")
        .push_bind(id.to_owned());

    let item = qb
        .build_query_as::<ClipboardItem>()
        .fetch_optional(pool)
        .await
        .context("failed to find clipboard item (list view) by id")?;
    Ok(item)
}

/// 翻转 `is_favorite`（收藏 / 取消收藏），返回翻转后的新状态。
pub async fn toggle_item_favorite(pool: &SqlitePool, id: &str) -> Result<bool> {
    let new_value: bool = sqlx::query_scalar(
        "UPDATE clipboard_items SET is_favorite = NOT is_favorite WHERE id = ? RETURNING is_favorite",
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .context("failed to toggle clipboard item favorite")?;
    Ok(new_value)
}

/// 幂等地将 `is_favorite` 置为 true（已收藏的无变化）。auto-favorite 场景用。
pub async fn mark_item_favorite(pool: &SqlitePool, id: &str) -> Result<()> {
    sqlx::query("UPDATE clipboard_items SET is_favorite = 1 WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .context("failed to mark clipboard item favorite")?;
    Ok(())
}

/// 翻转 `is_pinned`（置顶 / 取消置顶），返回翻转后的新状态。
pub async fn toggle_item_pinned(pool: &SqlitePool, id: &str) -> Result<bool> {
    let new_value: bool = sqlx::query_scalar(
        "UPDATE clipboard_items SET is_pinned = NOT is_pinned WHERE id = ? RETURNING is_pinned",
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .context("failed to toggle clipboard item pinned")?;
    Ok(new_value)
}

/// 更新备注，传 `None` 清空备注。
pub async fn update_item_note(pool: &SqlitePool, id: &str, note: Option<&str>) -> Result<()> {
    sqlx::query("UPDATE clipboard_items SET note = ? WHERE id = ?")
        .bind(note)
        .bind(id)
        .execute(pool)
        .await
        .context("failed to update clipboard item note")?;
    Ok(())
}

/// 文本条目批量导出 / 合集导出的轻量行数据。
#[derive(Debug, Clone, FromRow)]
pub struct ExportTextItemRow {
    pub sub_kind: Option<super::models::ClipboardSubKind>,
    pub content: String,
    pub note: Option<String>,
    pub created_at: DateTime<Utc>,
    pub source_app_name: Option<String>,
}

/// 可用于图片查看器翻页过滤的轻量条目。
#[derive(Debug, Clone, FromRow)]
pub struct ViewableImageCandidate {
    pub id: String,
    pub kind: ClipboardKind,
    pub content: String,
}

/// 文件清理检测所需的轻量条目。
#[derive(Debug, Clone, FromRow)]
pub struct FileItemCleanupRow {
    pub id: String,
    pub content: String,
    pub is_pinned: bool,
}

/// 大图压缩与清理候选条目。
#[derive(Debug, Clone, FromRow)]
pub struct LargeImageCleanupRow {
    pub id: String,
    pub content: String,
    pub size: i64,
}

/// 更新文本条目的入参载荷。
pub struct UpdateItemContentInput<'a> {
    pub id: &'a str,
    pub content: &'a str,
    pub sub_kind: Option<super::models::ClipboardSubKind>,
    pub search_text: Option<&'a str>,
    pub summary: Option<&'a str>,
    pub size: i64,
    pub is_sensitive: bool,
}

/// 就地更新文本条目的正文、子类型、搜索索引、摘要与字节长度，并同步更新 `content_hash` 与 `updated_at`。
/// 若目标内容与另一条同类型记录的 `content_hash` 冲突，返回可读错误而非数据库唯一约束崩溃。
pub async fn update_item_content(
    pool: &SqlitePool,
    input: UpdateItemContentInput<'_>,
) -> Result<()> {
    let new_hash = content_hash(ClipboardKind::Text, input.content);
    let duplicate: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM clipboard_items WHERE deleted_at IS NULL AND kind = 'text' AND content_hash = ? AND id <> ? LIMIT 1",
    )
    .bind(&new_hash)
    .bind(input.id)
    .fetch_optional(pool)
    .await
    .context("failed to check duplicate clipboard content on update")?;
    if duplicate.is_some() {
        return Err(AppError::Clipboard(
            "clipboard history already contains an item with the same text".to_owned(),
        ));
    }

    let result = sqlx::query(
        "UPDATE clipboard_items \
         SET content = ?, content_hash = ?, sub_kind = ?, search_text = ?, summary = ?, \
             size = ?, is_sensitive = ?, updated_at = ? \
         WHERE deleted_at IS NULL AND id = ?",
    )
    .bind(input.content)
    .bind(new_hash)
    .bind(input.sub_kind)
    .bind(input.search_text)
    .bind(input.summary)
    .bind(input.size)
    .bind(input.is_sensitive)
    .bind(Utc::now())
    .bind(input.id)
    .execute(pool)
    .await
    .context("failed to update clipboard item content")?;

    if result.rows_affected() == 0 {
        return Err(AppError::Clipboard(format!(
            "clipboard item not found: {}",
            input.id
        )));
    }
    Ok(())
}

/// 更新后台索引生成的 `search_text`（例如离线图片 OCR 结果），不改写 `updated_at` 以保持列表顺序稳定。
pub async fn update_item_search_text(
    pool: &SqlitePool,
    id: &str,
    search_text: Option<&str>,
) -> Result<()> {
    sqlx::query("UPDATE clipboard_items SET search_text = ? WHERE id = ?")
        .bind(search_text)
        .bind(id)
        .execute(pool)
        .await
        .context("failed to update clipboard item search_text")?;
    Ok(())
}

/// 当大图被压缩并生成新的落盘 PNG 时，原子替换条目的文件引用、尺寸与字节数。
/// 若新哈希已在其他条目中存在则返回 `Ok(false)` 交由调用方避免唯一索引冲突。
pub async fn update_item_compressed_image(
    pool: &SqlitePool,
    id: &str,
    new_file_name: &str,
    size: i64,
    width: i64,
    height: i64,
) -> Result<bool> {
    let new_hash = content_hash(ClipboardKind::Image, new_file_name);
    let duplicate: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM clipboard_items WHERE deleted_at IS NULL AND kind = 'image' AND content_hash = ? AND id <> ? LIMIT 1",
    )
    .bind(&new_hash)
    .bind(id)
    .fetch_optional(pool)
    .await
    .context("failed to check duplicate image hash on compress")?;
    if duplicate.is_some() {
        return Ok(false);
    }

    let result = sqlx::query(
        "UPDATE clipboard_items \
         SET content = ?, content_hash = ?, size = ?, width = ?, height = ? \
         WHERE deleted_at IS NULL AND id = ?",
    )
    .bind(new_file_name)
    .bind(new_hash)
    .bind(size)
    .bind(width)
    .bind(height)
    .bind(id)
    .execute(pool)
    .await
    .context("failed to update compressed image metadata")?;

    Ok(result.rows_affected() > 0)
}

/// 按当前查询条件与排序规则列出所有可翻页的图片 / 文件候选（由调用方按文件扩展名收窄单图文件）。
pub async fn list_viewable_image_candidates(
    pool: &SqlitePool,
    q: &ClipboardItemQuery,
) -> Result<Vec<ViewableImageCandidate>> {
    let regex_filter = if q.regex {
        compile_search_regex(q.keyword.as_deref())?
    } else {
        None
    };

    if let Some(re) = regex_filter {
        #[derive(FromRow)]
        struct CandidateWithText {
            id: String,
            kind: ClipboardKind,
            content: String,
            search_text: Option<String>,
            note: Option<String>,
        }
        let mut rqb: QueryBuilder<Sqlite> = QueryBuilder::new(
            "SELECT clipboard_items.id, clipboard_items.kind, clipboard_items.content, \
             clipboard_items.search_text, clipboard_items.note \
             FROM clipboard_items WHERE (clipboard_items.kind = 'image' OR clipboard_items.kind = 'files')",
        );
        push_filter_clauses(&mut rqb, q, &KeywordFilter::None);
        push_order_clause(&mut rqb, q.sort);
        rqb.push(", clipboard_items.id DESC LIMIT 2000");

        let rows = rqb
            .build_query_as::<CandidateWithText>()
            .fetch_all(pool)
            .await
            .context("failed to list viewable image candidates (regex)")?;
        return Ok(rows
            .into_iter()
            .filter(|r| {
                row_matches_regex(
                    &re,
                    r.kind,
                    r.search_text.as_deref(),
                    &r.content,
                    r.note.as_deref(),
                )
            })
            .map(|r| ViewableImageCandidate {
                id: r.id,
                kind: r.kind,
                content: r.content,
            })
            .collect());
    }

    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
        "SELECT clipboard_items.id, clipboard_items.kind, clipboard_items.content \
         FROM clipboard_items WHERE (clipboard_items.kind = 'image' OR clipboard_items.kind = 'files')",
    );
    let keyword = KeywordFilter::from_keyword(q.keyword.as_deref());
    push_filter_clauses(&mut qb, q, &keyword);
    push_order_clause(&mut qb, q.sort);
    qb.push(", clipboard_items.id DESC LIMIT 2000");

    let rows = qb
        .build_query_as::<ViewableImageCandidate>()
        .fetch_all(pool)
        .await
        .context("failed to list viewable image candidates")?;
    Ok(rows)
}

/// 列出指定分组（或全部文本条目）下的未删除文本记录，供一键导出 Markdown / TXT 使用。
pub async fn list_group_text_items(
    pool: &SqlitePool,
    group_id: Option<&str>,
) -> Result<Vec<ExportTextItemRow>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
        "SELECT clipboard_items.sub_kind, clipboard_items.content, \
         clipboard_items.note, clipboard_items.created_at, \
         clipboard_apps.name AS source_app_name \
         FROM clipboard_items \
         LEFT JOIN clipboard_apps ON clipboard_apps.id = clipboard_items.source_app_id \
         WHERE clipboard_items.deleted_at IS NULL AND clipboard_items.kind = 'text' AND clipboard_items.is_sensitive = 0",
    );
    if let Some(gid) = group_id {
        qb.push(" AND clipboard_items.group_id = ").push_bind(gid);
    }
    qb.push(
        " ORDER BY clipboard_items.is_pinned DESC, clipboard_items.updated_at DESC, clipboard_items.id DESC LIMIT 5000",
    );

    let rows = qb
        .build_query_as::<ExportTextItemRow>()
        .fetch_all(pool)
        .await
        .context("failed to list group text items")?;
    Ok(rows)
}

/// 按 id 集合查询非敏感文本条目（仅活动记录），按用户选择的顺序（若传 `preserve_order = true` 则按入参 id 顺序）返回导出行。
pub async fn list_text_items_by_ids(
    pool: &SqlitePool,
    ids: &[String],
) -> Result<Vec<ExportTextItemRow>> {
    use std::collections::{HashMap, HashSet};

    let mut seen = HashSet::with_capacity(ids.len());
    let unique_ids: Vec<&str> = ids
        .iter()
        .map(String::as_str)
        .filter(|id| seen.insert(*id))
        .collect();
    if unique_ids.is_empty() {
        return Ok(Vec::new());
    }

    #[derive(FromRow)]
    struct ExportRowWithId {
        id: String,
        sub_kind: Option<super::models::ClipboardSubKind>,
        content: String,
        note: Option<String>,
        created_at: DateTime<Utc>,
        source_app_name: Option<String>,
    }

    let mut map: HashMap<String, ExportTextItemRow> = HashMap::new();
    for chunk in unique_ids.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
            "SELECT clipboard_items.id, clipboard_items.sub_kind, clipboard_items.content, \
             clipboard_items.note, clipboard_items.created_at, \
             clipboard_apps.name AS source_app_name \
             FROM clipboard_items \
             LEFT JOIN clipboard_apps ON clipboard_apps.id = clipboard_items.source_app_id \
             WHERE clipboard_items.deleted_at IS NULL \
               AND clipboard_items.kind = 'text' \
               AND clipboard_items.is_sensitive = 0 \
               AND clipboard_items.id IN (",
        );
        let mut sep = qb.separated(", ");
        for id in chunk {
            sep.push_bind((*id).to_owned());
        }
        qb.push(")");

        let batch = qb
            .build_query_as::<ExportRowWithId>()
            .fetch_all(pool)
            .await
            .context("failed to list selected text items for export")?;
        for r in batch {
            map.insert(
                r.id,
                ExportTextItemRow {
                    sub_kind: r.sub_kind,
                    content: r.content,
                    note: r.note,
                    created_at: r.created_at,
                    source_app_name: r.source_app_name,
                },
            );
        }
    }

    let mut ordered = Vec::with_capacity(unique_ids.len());
    for id in unique_ids {
        if let Some(row) = map.remove(id) {
            ordered.push(row);
        }
    }
    Ok(ordered)
}

/// 列出全部活动历史条目，供「应用自动归类规则到现有历史」使用。
pub async fn list_active_items_for_auto_group(
    pool: &SqlitePool,
    only_ungrouped: bool,
) -> Result<Vec<ClipboardItem>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(SELECT_ITEM);
    qb.push(" WHERE deleted_at IS NULL");
    if only_ungrouped {
        qb.push(" AND group_id IS NULL");
    }
    qb.push(" ORDER BY created_at DESC LIMIT 10000");

    qb.build_query_as::<ClipboardItem>()
        .fetch_all(pool)
        .await
        .context("failed to list items for auto-group rules")
        .map_err(Into::into)
}

/// 列出全部文件类记录（未删除），用于失效文件路径扫描清理。
pub async fn list_all_file_items(pool: &SqlitePool) -> Result<Vec<FileItemCleanupRow>> {
    let rows = sqlx::query_as::<_, FileItemCleanupRow>(
        "SELECT id, content, is_pinned FROM clipboard_items WHERE deleted_at IS NULL AND kind = 'files'",
    )
    .fetch_all(pool)
    .await
    .context("failed to list file items for cleanup")?;
    Ok(rows)
}

/// 列出体积大于等于 `min_size_bytes` 的未删除图片记录，按字节数降序排列。
pub async fn list_large_image_items(
    pool: &SqlitePool,
    min_size_bytes: i64,
) -> Result<Vec<LargeImageCleanupRow>> {
    let rows = sqlx::query_as::<_, LargeImageCleanupRow>(
        "SELECT id, content, COALESCE(size, 0) AS size \
         FROM clipboard_items \
         WHERE deleted_at IS NULL AND kind = 'image' AND COALESCE(size, 0) >= ? \
         ORDER BY COALESCE(size, 0) DESC",
    )
    .bind(min_size_bytes.max(0))
    .fetch_all(pool)
    .await
    .context("failed to list large image items")?;
    Ok(rows)
}

/// 返回库里当前全部被引用的图片文件名集合，供孤儿图清理比对。
pub async fn list_all_image_file_names(
    pool: &SqlitePool,
) -> Result<std::collections::HashSet<String>> {
    let rows: Vec<(String,)> =
        sqlx::query_as("SELECT content FROM clipboard_items WHERE kind = 'image'")
            .fetch_all(pool)
            .await
            .context("failed to list image file names")?;
    Ok(rows.into_iter().map(|(name,)| name).collect())
}

/// 更新条目所属分组；不刷新 `updated_at`，避免污染最近使用排序。
pub async fn update_item_group(pool: &SqlitePool, id: &str, group_id: Option<&str>) -> Result<()> {
    sqlx::query("UPDATE clipboard_items SET group_id = ? WHERE id = ?")
        .bind(group_id)
        .bind(id)
        .execute(pool)
        .await
        .context("failed to update clipboard item group")?;
    Ok(())
}

/// 批量更新条目所属分组；分片执行且不刷新 `updated_at`，返回受影响行数。
pub async fn update_items_group(
    pool: &SqlitePool,
    ids: &[String],
    group_id: Option<&str>,
) -> Result<u64> {
    if ids.is_empty() {
        return Ok(0);
    }

    let mut updated = 0u64;
    for chunk in ids.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> =
            QueryBuilder::new("UPDATE clipboard_items SET group_id = ");
        qb.push_bind(group_id.map(str::to_owned))
            .push(" WHERE id IN (");
        let mut separated = qb.separated(", ");
        for id in chunk {
            separated.push_bind(id.clone());
        }
        qb.push(")");

        let result = qb
            .build()
            .execute(pool)
            .await
            .context("failed to update clipboard items group")?;
        updated += result.rows_affected();
    }

    Ok(updated)
}

/// 批量设置条目收藏状态；分片执行，返回受影响行数。
pub async fn set_items_favorite(
    pool: &SqlitePool,
    ids: &[String],
    is_favorite: bool,
) -> Result<u64> {
    if ids.is_empty() {
        return Ok(0);
    }

    let mut updated = 0u64;
    for chunk in ids.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> =
            QueryBuilder::new("UPDATE clipboard_items SET is_favorite = ");
        qb.push_bind(is_favorite).push(" WHERE id IN (");
        let mut separated = qb.separated(", ");
        for id in chunk {
            separated.push_bind(id.clone());
        }
        qb.push(")");

        let result = qb
            .build()
            .execute(pool)
            .await
            .context("failed to set clipboard items favorite")?;
        updated += result.rows_affected();
    }

    Ok(updated)
}

/// `use_count + 1` 并刷新 `updated_at`（命中去重时复用）。
pub async fn increment_item_use_count(pool: &SqlitePool, id: &str) -> Result<()> {
    sqlx::query(
        "UPDATE clipboard_items SET use_count = use_count + 1, updated_at = ? WHERE id = ?",
    )
    .bind(Utc::now())
    .bind(id)
    .execute(pool)
    .await
    .context("failed to increment clipboard item use_count")?;
    Ok(())
}

/// 软删除单条未删除记录（移入回收站，保留文件供撤销或回收站还原）。返回是否实际变更。
pub async fn soft_delete_item(pool: &SqlitePool, id: &str) -> Result<bool> {
    let res = sqlx::query(
        "UPDATE clipboard_items SET deleted_at = ? WHERE deleted_at IS NULL AND id = ?",
    )
    .bind(Utc::now())
    .bind(id)
    .execute(pool)
    .await
    .context("failed to soft delete clipboard item")?;
    Ok(res.rows_affected() > 0)
}

/// 批量软删除未删除记录（移入回收站），返回实际进入回收站的 id 列表。
pub async fn soft_delete_items(pool: &SqlitePool, ids: &[String]) -> Result<Vec<String>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }

    let now = Utc::now();
    let mut moved = Vec::new();
    for chunk in ids.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> =
            QueryBuilder::new("UPDATE clipboard_items SET deleted_at = ");
        qb.push_bind(now)
            .push(" WHERE deleted_at IS NULL AND id IN (");
        let mut sep = qb.separated(", ");
        for id in chunk {
            sep.push_bind(id);
        }
        qb.push(") RETURNING id");

        let rows: Vec<(String,)> = qb
            .build_query_as()
            .fetch_all(pool)
            .await
            .context("failed to soft delete clipboard items")?;
        moved.extend(rows.into_iter().map(|(id,)| id));
    }

    Ok(moved)
}

/// 从回收站还原指定 id 列表条目，返回实际恢复的 id 列表。
pub async fn restore_deleted_items(pool: &SqlitePool, ids: &[String]) -> Result<Vec<String>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }

    let mut restored = Vec::new();
    for chunk in ids.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
            "UPDATE clipboard_items SET deleted_at = NULL WHERE deleted_at IS NOT NULL AND id IN (",
        );
        let mut sep = qb.separated(", ");
        for id in chunk {
            sep.push_bind(id);
        }
        qb.push(") RETURNING id");

        let rows: Vec<(String,)> = qb
            .build_query_as()
            .fetch_all(pool)
            .await
            .context("failed to restore deleted clipboard items")?;
        restored.extend(rows.into_iter().map(|(id,)| id));
    }

    Ok(restored)
}

/// 分页查询回收站条目（按 `deleted_at` 倒序）。
pub async fn list_trashed_items(
    pool: &SqlitePool,
    limit: i64,
    offset: i64,
) -> Result<(Vec<TrashedClipboardItem>, i64)> {
    let rows = sqlx::query_as::<_, TrashedClipboardItem>(
        "SELECT clipboard_items.id, clipboard_items.kind, clipboard_items.sub_kind, \
         CASE WHEN clipboard_items.kind = 'text' THEN COALESCE(clipboard_items.summary, '') ELSE clipboard_items.content END AS content, \
         clipboard_items.summary, clipboard_items.size, clipboard_items.width, clipboard_items.height, \
         clipboard_items.is_sensitive, clipboard_items.note, clipboard_items.deleted_at, \
         clipboard_apps.name AS source_app_name \
         FROM clipboard_items \
         LEFT JOIN clipboard_apps ON clipboard_apps.id = clipboard_items.source_app_id \
         WHERE clipboard_items.deleted_at IS NOT NULL \
         ORDER BY clipboard_items.deleted_at DESC, clipboard_items.id DESC \
         LIMIT ? OFFSET ?",
    )
    .bind(limit.max(1))
    .bind(offset.max(0))
    .fetch_all(pool)
    .await
    .context("failed to list trashed clipboard items")?;

    let total = count_trashed_items(pool).await?;
    Ok((rows, total))
}

/// 统计当前回收站中的条目数量。
pub async fn count_trashed_items(pool: &SqlitePool) -> Result<i64> {
    let count: (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM clipboard_items WHERE deleted_at IS NOT NULL")
            .fetch_one(pool)
            .await
            .context("failed to count trashed clipboard items")?;
    Ok(count.0)
}

/// 彻底删除回收站中指定的条目。
pub async fn purge_trashed_items(pool: &SqlitePool, ids: &[String]) -> Result<CleanupOutcome> {
    let mut outcome = CleanupOutcome::default();
    if ids.is_empty() {
        return Ok(outcome);
    }

    for chunk in ids.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
            "DELETE FROM clipboard_items WHERE deleted_at IS NOT NULL AND id IN (",
        );
        let mut separated = qb.separated(", ");
        for id in chunk {
            separated.push_bind(id);
        }
        qb.push(") RETURNING kind, content");

        let rows = qb
            .build_query_as::<(ClipboardKind, String)>()
            .fetch_all(pool)
            .await
            .context("failed to purge trashed clipboard items")?;
        absorb_deleted(&mut outcome, rows);
    }

    Ok(outcome)
}

/// 一键清空回收站内全部条目。
pub async fn empty_trash(pool: &SqlitePool) -> Result<CleanupOutcome> {
    let rows = sqlx::query_as::<_, (ClipboardKind, String)>(
        "DELETE FROM clipboard_items WHERE deleted_at IS NOT NULL RETURNING kind, content",
    )
    .fetch_all(pool)
    .await
    .context("failed to empty trash")?;
    let mut outcome = CleanupOutcome::default();
    absorb_deleted(&mut outcome, rows);
    Ok(outcome)
}

/// 清理回收站中已超过保留截止时间（例如 7 天前删除）的条目。
pub async fn purge_expired_trash(
    pool: &SqlitePool,
    older_than: DateTime<Utc>,
) -> Result<CleanupOutcome> {
    let rows = sqlx::query_as::<_, (ClipboardKind, String)>(
        "DELETE FROM clipboard_items WHERE deleted_at IS NOT NULL AND deleted_at < ? RETURNING kind, content",
    )
    .bind(older_than)
    .fetch_all(pool)
    .await
    .context("failed to purge expired trashed clipboard items")?;
    let mut outcome = CleanupOutcome::default();
    absorb_deleted(&mut outcome, rows);
    Ok(outcome)
}

/// 过滤候选图片文件名：仅保留当前在 `clipboard_items`（含活跃与回收站）中已无任何引用的文件，
/// 确保硬删除某一行时不会误删回收站或重复副本仍在使用的图片资源。
pub async fn unreferenced_image_files(
    pool: &SqlitePool,
    candidates: &[String],
) -> Result<Vec<String>> {
    use std::collections::HashSet;

    let unique: Vec<String> = candidates
        .iter()
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if unique.is_empty() {
        return Ok(Vec::new());
    }

    let mut still_referenced: HashSet<String> = HashSet::new();
    for chunk in unique.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
            "SELECT content FROM clipboard_items WHERE kind = 'image' AND content IN (",
        );
        let mut sep = qb.separated(", ");
        for name in chunk {
            sep.push_bind(name);
        }
        qb.push(")");

        let rows: Vec<(String,)> = qb
            .build_query_as()
            .fetch_all(pool)
            .await
            .context("failed to check remaining image references")?;
        for (name,) in rows {
            still_referenced.insert(name);
        }
    }

    Ok(unique
        .into_iter()
        .filter(|name| !still_referenced.contains(name))
        .collect())
}

/// 删除单条记录。若删除的是图片记录，返回其落盘文件名（`<hash>.png`），供调用方删图；
/// 否则返回 `None`。记录不存在时也返回 `None`。
///
/// 保留作永久硬删除底层操作（常规删除已迁移到 [`soft_delete_item`]）。
#[cfg_attr(not(test), allow(dead_code))]
pub async fn delete_item(pool: &SqlitePool, id: &str) -> Result<Option<String>> {
    let row = sqlx::query_as::<_, (ClipboardKind, String)>(
        "DELETE FROM clipboard_items WHERE id = ? RETURNING kind, content",
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .context("failed to delete clipboard item")?;
    Ok(row.and_then(|(kind, content)| image_file_name(kind, content)))
}

/// 取被删行里需要连带删除的图片文件名：kind 为 image 时 `content` 即文件名，否则 `None`。
fn image_file_name(kind: ClipboardKind, content: String) -> Option<String> {
    (kind == ClipboardKind::Image).then_some(content)
}

/// 批量永久删除并返回实际删除行数与图片文件名；分片执行避免超过 SQLite 参数上限。
#[cfg_attr(not(test), allow(dead_code))]
pub async fn delete_items(pool: &SqlitePool, ids: &[String]) -> Result<CleanupOutcome> {
    let mut outcome = CleanupOutcome::default();
    if ids.is_empty() {
        return Ok(outcome);
    }

    for chunk in ids.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> =
            QueryBuilder::new("DELETE FROM clipboard_items WHERE id IN (");
        let mut separated = qb.separated(", ");
        for id in chunk {
            separated.push_bind(id);
        }
        qb.push(") RETURNING kind, content");

        let rows = qb
            .build_query_as::<(ClipboardKind, String)>()
            .fetch_all(pool)
            .await
            .context("failed to delete clipboard items")?;
        absorb_deleted(&mut outcome, rows);
    }

    Ok(outcome)
}

/// 历史清理的结果：删除行数 + 其中图片记录的落盘文件名（供调用方删图）。
#[derive(Debug, Default)]
pub struct CleanupOutcome {
    pub removed: u64,
    pub image_files: Vec<String>,
}

/// 历史清理：按「时间下限」和「最大条数」删除未入回收站的活动条目；置顶 / 收藏项一律保留。
/// 返回删除行数与被删图片的文件名。`older_than = None` 跳过时长清理；`max_count = None` 或 `Some(0)` 跳过条数清理。
pub async fn cleanup_history(
    pool: &SqlitePool,
    older_than: Option<chrono::DateTime<chrono::Utc>>,
    max_count: Option<u32>,
) -> Result<CleanupOutcome> {
    let mut outcome = CleanupOutcome::default();

    if let Some(cutoff) = older_than {
        let rows = sqlx::query_as::<_, (ClipboardKind, String)>(
            "DELETE FROM clipboard_items \
             WHERE deleted_at IS NULL AND is_pinned = 0 AND is_favorite = 0 AND created_at < ? \
             RETURNING kind, content",
        )
        .bind(cutoff)
        .fetch_all(pool)
        .await
        .context("failed to cleanup clipboard items by retention")?;
        absorb_deleted(&mut outcome, rows);
    }

    if let Some(max) = max_count.filter(|n| *n > 0) {
        // 仅在未删除的非置顶 / 非收藏集合内按 created_at DESC 保留前 max 条，多余的删除。
        // SQLite 中 `LIMIT -1 OFFSET n` 表示「跳过前 n 条，剩下全要」。
        let rows = sqlx::query_as::<_, (ClipboardKind, String)>(
            "DELETE FROM clipboard_items WHERE id IN ( \
                 SELECT id FROM clipboard_items \
                 WHERE deleted_at IS NULL AND is_pinned = 0 AND is_favorite = 0 \
                 ORDER BY created_at DESC \
                 LIMIT -1 OFFSET ? \
             ) \
             RETURNING kind, content",
        )
        .bind(max as i64)
        .fetch_all(pool)
        .await
        .context("failed to cleanup clipboard items by max_count")?;
        absorb_deleted(&mut outcome, rows);
    }

    Ok(outcome)
}

/// 把一批被删行计入 outcome：累加行数，并收集其中的图片文件名。
fn absorb_deleted(outcome: &mut CleanupOutcome, rows: Vec<(ClipboardKind, String)>) {
    outcome.removed += rows.len() as u64;
    outcome.image_files.extend(
        rows.into_iter()
            .filter_map(|(kind, content)| image_file_name(kind, content)),
    );
}

/// 清空活动记录（移出回收站之外的当前历史），返回删除行数与被删图片文件名；未显式删除的收藏 / 置顶项会保留。
pub async fn clear_items(
    pool: &SqlitePool,
    delete_favorites: bool,
    delete_pinned: bool,
) -> Result<CleanupOutcome> {
    let mut qb: QueryBuilder<Sqlite> =
        QueryBuilder::new("DELETE FROM clipboard_items WHERE deleted_at IS NULL");

    if !delete_favorites {
        qb.push(" AND is_favorite = 0");
    }
    if !delete_pinned {
        qb.push(" AND is_pinned = 0");
    }
    qb.push(" RETURNING kind, content");

    let rows = qb
        .build_query_as::<(ClipboardKind, String)>()
        .fetch_all(pool)
        .await
        .context("failed to clear clipboard items")?;

    let mut outcome = CleanupOutcome::default();
    absorb_deleted(&mut outcome, rows);
    Ok(outcome)
}

/// 关键词过滤分流：≥3 字符走 FTS5（trigram），1–2 字符走 LIKE 兜底，空 / 仅空白不过滤。
#[derive(Debug, Clone, PartialEq, Eq)]
enum KeywordFilter {
    None,
    /// `clipboard_items_fts MATCH ?` 的表达式，已含前缀通配。
    Fts(String),
    /// 已转义 `% _ \` 的关键词；下游统一拼成 `%<kw>%` 多列模糊匹配。
    Like(String),
}

impl KeywordFilter {
    /// 按字符数（非字节）判定走 FTS 还是 LIKE。CJK 一个字符也算 1，
    /// 与 trigram 的 3 字符门槛保持一致。
    ///
    /// 注意：门槛按**每个空白分词**判定，而非整串字符数。trigram 索引对 <3 字符的
    /// token 永远 0 命中，而 FTS5 表达式里多 token 之间默认是 AND —— 只要有一个短词，
    /// 整条表达式就被拖成 0 结果（例如 `a b` 会生成 `"a"* "b"*`，二者皆 <3 字符）。
    /// 因此仅当所有分词均 ≥3 字符时才走 FTS，否则降级到 LIKE 兜底。
    fn from_keyword(keyword: Option<&str>) -> Self {
        let Some(trimmed) = keyword.map(str::trim).filter(|s| !s.is_empty()) else {
            return Self::None;
        };

        let fts_viable = trimmed
            .split_whitespace()
            .all(|token| token.chars().count() >= 3);

        if fts_viable {
            if let Some(expr) = build_fts_expr(trimmed) {
                return Self::Fts(expr);
            }
        }

        Self::Like(escape_like(trimmed))
    }
}

/// 把用户关键词拆成 FTS5 前缀匹配表达式（如 `foo bar` -> `"foo"* "bar"*`）。
/// 双引号包裹 + 转义，避免关键词中的 FTS5 语法字符被当作运算符。空白关键词返回 `None`。
fn build_fts_expr(keyword: &str) -> Option<String> {
    let expr = keyword
        .split_whitespace()
        .map(|token| format!("\"{}\"*", token.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" ");

    (!expr.is_empty()).then_some(expr)
}

/// 转义 LIKE 的特殊字符（`\ % _`），配合 SQL 端 `ESCAPE '\\'`。
fn escape_like(keyword: &str) -> String {
    let mut out = String::with_capacity(keyword.len());
    for ch in keyword.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn compile_search_regex(keyword: Option<&str>) -> Result<Option<regex::Regex>> {
    let Some(pattern) = keyword.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let compiled = regex::RegexBuilder::new(pattern)
        .case_insensitive(true)
        .size_limit(1 << 20)
        .build()
        .map_err(|err| AppError::Clipboard(format!("invalid regex pattern: {err}")))?;
    Ok(Some(compiled))
}

fn row_matches_regex(
    re: &regex::Regex,
    kind: ClipboardKind,
    search_text: Option<&str>,
    content: &str,
    note: Option<&str>,
) -> bool {
    if search_text.is_some_and(|t| re.is_match(t)) {
        return true;
    }
    if note.is_some_and(|n| re.is_match(n)) {
        return true;
    }
    if kind != ClipboardKind::Image && search_text.is_none() && re.is_match(content) {
        return true;
    }
    false
}

/// 正则搜索查询：先按除关键词外的过滤条件与排序拉取轻量候选，再在 Rust 侧执行大小写不敏感正则匹配并分页。
async fn query_items_page_regex(
    pool: &SqlitePool,
    q: &ClipboardItemQuery,
    pattern: &str,
) -> Result<(Vec<ClipboardItem>, i64)> {
    let Some(re) = compile_search_regex(Some(pattern))? else {
        return Ok((Vec::new(), 0));
    };

    #[derive(FromRow)]
    struct RegexCandidateRow {
        id: String,
        kind: ClipboardKind,
        content: String,
        search_text: Option<String>,
        note: Option<String>,
    }

    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
        "SELECT clipboard_items.id, clipboard_items.kind, \
         CASE WHEN clipboard_items.kind = 'image' THEN '' ELSE clipboard_items.content END AS content, \
         clipboard_items.search_text, clipboard_items.note \
         FROM clipboard_items WHERE 1 = 1",
    );
    push_filter_clauses(&mut qb, q, &KeywordFilter::None);
    push_order_clause(&mut qb, q.sort);

    let candidates = qb
        .build_query_as::<RegexCandidateRow>()
        .fetch_all(pool)
        .await
        .context("failed to query regex search candidates")?;

    let matched_ids: Vec<String> = candidates
        .into_iter()
        .filter(|row| {
            row_matches_regex(
                &re,
                row.kind,
                row.search_text.as_deref(),
                &row.content,
                row.note.as_deref(),
            )
        })
        .map(|row| row.id)
        .collect();

    let total = matched_ids.len() as i64;
    let start = usize::try_from(q.offset.max(0)).unwrap_or(usize::MAX);
    if start >= matched_ids.len() || q.limit <= 0 {
        return Ok((Vec::new(), total));
    }
    let end = start
        .saturating_add(usize::try_from(q.limit).unwrap_or(0))
        .min(matched_ids.len());
    let page_ids = &matched_ids[start..end];

    let items = fetch_list_items_preserving_order(pool, page_ids).await?;
    Ok((items, total))
}

async fn fetch_list_items_preserving_order(
    pool: &SqlitePool,
    ids: &[String],
) -> Result<Vec<ClipboardItem>> {
    use std::collections::HashMap;

    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut map: HashMap<String, ClipboardItem> = HashMap::with_capacity(ids.len());
    for chunk in ids.chunks(500) {
        let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(LIST_SELECT_ITEM);
        qb.push(" WHERE clipboard_items.deleted_at IS NULL AND clipboard_items.id IN (");
        let mut sep = qb.separated(", ");
        for id in chunk {
            sep.push_bind(id.clone());
        }
        qb.push(")");
        let batch = qb
            .build_query_as::<ClipboardItem>()
            .fetch_all(pool)
            .await
            .context("failed to fetch paged list items by ids")?;
        for item in batch {
            map.insert(item.id.clone(), item);
        }
    }

    Ok(ids.iter().filter_map(|id| map.remove(id)).collect())
}

/// 拼装查询：过滤（含可选关键词匹配） + 排序（置顶恒前置） + 分页。
/// 所有 bind 均传入拥有所有权/Copy 的值，避免 `QueryBuilder` 借用 `q` 引发的生命周期问题。
async fn fetch_items(
    pool: &SqlitePool,
    q: &ClipboardItemQuery,
    keyword: KeywordFilter,
) -> Result<Vec<ClipboardItem>> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(LIST_SELECT_ITEM);
    qb.push(" WHERE 1 = 1");
    push_filter_clauses(&mut qb, q, &keyword);
    push_order_clause(&mut qb, q.sort);

    qb.push(" LIMIT ").push_bind(q.limit);
    qb.push(" OFFSET ").push_bind(q.offset);

    let items = qb
        .build_query_as::<ClipboardItem>()
        .fetch_all(pool)
        .await
        .context("failed to query clipboard items")?;
    Ok(items)
}

/// 轻量查询当前过滤条件与排序下的条目元信息（`id`、`kind`、`is_favorite`、`is_pinned`、`is_sensitive`、`is_image`），
/// 供前端全选与跨页 Shift 范围选择使用；`q.limit > 0` 时按指定区间分页，否则返回全量。
pub async fn list_item_selection_entries(
    pool: &SqlitePool,
    q: &ClipboardItemQuery,
) -> Result<Vec<ClipboardItemSelectionEntry>> {
    #[derive(FromRow)]
    struct RawSelectionEntry {
        id: String,
        kind: ClipboardKind,
        content: String,
        search_text: Option<String>,
        note: Option<String>,
        is_favorite: bool,
        is_pinned: bool,
        is_sensitive: bool,
    }

    let regex_filter = if q.regex {
        compile_search_regex(q.keyword.as_deref())?
    } else {
        None
    };

    let keyword = if regex_filter.is_some() {
        KeywordFilter::None
    } else {
        KeywordFilter::from_keyword(q.keyword.as_deref())
    };
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new(
        "SELECT clipboard_items.id, clipboard_items.kind, \
         CASE WHEN clipboard_items.kind = 'files' OR (clipboard_items.kind = 'text' AND clipboard_items.search_text IS NULL) THEN clipboard_items.content ELSE '' END AS content, \
         clipboard_items.search_text, clipboard_items.note, \
         clipboard_items.is_favorite, clipboard_items.is_pinned, clipboard_items.is_sensitive \
         FROM clipboard_items WHERE 1 = 1",
    );
    push_filter_clauses(&mut qb, q, &keyword);
    push_order_clause(&mut qb, q.sort);

    if regex_filter.is_none() && q.limit > 0 {
        qb.push(" LIMIT ").push_bind(q.limit);
        qb.push(" OFFSET ").push_bind(q.offset.max(0));
    }

    let raw = qb
        .build_query_as::<RawSelectionEntry>()
        .fetch_all(pool)
        .await
        .context("failed to list clipboard item selection entries")?;

    let mut entries: Vec<ClipboardItemSelectionEntry> = raw
        .into_iter()
        .filter(|row| {
            regex_filter.as_ref().is_none_or(|re| {
                row_matches_regex(
                    re,
                    row.kind,
                    row.search_text.as_deref(),
                    &row.content,
                    row.note.as_deref(),
                )
            })
        })
        .map(|row| ClipboardItemSelectionEntry {
            id: row.id,
            is_image: row.kind == ClipboardKind::Image
                || (row.kind == ClipboardKind::Files
                    && crate::clipboard::single_image_file_path(&row.content).is_some()),
            kind: row.kind,
            is_favorite: row.is_favorite,
            is_pinned: row.is_pinned,
            is_sensitive: row.is_sensitive,
        })
        .collect();

    if regex_filter.is_some() && q.limit > 0 {
        let start = usize::try_from(q.offset.max(0)).unwrap_or(usize::MAX);
        if start >= entries.len() {
            return Ok(Vec::new());
        }
        let end = start
            .saturating_add(usize::try_from(q.limit).unwrap_or(0))
            .min(entries.len());
        entries = entries.drain(start..end).collect();
    }

    Ok(entries)
}

fn push_order_clause(qb: &mut QueryBuilder<Sqlite>, sort: ClipboardItemSort) {
    qb.push(" ORDER BY clipboard_items.is_pinned DESC, ");
    match sort {
        ClipboardItemSort::CreatedAt => {
            qb.push("clipboard_items.created_at DESC");
        }
        ClipboardItemSort::UpdatedAt => {
            qb.push("clipboard_items.updated_at DESC, clipboard_items.created_at DESC");
        }
        ClipboardItemSort::UseCount => {
            qb.push("clipboard_items.use_count DESC, clipboard_items.created_at DESC");
        }
    }
}

/// 统计满足同样过滤条件的总条数（不参与排序 / 分页），与 [`fetch_items`] 共用 [`push_filter_clauses`]。
async fn fetch_items_count(
    pool: &SqlitePool,
    q: &ClipboardItemQuery,
    keyword: KeywordFilter,
) -> Result<i64> {
    let mut qb: QueryBuilder<Sqlite> = QueryBuilder::new("SELECT COUNT(*) FROM clipboard_items");
    qb.push(" WHERE 1 = 1");
    push_filter_clauses(&mut qb, q, &keyword);

    let row: (i64,) = qb
        .build_query_as()
        .fetch_one(pool)
        .await
        .context("failed to count filtered clipboard items")?;
    Ok(row.0)
}

/// 把当前查询的过滤条件追加到 `qb`（不含 ORDER BY / LIMIT / OFFSET），供列表查询与计数共用。
fn push_filter_clauses(
    qb: &mut QueryBuilder<Sqlite>,
    q: &ClipboardItemQuery,
    keyword: &KeywordFilter,
) {
    qb.push(" AND clipboard_items.deleted_at IS NULL");
    match keyword {
        KeywordFilter::None => {}
        KeywordFilter::Fts(expr) => {
            qb.push(
                " AND clipboard_items.rowid IN (SELECT rowid FROM clipboard_items_fts WHERE clipboard_items_fts MATCH ",
            )
            .push_bind(expr.clone())
            .push(")");
        }
        KeywordFilter::Like(kw) => {
            // FTS 索引覆盖 search_text / note 两列，LIKE 兜底也跟齐，
            // 让 1–2 字符短词的命中范围与长词一致。
            let pattern = format!("%{kw}%");
            qb.push(" AND (clipboard_items.search_text LIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '\\' OR clipboard_items.note LIKE ")
                .push_bind(pattern)
                .push(" ESCAPE '\\')");
        }
    }
    // group（UI Tab）覆盖显式 kind / favorite；为 None 时回退到显式字段（单测使用）。
    let (effective_kind, effective_favorite) = match q.group {
        Some(ClipboardGroupFilter::All) => (None, None),
        Some(ClipboardGroupFilter::Text) => (Some(ClipboardKind::Text), None),
        Some(ClipboardGroupFilter::Image) => (Some(ClipboardKind::Image), None),
        Some(ClipboardGroupFilter::Files) => (Some(ClipboardKind::Files), None),
        Some(ClipboardGroupFilter::Favorite) => (None, Some(true)),
        None => (q.kind, q.favorite),
    };
    if let Some(kind) = effective_kind {
        qb.push(" AND clipboard_items.kind = ").push_bind(kind);
    }
    if let Some(group_id) = &q.group_id {
        qb.push(" AND clipboard_items.group_id = ")
            .push_bind(group_id.clone());
    } else if q.ungrouped_only == Some(true) {
        qb.push(" AND clipboard_items.group_id IS NULL");
    }
    if let Some(source_app_id) = &q.source_app_id {
        qb.push(" AND clipboard_items.source_app_id = ")
            .push_bind(source_app_id.clone());
    }
    if let Some(favorite) = effective_favorite {
        qb.push(" AND clipboard_items.is_favorite = ")
            .push_bind(favorite);
    }
    if let Some(pinned) = q.pinned {
        qb.push(" AND clipboard_items.is_pinned = ")
            .push_bind(pinned);
    }
    if let Some(date_range) = q.date_range {
        let cutoff = match date_range {
            super::models::ClipboardDateRange::Today => {
                let local_now = chrono::Local::now();
                let midnight = local_now
                    .date_naive()
                    .and_hms_opt(0, 0, 0)
                    .unwrap_or_else(|| local_now.naive_local());
                chrono::TimeZone::from_local_datetime(&chrono::Local, &midnight)
                    .single()
                    .map(|dt| dt.with_timezone(&Utc))
                    .unwrap_or_else(|| Utc::now() - chrono::Duration::hours(24))
            }
            super::models::ClipboardDateRange::Last7Days => Utc::now() - chrono::Duration::days(7),
            super::models::ClipboardDateRange::Last30Days => {
                Utc::now() - chrono::Duration::days(30)
            }
        };
        qb.push(" AND clipboard_items.updated_at >= ")
            .push_bind(cutoff);
    }
    if let Some(has_note) = q.has_note {
        if has_note {
            qb.push(" AND clipboard_items.note IS NOT NULL AND TRIM(clipboard_items.note) <> ''");
        } else {
            qb.push(" AND (clipboard_items.note IS NULL OR TRIM(clipboard_items.note) = '')");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::groups::insert_group;
    use crate::db::models::{ClipboardGroup, ClipboardKind, Platform};
    use crate::db::test_support::memory_pool;
    use chrono::DateTime;

    fn sample_item(id: &str) -> ClipboardItem {
        let ts = DateTime::from_timestamp(1_700_000_000, 0).unwrap();
        let content = format!("content-{id}");
        ClipboardItem {
            id: id.to_owned(),
            kind: ClipboardKind::Text,
            sub_kind: None,
            group_id: None,
            source_app_id: None,
            content_hash: content_hash(ClipboardKind::Text, &content),
            content,
            search_text: None,
            summary: None,
            file_types: None,
            size: None,
            width: None,
            height: None,
            use_count: 1,
            is_favorite: false,
            is_pinned: false,
            is_sensitive: false,
            platform: Platform::Macos,
            note: None,
            created_at: ts,
            updated_at: ts,
            source_app_name: None,
            source_app_icon_file: None,
            source_app_icon_path: None,
            image_thumbnail_path: None,
            file_entries: None,
            files_preview_kind: None,
            available_actions: Vec::new(),
            color_preview: None,
            display_created_at: String::new(),
        }
    }

    fn ids(items: &[ClipboardItem]) -> Vec<&str> {
        items.iter().map(|item| item.id.as_str()).collect()
    }

    #[tokio::test]
    async fn insert_and_find_by_id_roundtrip() {
        let pool = memory_pool().await;
        insert_item(&pool, &sample_item("a")).await.unwrap();

        let found = find_item_by_id(&pool, "a")
            .await
            .unwrap()
            .expect("item should exist");
        assert_eq!(found.id, "a");
        assert_eq!(found.content, "content-a");
        assert_eq!(found.kind, ClipboardKind::Text);
        assert_eq!(found.use_count, 1);

        assert!(find_item_by_id(&pool, "missing").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn upsert_inserts_when_content_is_new() {
        let pool = memory_pool().await;
        let result = upsert_item(&pool, &sample_item("a")).await.unwrap();
        assert_eq!(
            result,
            UpsertResult {
                id: "a".to_owned(),
                deduplicated: false,
            }
        );
        assert_eq!(
            find_item_by_id(&pool, "a")
                .await
                .unwrap()
                .unwrap()
                .use_count,
            1
        );
    }

    #[tokio::test]
    async fn upsert_dedups_same_content_bumping_use_count() {
        let pool = memory_pool().await;
        let first = sample_item("first");
        upsert_item(&pool, &first).await.unwrap();

        // 不同 id，但内容相同 → content_hash 相同 → 命中去重，不插入新行。
        let mut dup = sample_item("second");
        dup.content = first.content.clone();
        dup.content_hash = first.content_hash.clone();
        let result = upsert_item(&pool, &dup).await.unwrap();

        assert_eq!(
            result,
            UpsertResult {
                id: "first".to_owned(),
                deduplicated: true,
            }
        );
        // 仍只有一行，且命中行 use_count 累加到 2。
        let all = query_items(&pool, &ClipboardItemQuery::default())
            .await
            .unwrap();
        assert_eq!(ids(&all), ["first"]);
        assert_eq!(all[0].use_count, 2);
        assert!(find_item_by_id(&pool, "second").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn upsert_keeps_distinct_content_separate() {
        let pool = memory_pool().await;
        upsert_item(&pool, &sample_item("a")).await.unwrap();
        upsert_item(&pool, &sample_item("b")).await.unwrap();

        let all = query_items(&pool, &ClipboardItemQuery::default())
            .await
            .unwrap();
        assert_eq!(all.len(), 2);
    }

    #[test]
    fn query_default_sorts_by_updated_at() {
        assert_eq!(
            ClipboardItemQuery::default().sort,
            ClipboardItemSort::UpdatedAt
        );
    }

    #[test]
    fn content_hash_is_stable_and_kind_scoped() {
        // 同 kind 同内容 → 同哈希（稳定、可去重）。
        assert_eq!(
            content_hash(ClipboardKind::Text, "hello"),
            content_hash(ClipboardKind::Text, "hello")
        );
        // 内容不同 → 哈希不同。
        assert_ne!(
            content_hash(ClipboardKind::Text, "hello"),
            content_hash(ClipboardKind::Text, "world")
        );
        // 内容相同但 kind 不同 → 哈希不同（kind 前缀隔离）。
        assert_ne!(
            content_hash(ClipboardKind::Text, "same"),
            content_hash(ClipboardKind::Files, "same")
        );
    }

    #[tokio::test]
    async fn query_filters_by_kind() {
        let pool = memory_pool().await;
        let mut text = sample_item("text");
        text.kind = ClipboardKind::Text;
        let mut image = sample_item("image");
        image.kind = ClipboardKind::Image;
        insert_item(&pool, &text).await.unwrap();
        insert_item(&pool, &image).await.unwrap();

        let q = ClipboardItemQuery {
            kind: Some(ClipboardKind::Image),
            ..Default::default()
        };
        assert_eq!(ids(&query_items(&pool, &q).await.unwrap()), ["image"]);
    }

    #[tokio::test]
    async fn query_filters_by_favorite_and_pinned() {
        let pool = memory_pool().await;
        let plain = sample_item("plain");
        let mut fav = sample_item("fav");
        fav.is_favorite = true;
        let mut pin = sample_item("pin");
        pin.is_pinned = true;
        for item in [&plain, &fav, &pin] {
            insert_item(&pool, item).await.unwrap();
        }

        let favs = query_items(
            &pool,
            &ClipboardItemQuery {
                favorite: Some(true),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(ids(&favs), ["fav"]);

        let pins = query_items(
            &pool,
            &ClipboardItemQuery {
                pinned: Some(true),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(ids(&pins), ["pin"]);
    }

    #[tokio::test]
    async fn query_filters_by_group() {
        let pool = memory_pool().await;
        let group = ClipboardGroup {
            id: "g1".to_owned(),
            name: "G1".to_owned(),
            icon: "i-lets-icons:folder".to_owned(),
            is_hidden: false,
            sort_order: 0,
            item_count: 0,
            created_at: DateTime::from_timestamp(1_700_000_000, 0).unwrap(),
            updated_at: DateTime::from_timestamp(1_700_000_000, 0).unwrap(),
        };
        insert_group(&pool, &group).await.unwrap();

        let mut grouped = sample_item("grouped");
        grouped.group_id = Some("g1".to_owned());
        insert_item(&pool, &grouped).await.unwrap();
        insert_item(&pool, &sample_item("ungrouped")).await.unwrap();

        let q = ClipboardItemQuery {
            group_id: Some("g1".to_owned()),
            ..Default::default()
        };
        assert_eq!(ids(&query_items(&pool, &q).await.unwrap()), ["grouped"]);
    }

    #[tokio::test]
    async fn update_item_group_does_not_refresh_updated_at() {
        let pool = memory_pool().await;
        let group = ClipboardGroup {
            id: "g1".to_owned(),
            name: "G1".to_owned(),
            icon: "i-lets-icons:folder".to_owned(),
            is_hidden: false,
            sort_order: 0,
            item_count: 0,
            created_at: DateTime::from_timestamp(1_700_000_000, 0).unwrap(),
            updated_at: DateTime::from_timestamp(1_700_000_000, 0).unwrap(),
        };
        insert_group(&pool, &group).await.unwrap();

        let item = sample_item("item");
        let original_updated_at = item.updated_at;
        insert_item(&pool, &item).await.unwrap();

        update_item_group(&pool, "item", Some("g1")).await.unwrap();

        let moved = find_item_by_id(&pool, "item").await.unwrap().unwrap();
        assert_eq!(moved.group_id, Some("g1".to_owned()));
        assert_eq!(moved.updated_at, original_updated_at);
    }

    #[tokio::test]
    async fn query_orders_pinned_first_then_by_sort() {
        let pool = memory_pool().await;
        let mut a = sample_item("a");
        a.created_at = DateTime::from_timestamp(1_700_000_000, 0).unwrap();
        a.updated_at = DateTime::from_timestamp(1_700_000_010, 0).unwrap();
        a.use_count = 9;
        let mut b = sample_item("b");
        b.created_at = DateTime::from_timestamp(1_700_000_010, 0).unwrap();
        b.updated_at = DateTime::from_timestamp(1_700_000_020, 0).unwrap();
        b.is_pinned = true;
        b.use_count = 1;
        let mut c = sample_item("c");
        c.created_at = DateTime::from_timestamp(1_700_000_020, 0).unwrap();
        c.updated_at = DateTime::from_timestamp(1_700_000_000, 0).unwrap();
        c.use_count = 5;
        for item in [&a, &b, &c] {
            insert_item(&pool, item).await.unwrap();
        }

        // 置顶项 b 恒前置；其余按时间倒序 c(20) > a(0)。
        let by_time = query_items(
            &pool,
            &ClipboardItemQuery {
                sort: ClipboardItemSort::CreatedAt,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(ids(&by_time), ["b", "c", "a"]);

        // 置顶项 b 恒前置；其余按更新时间倒序 a(10) > c(0)。
        let by_updated = query_items(
            &pool,
            &ClipboardItemQuery {
                sort: ClipboardItemSort::UpdatedAt,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(ids(&by_updated), ["b", "a", "c"]);

        // 置顶项 b 恒前置；其余按使用次数倒序 a(9) > c(5)。
        let by_use = query_items(
            &pool,
            &ClipboardItemQuery {
                sort: ClipboardItemSort::UseCount,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(ids(&by_use), ["b", "a", "c"]);
    }

    #[tokio::test]
    async fn query_paginates_with_limit_and_offset() {
        let pool = memory_pool().await;
        for n in 0..5i64 {
            let mut item = sample_item(&format!("id{n}"));
            item.created_at = DateTime::from_timestamp(1_700_000_000 + n, 0).unwrap();
            insert_item(&pool, &item).await.unwrap();
        }

        let page = |limit, offset| ClipboardItemQuery {
            limit,
            offset,
            ..Default::default()
        };
        // created_at 倒序：id4, id3, id2, id1, id0
        assert_eq!(
            ids(&query_items(&pool, &page(2, 0)).await.unwrap()),
            ["id4", "id3"]
        );
        assert_eq!(
            ids(&query_items(&pool, &page(2, 2)).await.unwrap()),
            ["id2", "id1"]
        );
        assert_eq!(
            ids(&query_items(&pool, &page(2, 4)).await.unwrap()),
            ["id0"]
        );
    }

    #[tokio::test]
    async fn search_fts_matches_prefix_across_columns() {
        let pool = memory_pool().await;
        let mut a = sample_item("a");
        a.content = "hello rustacean".to_owned();
        a.search_text = Some("hello rustacean".to_owned());
        let mut b = sample_item("b");
        b.content = "goodbye world".to_owned();
        b.search_text = Some("searchable token".to_owned());
        let mut c = sample_item("c");
        c.content = "plain".to_owned();
        c.note = Some("annotated".to_owned());
        for item in [&a, &b, &c] {
            insert_item(&pool, item).await.unwrap();
        }

        let search = |kw: &str| ClipboardItemQuery {
            keyword: Some(kw.to_owned()),
            ..Default::default()
        };
        assert_eq!(
            ids(&query_items(&pool, &search("rust")).await.unwrap()),
            ["a"]
        );
        assert_eq!(
            ids(&query_items(&pool, &search("token")).await.unwrap()),
            ["b"]
        );
        assert_eq!(
            ids(&query_items(&pool, &search("annot")).await.unwrap()),
            ["c"]
        );
        assert!(query_items(&pool, &search("zzz")).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn search_fts_still_applies_filters() {
        let pool = memory_pool().await;
        let mut x = sample_item("x");
        x.content = "shared text".to_owned();
        x.search_text = Some("shared text".to_owned());
        x.is_favorite = true;
        let mut y = sample_item("y");
        y.content = "shared note".to_owned();
        y.search_text = Some("shared note".to_owned());
        insert_item(&pool, &x).await.unwrap();
        insert_item(&pool, &y).await.unwrap();

        let q = ClipboardItemQuery {
            keyword: Some("shared".to_owned()),
            favorite: Some(true),
            ..Default::default()
        };
        assert_eq!(ids(&query_items(&pool, &q).await.unwrap()), ["x"]);
    }

    #[tokio::test]
    async fn toggle_favorite_and_pinned_flip_flags() {
        let pool = memory_pool().await;
        insert_item(&pool, &sample_item("a")).await.unwrap();

        toggle_item_favorite(&pool, "a").await.unwrap();
        assert!(
            find_item_by_id(&pool, "a")
                .await
                .unwrap()
                .unwrap()
                .is_favorite
        );
        toggle_item_favorite(&pool, "a").await.unwrap();
        assert!(
            !find_item_by_id(&pool, "a")
                .await
                .unwrap()
                .unwrap()
                .is_favorite
        );

        toggle_item_pinned(&pool, "a").await.unwrap();
        assert!(
            find_item_by_id(&pool, "a")
                .await
                .unwrap()
                .unwrap()
                .is_pinned
        );
        toggle_item_pinned(&pool, "a").await.unwrap();
        assert!(
            !find_item_by_id(&pool, "a")
                .await
                .unwrap()
                .unwrap()
                .is_pinned
        );
    }

    #[tokio::test]
    async fn update_note_sets_and_clears() {
        let pool = memory_pool().await;
        insert_item(&pool, &sample_item("a")).await.unwrap();

        update_item_note(&pool, "a", Some("my note")).await.unwrap();
        assert_eq!(
            find_item_by_id(&pool, "a")
                .await
                .unwrap()
                .unwrap()
                .note
                .as_deref(),
            Some("my note")
        );

        update_item_note(&pool, "a", None).await.unwrap();
        assert_eq!(
            find_item_by_id(&pool, "a").await.unwrap().unwrap().note,
            None
        );
    }

    #[tokio::test]
    async fn increment_use_count_bumps_count_and_updated_at() {
        let pool = memory_pool().await;
        let item = sample_item("a");
        let original_updated_at = item.updated_at;
        insert_item(&pool, &item).await.unwrap();

        increment_item_use_count(&pool, "a").await.unwrap();

        let after = find_item_by_id(&pool, "a").await.unwrap().unwrap();
        assert_eq!(after.use_count, 2);
        assert!(after.updated_at > original_updated_at);
    }

    #[tokio::test]
    async fn delete_item_removes_row() {
        let pool = memory_pool().await;
        insert_item(&pool, &sample_item("a")).await.unwrap();

        // 文本行删除：无图片文件名返回。
        assert_eq!(delete_item(&pool, "a").await.unwrap(), None);
        assert!(find_item_by_id(&pool, "a").await.unwrap().is_none());

        // 记录不存在：同样返回 None，不报错。
        assert_eq!(delete_item(&pool, "missing").await.unwrap(), None);
    }

    #[tokio::test]
    async fn delete_image_item_returns_file_name() {
        let pool = memory_pool().await;
        let mut img = sample_item("img");
        img.kind = ClipboardKind::Image;
        img.content = "deadbeef.png".to_owned();
        img.content_hash = content_hash(ClipboardKind::Image, "deadbeef.png");
        insert_item(&pool, &img).await.unwrap();

        // 图片行删除：返回落盘文件名供调用方删图。
        assert_eq!(
            delete_item(&pool, "img").await.unwrap().as_deref(),
            Some("deadbeef.png")
        );
        assert!(find_item_by_id(&pool, "img").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn delete_items_returns_count_and_ignores_empty() {
        let pool = memory_pool().await;
        for id in ["a", "c"] {
            insert_item(&pool, &sample_item(id)).await.unwrap();
        }
        let mut img = sample_item("b");
        img.kind = ClipboardKind::Image;
        img.content = "batchimg.png".to_owned();
        img.content_hash = content_hash(ClipboardKind::Image, "batchimg.png");
        insert_item(&pool, &img).await.unwrap();

        assert_eq!(delete_items(&pool, &[]).await.unwrap().removed, 0);

        let outcome = delete_items(
            &pool,
            &["a".to_owned(), "b".to_owned(), "missing".to_owned()],
        )
        .await
        .unwrap();
        assert_eq!(outcome.removed, 2);
        assert_eq!(outcome.image_files, vec!["batchimg.png".to_owned()]);
        assert_eq!(
            ids(&query_items(&pool, &ClipboardItemQuery::default())
                .await
                .unwrap()),
            ["c"]
        );
    }

    #[tokio::test]
    async fn clear_items_optionally_keeps_favorites_and_pinned() {
        let pool = memory_pool().await;
        let mut fav = sample_item("fav");
        fav.is_favorite = true;
        fav.created_at = DateTime::from_timestamp(1_700_000_001, 0).unwrap();
        insert_item(&pool, &fav).await.unwrap();
        let mut pin = sample_item("pin");
        pin.is_pinned = true;
        pin.created_at = DateTime::from_timestamp(1_700_000_002, 0).unwrap();
        insert_item(&pool, &pin).await.unwrap();
        let mut both = sample_item("both");
        both.is_favorite = true;
        both.is_pinned = true;
        both.created_at = DateTime::from_timestamp(1_700_000_003, 0).unwrap();
        insert_item(&pool, &both).await.unwrap();
        let mut plain = sample_item("plain");
        plain.created_at = DateTime::from_timestamp(1_700_000_004, 0).unwrap();
        insert_item(&pool, &plain).await.unwrap();

        assert_eq!(clear_items(&pool, false, false).await.unwrap().removed, 1);
        assert_eq!(
            ids(&query_items(&pool, &ClipboardItemQuery::default())
                .await
                .unwrap()),
            ["both", "pin", "fav"]
        );

        assert_eq!(clear_items(&pool, true, false).await.unwrap().removed, 1);
        assert_eq!(
            ids(&query_items(&pool, &ClipboardItemQuery::default())
                .await
                .unwrap()),
            ["both", "pin"]
        );

        assert_eq!(clear_items(&pool, true, true).await.unwrap().removed, 2);
        assert!(query_items(&pool, &ClipboardItemQuery::default())
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn cleanup_history_drops_old_items_keeping_pinned_and_favorite() {
        let pool = memory_pool().await;
        let mk = |id: &str, ts: i64, fav: bool, pin: bool| {
            let mut it = sample_item(id);
            it.created_at = DateTime::from_timestamp(ts, 0).unwrap();
            it.is_favorite = fav;
            it.is_pinned = pin;
            it
        };
        let old_plain = mk("old", 1_000, false, false);
        let old_fav = mk("old-fav", 1_000, true, false);
        let old_pin = mk("old-pin", 1_000, false, true);
        let recent = mk("recent", 9_000, false, false);
        for item in [&old_plain, &old_fav, &old_pin, &recent] {
            insert_item(&pool, item).await.unwrap();
        }

        let cutoff = DateTime::from_timestamp(5_000, 0).unwrap();
        let outcome = cleanup_history(&pool, Some(cutoff), None).await.unwrap();
        assert_eq!(outcome.removed, 1);
        assert!(outcome.image_files.is_empty());

        let all = query_items(&pool, &ClipboardItemQuery::default())
            .await
            .unwrap();
        // 置顶项恒前置；保留集合：old-pin、old-fav、recent。
        assert_eq!(ids(&all), ["old-pin", "recent", "old-fav"]);
    }

    #[tokio::test]
    async fn cleanup_history_enforces_max_count_keeping_pinned_and_favorite() {
        let pool = memory_pool().await;
        // 五条普通项 + 一条收藏 + 一条置顶；max_count = 2 时仅保留两条最新的普通项。
        for n in 0..5i64 {
            let mut it = sample_item(&format!("p{n}"));
            it.created_at = DateTime::from_timestamp(1_000 + n, 0).unwrap();
            insert_item(&pool, &it).await.unwrap();
        }
        let mut fav = sample_item("fav");
        fav.is_favorite = true;
        fav.created_at = DateTime::from_timestamp(500, 0).unwrap();
        insert_item(&pool, &fav).await.unwrap();
        let mut pin = sample_item("pin");
        pin.is_pinned = true;
        pin.created_at = DateTime::from_timestamp(400, 0).unwrap();
        insert_item(&pool, &pin).await.unwrap();

        let outcome = cleanup_history(&pool, None, Some(2)).await.unwrap();
        assert_eq!(outcome.removed, 3); // p0, p1, p2 被删
        assert!(outcome.image_files.is_empty());

        let all = query_items(&pool, &ClipboardItemQuery::default())
            .await
            .unwrap();
        assert_eq!(ids(&all), ["pin", "p4", "p3", "fav"]);
    }

    #[tokio::test]
    async fn cleanup_history_no_op_when_both_disabled() {
        let pool = memory_pool().await;
        insert_item(&pool, &sample_item("a")).await.unwrap();
        assert_eq!(cleanup_history(&pool, None, None).await.unwrap().removed, 0);
        assert_eq!(
            cleanup_history(&pool, None, Some(0)).await.unwrap().removed,
            0
        );
        let all = query_items(&pool, &ClipboardItemQuery::default())
            .await
            .unwrap();
        assert_eq!(ids(&all), ["a"]);
    }

    #[tokio::test]
    async fn cleanup_history_collects_deleted_image_file_names() {
        let pool = memory_pool().await;
        // 一条旧图片 + 一条旧文本，都早于 cutoff；只有图片应进入 image_files。
        let mut img = sample_item("img");
        img.kind = ClipboardKind::Image;
        img.content = "cafe1234.png".to_owned();
        img.content_hash = content_hash(ClipboardKind::Image, "cafe1234.png");
        img.created_at = DateTime::from_timestamp(1_000, 0).unwrap();
        let mut txt = sample_item("txt");
        txt.created_at = DateTime::from_timestamp(1_000, 0).unwrap();
        insert_item(&pool, &img).await.unwrap();
        insert_item(&pool, &txt).await.unwrap();

        let cutoff = DateTime::from_timestamp(5_000, 0).unwrap();
        let outcome = cleanup_history(&pool, Some(cutoff), None).await.unwrap();
        assert_eq!(outcome.removed, 2);
        assert_eq!(outcome.image_files, vec!["cafe1234.png".to_owned()]);
    }

    #[test]
    fn keyword_filter_classifies_by_char_length() {
        assert_eq!(KeywordFilter::from_keyword(None), KeywordFilter::None);
        assert_eq!(
            KeywordFilter::from_keyword(Some("   ")),
            KeywordFilter::None
        );

        // 1–2 字符走 LIKE（含 CJK）。
        assert_eq!(
            KeywordFilter::from_keyword(Some("a")),
            KeywordFilter::Like("a".to_owned())
        );
        assert_eq!(
            KeywordFilter::from_keyword(Some("中文")),
            KeywordFilter::Like("中文".to_owned())
        );

        // ≥3 字符走 FTS。
        assert_eq!(
            KeywordFilter::from_keyword(Some("foo")),
            KeywordFilter::Fts("\"foo\"*".to_owned())
        );
        assert_eq!(
            KeywordFilter::from_keyword(Some("foo bar")),
            KeywordFilter::Fts("\"foo\"* \"bar\"*".to_owned())
        );
        assert_eq!(
            KeywordFilter::from_keyword(Some("a\"b")),
            KeywordFilter::Fts("\"a\"\"b\"*".to_owned())
        );
    }

    #[test]
    fn keyword_filter_drops_multi_token_short_words_to_like() {
        // 整串 ≥3 字符，但每个空白分词都 <3 字符：trigram 对 <3 字符 token 永远 0 命中，
        // 且 FTS5 多 token 默认 AND，整条表达式会被任一短词拖成 0 结果 → 必须降级 LIKE。
        assert_eq!(
            KeywordFilter::from_keyword(Some("a b")),
            KeywordFilter::Like("a b".to_owned())
        );
        assert_eq!(
            KeywordFilter::from_keyword(Some("ab cd")),
            KeywordFilter::Like("ab cd".to_owned())
        );
        // 混合长度：只要有一个分词 <3 字符，整条 FTS 表达式就会被拖成 0 命中 → LIKE。
        assert_eq!(
            KeywordFilter::from_keyword(Some("foo b")),
            KeywordFilter::Like("foo b".to_owned())
        );
        // 所有分词均 ≥3 字符仍走 FTS（回归保障，语义不变）。
        assert_eq!(
            KeywordFilter::from_keyword(Some("foo bar baz")),
            KeywordFilter::Fts("\"foo\"* \"bar\"* \"baz\"*".to_owned())
        );
    }

    #[tokio::test]
    async fn multi_token_short_keyword_falls_back_to_like() {
        let pool = memory_pool().await;
        let mut item = sample_item("short");
        item.content = "ab cd ef".to_owned();
        item.content_hash = content_hash(ClipboardKind::Text, &item.content);
        item.search_text = Some("ab cd ef".to_owned());
        insert_item(&pool, &item).await.unwrap();

        let q = ClipboardItemQuery {
            keyword: Some("ab cd".to_owned()),
            ..Default::default()
        };

        // 旧逻辑按整串字符数（5 ≥ 3）判走 FTS：`"ab"* "cd"*`，两个 token 均 <3 字符，
        // trigram 返回 0 行 → 搜不到刚插入的记录。现按分词长度降级 LIKE `%ab cd%`，命中。
        let found = query_items(&pool, &q).await.unwrap();
        assert_eq!(ids(&found), ["short"]);
    }

    #[test]
    fn escape_like_escapes_special_chars() {
        assert_eq!(escape_like("100%"), "100\\%");
        assert_eq!(escape_like("a_b"), "a\\_b");
        assert_eq!(escape_like("c:\\path"), "c:\\\\path");
    }

    #[tokio::test]
    async fn list_group_media_items_returns_only_images_and_files_in_group() {
        let pool = memory_pool().await;
        let ts = DateTime::from_timestamp(1_700_000_000, 0).unwrap();
        for id in ["g1", "g2"] {
            let group = ClipboardGroup {
                id: id.to_owned(),
                name: format!("Group {id}"),
                icon: "i-lets-icons:folder".to_owned(),
                is_hidden: false,
                sort_order: 0,
                item_count: 0,
                created_at: ts,
                updated_at: ts,
            };
            insert_group(&pool, &group).await.unwrap();
        }

        let mut img = sample_item("img");
        img.kind = ClipboardKind::Image;
        img.group_id = Some("g1".to_owned());
        img.content = "abcd.png".to_owned();
        img.content_hash = content_hash(ClipboardKind::Image, "abcd.png");
        img.updated_at = DateTime::from_timestamp(1_700_000_010, 0).unwrap();

        let mut files = sample_item("files");
        files.kind = ClipboardKind::Files;
        files.group_id = Some("g1".to_owned());
        files.content = "/tmp/a.txt".to_owned();
        files.content_hash = content_hash(ClipboardKind::Files, "/tmp/a.txt");
        files.is_pinned = true;
        files.updated_at = DateTime::from_timestamp(1_700_000_005, 0).unwrap();

        let mut text = sample_item("text");
        text.group_id = Some("g1".to_owned());

        let mut other_group_img = sample_item("other");
        other_group_img.kind = ClipboardKind::Image;
        other_group_img.group_id = Some("g2".to_owned());
        other_group_img.content = "efgh.png".to_owned();
        other_group_img.content_hash = content_hash(ClipboardKind::Image, "efgh.png");

        let mut ungrouped_files = sample_item("ungrouped");
        ungrouped_files.kind = ClipboardKind::Files;
        ungrouped_files.content = "/tmp/b.txt".to_owned();
        ungrouped_files.content_hash = content_hash(ClipboardKind::Files, "/tmp/b.txt");

        for item in [&img, &files, &text, &other_group_img, &ungrouped_files] {
            insert_item(&pool, item).await.unwrap();
        }

        let listed = list_group_media_items(&pool, "g1", ClipboardItemSort::UpdatedAt)
            .await
            .unwrap();
        assert_eq!(ids(&listed), ["files", "img"]);
        assert_eq!(listed[0].content, "/tmp/a.txt");
        assert_eq!(listed[1].content, "abcd.png");
    }

    #[tokio::test]
    async fn query_filters_by_source_app() {
        use crate::db::apps::upsert_app;
        use crate::db::models::ClipboardApp;

        let pool = memory_pool().await;
        let ts = DateTime::from_timestamp(1_700_000_000, 0).unwrap();
        let app = ClipboardApp {
            id: "com.example.qq".to_owned(),
            name: "QQ".to_owned(),
            icon_file: None,
            platform: Platform::Windows,
            created_at: ts,
            updated_at: ts,
        };
        upsert_app(&pool, &app).await.unwrap();

        let mut from_qq = sample_item("qq_item");
        from_qq.source_app_id = Some(app.id.clone());
        insert_item(&pool, &from_qq).await.unwrap();
        insert_item(&pool, &sample_item("other_item"))
            .await
            .unwrap();

        let found = query_items(
            &pool,
            &ClipboardItemQuery {
                source_app_id: Some(app.id),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(ids(&found), ["qq_item"]);
    }

    #[tokio::test]
    async fn update_items_group_moves_batch_without_touching_updated_at() {
        let pool = memory_pool().await;
        let ts = DateTime::from_timestamp(1_700_000_000, 0).unwrap();
        let group = ClipboardGroup {
            id: "g1".to_owned(),
            name: "G1".to_owned(),
            icon: "i-lets-icons:folder".to_owned(),
            is_hidden: false,
            sort_order: 0,
            item_count: 0,
            created_at: ts,
            updated_at: ts,
        };
        insert_group(&pool, &group).await.unwrap();

        let mut a = sample_item("a");
        a.updated_at = DateTime::from_timestamp(1_700_000_111, 0).unwrap();
        let mut b = sample_item("b");
        b.updated_at = DateTime::from_timestamp(1_700_000_222, 0).unwrap();
        let c = sample_item("c");

        for item in [&a, &b, &c] {
            insert_item(&pool, item).await.unwrap();
        }

        let affected = update_items_group(&pool, &["a".to_owned(), "b".to_owned()], Some("g1"))
            .await
            .unwrap();
        assert_eq!(affected, 2);

        let moved_a = find_item_by_id(&pool, "a").await.unwrap().unwrap();
        let moved_b = find_item_by_id(&pool, "b").await.unwrap().unwrap();
        let untouched_c = find_item_by_id(&pool, "c").await.unwrap().unwrap();

        assert_eq!(moved_a.group_id.as_deref(), Some("g1"));
        assert_eq!(moved_a.updated_at, a.updated_at);
        assert_eq!(moved_b.group_id.as_deref(), Some("g1"));
        assert_eq!(moved_b.updated_at, b.updated_at);
        assert_eq!(untouched_c.group_id, None);
    }

    #[tokio::test]
    async fn set_items_favorite_updates_batch_state() {
        let pool = memory_pool().await;
        for id in ["a", "b", "c"] {
            insert_item(&pool, &sample_item(id)).await.unwrap();
        }

        let fav_count = set_items_favorite(&pool, &["a".to_owned(), "b".to_owned()], true)
            .await
            .unwrap();
        assert_eq!(fav_count, 2);
        assert!(
            find_item_by_id(&pool, "a")
                .await
                .unwrap()
                .unwrap()
                .is_favorite
        );
        assert!(
            find_item_by_id(&pool, "b")
                .await
                .unwrap()
                .unwrap()
                .is_favorite
        );
        assert!(
            !find_item_by_id(&pool, "c")
                .await
                .unwrap()
                .unwrap()
                .is_favorite
        );

        let unfav_count = set_items_favorite(&pool, &["a".to_owned()], false)
            .await
            .unwrap();
        assert_eq!(unfav_count, 1);
        assert!(
            !find_item_by_id(&pool, "a")
                .await
                .unwrap()
                .unwrap()
                .is_favorite
        );
        assert!(
            find_item_by_id(&pool, "b")
                .await
                .unwrap()
                .unwrap()
                .is_favorite
        );
    }

    #[tokio::test]
    async fn list_media_items_by_ids_filters_media_dedups_and_sorts() {
        let pool = memory_pool().await;

        let text = sample_item("text");

        let mut img_old = sample_item("img_old");
        img_old.kind = ClipboardKind::Image;
        img_old.content = "old.png".to_owned();
        img_old.content_hash = content_hash(ClipboardKind::Image, "old.png");
        img_old.updated_at = DateTime::from_timestamp(1_700_000_005, 0).unwrap();

        let mut img_pinned = sample_item("img_pinned");
        img_pinned.kind = ClipboardKind::Image;
        img_pinned.content = "pinned.png".to_owned();
        img_pinned.content_hash = content_hash(ClipboardKind::Image, "pinned.png");
        img_pinned.is_pinned = true;
        img_pinned.updated_at = DateTime::from_timestamp(1_700_000_001, 0).unwrap();

        let mut files_new = sample_item("files_new");
        files_new.kind = ClipboardKind::Files;
        files_new.content = "/tmp/new.txt".to_owned();
        files_new.content_hash = content_hash(ClipboardKind::Files, "/tmp/new.txt");
        files_new.updated_at = DateTime::from_timestamp(1_700_000_020, 0).unwrap();

        for item in [&text, &img_old, &img_pinned, &files_new] {
            insert_item(&pool, item).await.unwrap();
        }

        let listed = list_media_items_by_ids(
            &pool,
            &[
                "text".to_owned(),
                "img_old".to_owned(),
                "img_old".to_owned(),
                "img_pinned".to_owned(),
                "files_new".to_owned(),
            ],
            ClipboardItemSort::UpdatedAt,
        )
        .await
        .unwrap();

        assert_eq!(ids(&listed), ["img_pinned", "files_new", "img_old"]);
    }

    #[tokio::test]
    async fn list_item_selection_entries_respects_filters_and_order() {
        let pool = memory_pool().await;
        let mut pinned = sample_item("pinned");
        pinned.is_pinned = true;
        pinned.updated_at = DateTime::from_timestamp(1_700_000_001, 0).unwrap();

        let mut fav = sample_item("fav");
        fav.is_favorite = true;
        fav.updated_at = DateTime::from_timestamp(1_700_000_010, 0).unwrap();

        let mut img = sample_item("img");
        img.kind = ClipboardKind::Image;
        img.content = "abcd.png".to_owned();
        img.content_hash = content_hash(ClipboardKind::Image, "abcd.png");
        img.updated_at = DateTime::from_timestamp(1_700_000_020, 0).unwrap();

        for item in [&pinned, &fav, &img] {
            insert_item(&pool, item).await.unwrap();
        }

        let all = list_item_selection_entries(
            &pool,
            &ClipboardItemQuery {
                limit: 0,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let all_ids: Vec<&str> = all.iter().map(|entry| entry.id.as_str()).collect();
        assert_eq!(all_ids, ["pinned", "img", "fav"]);
        assert!(all[0].is_pinned);
        assert!(all[2].is_favorite);

        let paged = list_item_selection_entries(
            &pool,
            &ClipboardItemQuery {
                kind: Some(ClipboardKind::Text),
                limit: 1,
                offset: 1,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(paged.len(), 1);
        assert_eq!(paged[0].id, "fav");
    }

    #[tokio::test]
    async fn query_filters_ungrouped_only() {
        let pool = memory_pool().await;
        let ts = DateTime::from_timestamp(1_700_000_000, 0).unwrap();
        let group = ClipboardGroup {
            id: "g1".to_owned(),
            name: "G1".to_owned(),
            icon: "i-lets-icons:folder".to_owned(),
            is_hidden: false,
            sort_order: 0,
            item_count: 0,
            created_at: ts,
            updated_at: ts,
        };
        insert_group(&pool, &group).await.unwrap();

        let mut grouped = sample_item("grouped");
        grouped.group_id = Some("g1".to_owned());
        insert_item(&pool, &grouped).await.unwrap();
        insert_item(&pool, &sample_item("ungrouped")).await.unwrap();

        let q = ClipboardItemQuery {
            ungrouped_only: Some(true),
            ..Default::default()
        };
        assert_eq!(ids(&query_items(&pool, &q).await.unwrap()), ["ungrouped"]);
    }

    #[tokio::test]
    async fn list_items_by_ids_returns_all_kinds_and_dedups() {
        let pool = memory_pool().await;
        let text = sample_item("text");
        let mut img = sample_item("img");
        img.kind = ClipboardKind::Image;
        img.content = "x.png".to_owned();
        img.content_hash = content_hash(ClipboardKind::Image, "x.png");
        img.is_pinned = true;

        insert_item(&pool, &text).await.unwrap();
        insert_item(&pool, &img).await.unwrap();

        let listed = list_items_by_ids(
            &pool,
            &["text".to_owned(), "img".to_owned(), "text".to_owned()],
            ClipboardItemSort::UpdatedAt,
        )
        .await
        .unwrap();
        assert_eq!(ids(&listed), ["img", "text"]);
    }

    #[tokio::test]
    async fn filter_by_date_range_and_has_note() {
        let pool = memory_pool().await;
        let now = Utc::now();

        let mut today_noted = sample_item("today-noted");
        today_noted.updated_at = now - chrono::Duration::minutes(5);
        today_noted.created_at = today_noted.updated_at;
        today_noted.note = Some("important".to_owned());

        let mut week_old = sample_item("week-old");
        week_old.updated_at = now - chrono::Duration::days(3);
        week_old.created_at = week_old.updated_at;
        week_old.note = Some("   ".to_owned());

        let mut month_old = sample_item("month-old");
        month_old.updated_at = now - chrono::Duration::days(20);
        month_old.created_at = month_old.updated_at;

        insert_item(&pool, &today_noted).await.unwrap();
        insert_item(&pool, &week_old).await.unwrap();
        insert_item(&pool, &month_old).await.unwrap();

        let today_only = query_items(
            &pool,
            &ClipboardItemQuery {
                date_range: Some(crate::db::models::ClipboardDateRange::Today),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(ids(&today_only), ["today-noted"]);

        let last_7 = query_items(
            &pool,
            &ClipboardItemQuery {
                date_range: Some(crate::db::models::ClipboardDateRange::Last7Days),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(ids(&last_7), ["today-noted", "week-old"]);

        let noted_only = query_items(
            &pool,
            &ClipboardItemQuery {
                has_note: Some(true),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(ids(&noted_only), ["today-noted"]);
    }

    #[tokio::test]
    async fn update_item_content_and_search_text_updates_fts5() {
        let pool = memory_pool().await;
        let mut txt = sample_item("txt");
        txt.content = "hello world".to_owned();
        txt.search_text = Some("hello world".to_owned());
        insert_item(&pool, &txt).await.unwrap();

        let mut img = sample_item("img");
        img.kind = ClipboardKind::Image;
        img.content = "abcd1234.png".to_owned();
        img.content_hash = content_hash(ClipboardKind::Image, "abcd1234.png");
        insert_item(&pool, &img).await.unwrap();

        update_item_content(
            &pool,
            UpdateItemContentInput {
                id: "txt",
                content: "HELLO RUST",
                sub_kind: None,
                search_text: Some("HELLO RUST"),
                summary: Some("HELLO RUST"),
                size: 10,
                is_sensitive: false,
            },
        )
        .await
        .unwrap();

        update_item_search_text(&pool, "img", Some("InvoiceReceipt2026"))
            .await
            .unwrap();

        let ocr_hits = query_items(
            &pool,
            &ClipboardItemQuery {
                keyword: Some("InvoiceReceipt2026".to_owned()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(ids(&ocr_hits), ["img"]);

        let edited = find_item_by_id(&pool, "txt").await.unwrap().unwrap();
        assert_eq!(edited.content, "HELLO RUST");
        assert_eq!(edited.size, Some(10));
    }

    #[tokio::test]
    async fn list_viewable_image_candidates_respects_filter_and_order() {
        let pool = memory_pool().await;
        let mut img1 = sample_item("img1");
        img1.kind = ClipboardKind::Image;
        img1.content = "1111aaaa.png".to_owned();
        img1.content_hash = content_hash(ClipboardKind::Image, "1111aaaa.png");
        img1.updated_at = DateTime::from_timestamp(100, 0).unwrap();

        let mut file_item = sample_item("file1");
        file_item.kind = ClipboardKind::Files;
        file_item.content = r#"["C:\\tmp\\shot.jpg"]"#.to_owned();
        file_item.content_hash = content_hash(ClipboardKind::Files, &file_item.content);
        file_item.updated_at = DateTime::from_timestamp(200, 0).unwrap();

        let txt = sample_item("txt1");
        insert_item(&pool, &img1).await.unwrap();
        insert_item(&pool, &file_item).await.unwrap();
        insert_item(&pool, &txt).await.unwrap();

        let list = list_viewable_image_candidates(&pool, &ClipboardItemQuery::default())
            .await
            .unwrap();
        let candidate_ids: Vec<&str> = list.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(candidate_ids, ["file1", "img1"]);
    }

    #[tokio::test]
    async fn soft_delete_restore_and_purge_lifecycle() {
        let pool = memory_pool().await;
        let mut img_a = sample_item("a");
        img_a.kind = ClipboardKind::Image;
        img_a.content = "shared.png".to_owned();
        img_a.content_hash = content_hash(ClipboardKind::Image, "shared.png");

        let mut img_b = sample_item("b");
        img_b.kind = ClipboardKind::Image;
        img_b.content = "shared.png".to_owned();
        img_b.content_hash = content_hash(ClipboardKind::Image, "shared.png");

        let txt = sample_item("t");
        insert_item(&pool, &img_a).await.unwrap();
        insert_item(&pool, &img_b).await.unwrap();
        insert_item(&pool, &txt).await.unwrap();

        // 软删除 a 和 t；活动查询应不再包含它们，但回收站与全量图片引用集合保留。
        let moved = soft_delete_items(&pool, &["a".to_owned(), "t".to_owned()])
            .await
            .unwrap();
        assert_eq!(moved.len(), 2);
        assert_eq!(count_trashed_items(&pool).await.unwrap(), 2);
        assert_eq!(
            ids(&query_items(&pool, &ClipboardItemQuery::default())
                .await
                .unwrap()),
            ["b"]
        );

        let all_imgs = list_all_image_file_names(&pool).await.unwrap();
        assert!(all_imgs.contains("shared.png"));

        // 还原 t 后恢复活跃，count_trashed_items 变为 1。
        let restored = restore_deleted_items(&pool, &["t".to_owned()])
            .await
            .unwrap();
        assert_eq!(restored, vec!["t"]);
        assert_eq!(count_trashed_items(&pool).await.unwrap(), 1);
        assert!(find_item_by_id(&pool, "t").await.unwrap().is_some());

        // 永久清空 a：由于 b 仍引用 shared.png，unreferenced_image_files 不得将其列入待删。
        let purged = purge_trashed_items(&pool, &["a".to_owned()]).await.unwrap();
        assert_eq!(purged.removed, 1);
        assert!(unreferenced_image_files(&pool, &purged.image_files)
            .await
            .unwrap()
            .is_empty());

        // 清空 b 后，shared.png 不再被任何行引用。
        let cleared = clear_items(&pool, true, true).await.unwrap();
        let unreferenced = unreferenced_image_files(&pool, &cleared.image_files)
            .await
            .unwrap();
        assert_eq!(unreferenced, vec!["shared.png".to_owned()]);
    }

    #[tokio::test]
    async fn purge_expired_trash_drops_only_items_older_than_cutoff() {
        let pool = memory_pool().await;
        insert_item(&pool, &sample_item("old")).await.unwrap();
        insert_item(&pool, &sample_item("fresh")).await.unwrap();

        let old_deleted = DateTime::from_timestamp(1_000, 0).unwrap();
        let fresh_deleted = DateTime::from_timestamp(9_000, 0).unwrap();
        sqlx::query("UPDATE clipboard_items SET deleted_at = ? WHERE id = 'old'")
            .bind(old_deleted)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE clipboard_items SET deleted_at = ? WHERE id = 'fresh'")
            .bind(fresh_deleted)
            .execute(&pool)
            .await
            .unwrap();

        let cutoff = DateTime::from_timestamp(5_000, 0).unwrap();
        let outcome = purge_expired_trash(&pool, cutoff).await.unwrap();
        assert_eq!(outcome.removed, 1);
        assert_eq!(count_trashed_items(&pool).await.unwrap(), 1);
        let (remaining, total) = list_trashed_items(&pool, 20, 0).await.unwrap();
        assert_eq!(total, 1);
        assert_eq!(remaining[0].id, "fresh");
    }

    #[tokio::test]
    async fn regex_search_matches_case_insensitively_and_rejects_invalid_pattern() {
        let pool = memory_pool().await;
        let mut a = sample_item("ip");
        a.content = "server 192.168.10.42 ready".to_owned();
        a.search_text = Some(a.content.clone());
        let mut b = sample_item("other");
        b.content = "plain text".to_owned();
        b.search_text = Some("plain text".to_owned());
        insert_item(&pool, &a).await.unwrap();
        insert_item(&pool, &b).await.unwrap();

        let (hits, total) = query_items_page(
            &pool,
            &ClipboardItemQuery {
                keyword: Some(r"192\.168\.\d+\.\d+".to_owned()),
                regex: true,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(total, 1);
        assert_eq!(ids(&hits), ["ip"]);

        let err = query_items_page(
            &pool,
            &ClipboardItemQuery {
                keyword: Some("[unclosed".to_owned()),
                regex: true,
                ..Default::default()
            },
        )
        .await;
        assert!(err.is_err());
    }
}
