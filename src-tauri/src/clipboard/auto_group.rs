//! 智能自动归类规则匹配：在剪贴板新条目入库前，按规则顺序匹配来源应用、类型或关键词/正则，
//! 命中时自动填充 `group_id`。

use regex::Regex;

use crate::db::models::ClipboardItem;
use crate::settings::AutoGroupRule;

/// 返回第一个启用的、全部非空条件均命中的规则的目标分组 `group_id`。
pub fn match_auto_group_rule(
    rules: &[AutoGroupRule],
    item: &ClipboardItem,
    source_app_id: Option<&str>,
) -> Option<String> {
    for rule in rules {
        if !rule.enabled || rule.group_id.trim().is_empty() {
            continue;
        }

        if let Some(expected_kind) = rule.kind {
            if item.kind != expected_kind {
                continue;
            }
        }

        if let Some(expected_app_id) = rule
            .source_app_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let matches_app =
                source_app_id.is_some_and(|actual| actual.eq_ignore_ascii_case(expected_app_id));
            if !matches_app {
                continue;
            }
        }

        if let Some(keyword) = rule
            .keyword
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !item_matches_keyword(item, keyword, rule.is_regex) {
                continue;
            }
        }

        return Some(rule.group_id.clone());
    }

    None
}

fn item_matches_keyword(item: &ClipboardItem, keyword: &str, is_regex: bool) -> bool {
    let candidates = [
        item.search_text.as_deref(),
        Some(item.content.as_str()),
        item.note.as_deref(),
    ];

    if is_regex {
        let Ok(re) = Regex::new(keyword) else {
            return false;
        };
        return candidates
            .into_iter()
            .flatten()
            .any(|text| re.is_match(text));
    }

    let needle = keyword.to_lowercase();
    candidates
        .into_iter()
        .flatten()
        .any(|text| text.to_lowercase().contains(&needle))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::items::content_hash;
    use crate::db::models::{ClipboardKind, Platform};
    use chrono::Utc;

    fn sample_text(content: &str, source_app_id: Option<&str>) -> ClipboardItem {
        let now = Utc::now();
        ClipboardItem {
            id: "i1".to_owned(),
            kind: ClipboardKind::Text,
            sub_kind: None,
            group_id: None,
            source_app_id: source_app_id.map(str::to_owned),
            content: content.to_owned(),
            content_hash: content_hash(ClipboardKind::Text, content),
            search_text: Some(content.to_owned()),
            summary: Some(content.to_owned()),
            file_types: None,
            size: None,
            width: None,
            height: None,
            use_count: 1,
            is_favorite: false,
            is_pinned: false,
            is_sensitive: false,
            platform: Platform::Windows,
            note: None,
            created_at: now,
            updated_at: now,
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

    #[test]
    fn matches_enabled_rule_across_app_kind_and_keyword() {
        let rules = vec![
            AutoGroupRule {
                id: "r1".to_owned(),
                enabled: false,
                name: "Disabled".to_owned(),
                group_id: "g_disabled".to_owned(),
                kind: None,
                source_app_id: None,
                keyword: None,
                is_regex: false,
            },
            AutoGroupRule {
                id: "r2".to_owned(),
                enabled: true,
                name: "GitHub URLs".to_owned(),
                group_id: "g_work".to_owned(),
                kind: Some(ClipboardKind::Text),
                source_app_id: Some(r"C:\Apps\Chrome.exe".to_owned()),
                keyword: Some("github.com".to_owned()),
                is_regex: false,
            },
            AutoGroupRule {
                id: "r3".to_owned(),
                enabled: true,
                name: "Ticket Regex".to_owned(),
                group_id: "g_tickets".to_owned(),
                kind: None,
                source_app_id: None,
                keyword: Some(r"^JIRA-\d+$".to_owned()),
                is_regex: true,
            },
        ];

        let url_item = sample_text(
            "https://github.com/cspyz/KlipKit",
            Some(r"c:\apps\chrome.exe"),
        );
        assert_eq!(
            match_auto_group_rule(&rules, &url_item, url_item.source_app_id.as_deref()).as_deref(),
            Some("g_work")
        );

        let ticket = sample_text("JIRA-402", None);
        assert_eq!(
            match_auto_group_rule(&rules, &ticket, None).as_deref(),
            Some("g_tickets")
        );

        let plain = sample_text("hello world", None);
        assert_eq!(match_auto_group_rule(&rules, &plain, None), None);
    }
}
