//! 写回回环抑制与软件内复制识别。
//!
//! 1. **内容哈希护栏（跨平台）**：写回前登记 `content_hash`，监听读回时比对并消费；
//! 2. **Windows 剪贴板序列号护栏（`GetClipboardSequenceNumber()`）**：解决 `clipboard-rs`
//!    写回 HTML 自动外包 `<html><body><!--StartFragment-->`、写回图片走 `CF_DIBV5`
//!    重编码导致哈希变化的问题。写回前启用 [`WritebackScope`] 记录写入跨越的序列号区间，
//!    监听触发时先比对序列号即可零误差跳过；
//! 3. **`record_internal_copy` 开关语义**（默认 `false`）：
//!    - `false`：所有软件内写回与内部原生复制均不重复入库；
//!    - `true`：复用已有历史条目（`is_replay = true`，点复制/回车粘贴）仍抑制，防止格式转换产生
//!      克隆条目；派生新内容（`is_replay = false`，OCR/裁切/打码/合并/Base64/色块等）允许入库。

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 登记的写回指纹 / 序列号在多久内有效。
const SUPPRESS_TTL: Duration = Duration::from_secs(4);
/// 记录单次写回允许递增的最大序列号步长，防止极端异常值污染队列。
const MAX_SEQUENCE_SPAN: u32 = 32;

pub struct WritebackGuard {
    pending: Mutex<Vec<Pending>>,
    pending_sequences: Mutex<Vec<PendingSequence>>,
    in_flight: AtomicUsize,
}

struct Pending {
    content_hash: String,
    is_replay: bool,
    at: Instant,
}

struct PendingSequence {
    seq: u32,
    is_replay: bool,
    at: Instant,
}

/// 剪贴板写回作用域（RAII）：进入时记录写入前的系统剪贴板序列号并标记 `in_flight`，
/// 结束（Drop）时采集写入后的序列号，将递增区间登记到 [`WritebackGuard`]。
pub struct WritebackScope<'a> {
    guard: &'a WritebackGuard,
    seq_before: Option<u32>,
    is_replay: bool,
}

impl Drop for WritebackScope<'_> {
    fn drop(&mut self) {
        if let (Some(before), Some(after)) = (self.seq_before, current_clipboard_sequence_number())
        {
            let delta = after.wrapping_sub(before);
            if delta > 0 && delta <= MAX_SEQUENCE_SPAN {
                self.guard
                    .suppress_sequence_range(before, after, self.is_replay);
            }
        }
        self.guard.in_flight.fetch_sub(1, Ordering::AcqRel);
    }
}

/// 读取 Windows 当前系统剪贴板序列号；非 Windows 返回 `None`。
pub fn current_clipboard_sequence_number() -> Option<u32> {
    #[cfg(target_os = "windows")]
    {
        Some(unsafe { winapi::um::winuser::GetClipboardSequenceNumber() })
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

impl Default for WritebackGuard {
    fn default() -> Self {
        Self {
            pending: Mutex::new(Vec::new()),
            pending_sequences: Mutex::new(Vec::new()),
            in_flight: AtomicUsize::new(0),
        }
    }
}

impl WritebackGuard {
    pub fn new() -> Self {
        Self::default()
    }

    /// 开启一次剪贴板写回作用域，自动捕获写入产生的系统剪贴板序列号变更。
    /// `is_replay = true` 表示复用已有历史条目（始终防重）；`false` 表示软件内派生新内容。
    pub fn begin_writeback(&self, is_replay: bool) -> WritebackScope<'_> {
        self.in_flight.fetch_add(1, Ordering::AcqRel);
        let seq_before = current_clipboard_sequence_number();
        WritebackScope {
            guard: self,
            seq_before,
            is_replay,
        }
    }

    /// 若写回仍在进行中（极短竞态窗口），稍作等待以确保序列号完成登记。
    pub fn wait_if_writeback_in_flight(&self) {
        for _ in 0..12 {
            if self.in_flight.load(Ordering::Acquire) == 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// 登记 `[before+1 ..= after]` 区间内的 Windows 剪贴板序列号。
    pub fn suppress_sequence_range(&self, before: u32, after: u32, is_replay: bool) {
        let delta = after.wrapping_sub(before);
        if delta == 0 || delta > MAX_SEQUENCE_SPAN {
            return;
        }
        let mut pending = self
            .pending_sequences
            .lock()
            .expect("writeback sequence guard poisoned");
        pending.retain(|p| p.at.elapsed() <= SUPPRESS_TTL);
        let now = Instant::now();
        for offset in 1..=delta {
            let seq = before.wrapping_add(offset);
            if !pending.iter().any(|p| p.seq == seq) {
                pending.push(PendingSequence {
                    seq,
                    is_replay,
                    at: now,
                });
            }
        }
    }

    /// 判断指定剪贴板序列号是否由内部写回产生。
    ///
    /// - `!record_internal_copy`：无论 `is_replay` 真假，内部写回一律跳过；
    /// - `record_internal_copy`：仅跳过 `is_replay = true`（复用历史条目），派生复制放行。
    pub fn should_skip_sequence(&self, seq: u32, record_internal_copy: bool) -> bool {
        let mut pending = self
            .pending_sequences
            .lock()
            .expect("writeback sequence guard poisoned");
        pending.retain(|p| p.at.elapsed() <= SUPPRESS_TTL);

        let Some(index) = pending.iter().position(|p| p.seq == seq) else {
            return false;
        };

        let is_replay = pending[index].is_replay;
        if record_internal_copy && !is_replay {
            pending.remove(index);
            return false;
        }

        // 不立即移除：Windows 有时对同一次写入投递两次 WM_CLIPBOARDUPDATE，而任何新的外部复制
        // 必然推进序列号，依赖 TTL 过期即可安全屏蔽同 seq 的重复通知。
        true
    }

    /// 写回剪贴板前登记将写入内容的 `content_hash`（默认视为复用写回）。
    pub fn suppress(&self, content_hash: String) {
        self.suppress_with_kind(content_hash, true);
    }

    /// 写回剪贴板前登记将写入内容的 `content_hash` 与写入性质。
    pub fn suppress_with_kind(&self, content_hash: String, is_replay: bool) {
        let mut pending = self.pending.lock().expect("writeback guard poisoned");
        pending.retain(|p| p.at.elapsed() <= SUPPRESS_TTL);
        pending.push(Pending {
            content_hash,
            is_replay,
            at: Instant::now(),
        });
    }

    /// 兼容旧签名：默认按 `record_internal_copy = false` 判断。
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn should_skip(&self, content_hash: &str) -> bool {
        self.should_skip_with_settings(content_hash, false)
    }

    /// 按内容哈希与「记录软件内复制」设置判定是否跳过本次入库。
    pub fn should_skip_with_settings(
        &self,
        content_hash: &str,
        record_internal_copy: bool,
    ) -> bool {
        let mut pending = self.pending.lock().expect("writeback guard poisoned");
        pending.retain(|p| p.at.elapsed() <= SUPPRESS_TTL);

        let Some(index) = pending.iter().position(|p| p.content_hash == content_hash) else {
            return false;
        };
        let entry = pending.remove(index);

        !record_internal_copy || entry.is_replay
    }

    /// 单测用：直接塞一条已过期登记。
    #[cfg(test)]
    fn suppress_expired_for_test(&self, content_hash: String) {
        let mut pending = self.pending.lock().expect("writeback guard poisoned");
        pending.push(Pending {
            content_hash,
            is_replay: true,
            at: Instant::now() - SUPPRESS_TTL - Duration::from_millis(1),
        });
    }

    /// 单测用：直接塞一条已过期序列号登记。
    #[cfg(test)]
    fn suppress_expired_sequence_for_test(&self, seq: u32) {
        let mut pending = self
            .pending_sequences
            .lock()
            .expect("writeback sequence guard poisoned");
        pending.push(PendingSequence {
            seq,
            is_replay: true,
            at: Instant::now() - SUPPRESS_TTL - Duration::from_millis(1),
        });
    }

    /// 单测用：返回当前登记数量。
    #[cfg(test)]
    fn pending_len_for_test(&self) -> usize {
        let pending = self.pending.lock().expect("writeback guard poisoned");

        pending.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_once_then_resets() {
        let guard = WritebackGuard::new();
        guard.suppress("hash-a".to_owned());

        assert!(guard.should_skip("hash-a"));
        // 登记已消费，同内容的下一次（真实复制）不再被吞。
        assert!(!guard.should_skip("hash-a"));
    }

    #[test]
    fn supports_multiple_pending_hashes() {
        let guard = WritebackGuard::new();
        guard.suppress("hash-a".to_owned());
        guard.suppress("hash-b".to_owned());

        assert!(guard.should_skip("hash-a"));
        assert!(guard.should_skip("hash-b"));
        assert_eq!(guard.pending_len_for_test(), 0);
    }

    #[test]
    fn does_not_skip_unrelated_content() {
        let guard = WritebackGuard::new();
        guard.suppress("hash-a".to_owned());

        // 写回事件未到，先来了一次别的真实复制 → 不该被吞，登记仍在。
        assert!(!guard.should_skip("hash-b"));
        assert!(guard.should_skip("hash-a"));
    }

    #[test]
    fn expired_suppression_is_ignored() {
        let guard = WritebackGuard::new();
        guard.suppress_expired_for_test("hash-a".to_owned());

        assert!(!guard.should_skip("hash-a"));
    }

    #[test]
    fn sequence_guard_respects_record_internal_copy_and_replay_flags() {
        let guard = WritebackGuard::new();
        // 模拟复用历史条目（seq 10 -> 12）
        guard.suppress_sequence_range(10, 12, true);
        // 无论开关开或关，复用已有条目始终跳过，且可安全扛住重复系统通知。
        assert!(guard.should_skip_sequence(11, false));
        assert!(guard.should_skip_sequence(12, true));
        assert!(guard.should_skip_sequence(12, true));
        // 新外部复制推进到 13 时放行。
        assert!(!guard.should_skip_sequence(13, false));

        // 模拟软件内派生复制（例如 OCR/裁切，seq 20 -> 21）
        guard.suppress_sequence_range(20, 21, false);
        // 开关关闭（默认）：跳过，不重复入库。
        assert!(guard.should_skip_sequence(21, false));

        // 开关开启：派生复制放行一次入库并消费该次登记。
        assert!(!guard.should_skip_sequence(21, true));
        assert!(!guard.should_skip_sequence(21, false));
    }

    #[test]
    fn expired_sequence_is_ignored() {
        let guard = WritebackGuard::new();
        guard.suppress_expired_sequence_for_test(99);
        assert!(!guard.should_skip_sequence(99, false));
    }

    #[test]
    fn hash_fallback_respects_record_internal_copy_for_derived_copies() {
        let guard = WritebackGuard::new();
        guard.suppress_with_kind("derived-hash".to_owned(), false);
        assert!(!guard.should_skip_with_settings("derived-hash", true));

        guard.suppress_with_kind("derived-hash".to_owned(), false);
        assert!(guard.should_skip_with_settings("derived-hash", false));

        guard.suppress_with_kind("replay-hash".to_owned(), true);
        assert!(guard.should_skip_with_settings("replay-hash", true));
    }
}
