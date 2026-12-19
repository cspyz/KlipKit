import { Input, type InputProps, type InputRef } from "antd";
import type {
  ChangeEvent,
  CompositionEvent,
  FC,
  FocusEvent,
  KeyboardEvent,
  MouseEvent,
} from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSnapshot } from "valtio";
import KeyHint from "@/components/KeyHint";
import Tooltip from "@/components/Tooltip";
import { prepareClipboardWindowEditableFocus } from "@/hooks/useClipboardWindowEditableFocus";
import {
  addRecentSearch,
  clearRecentSearches,
  clipboardViewState,
} from "@/stores/clipboardView";
import { cn } from "@/utils/cn";

interface SearchInputProps extends Omit<InputProps, "prefix"> {
  blurToken?: number;
  clearToken?: number;
  focusToken?: number;
  onSelectHistory?: (keyword: string) => void;
}

/**
 * 带快捷键提示的搜索输入框，支持 ⌘F / Ctrl+F 聚焦。
 * IME 拼音/日文组合输入期间抑制 onChange，待 compositionend 再补发一次，
 * 避免上层防抖/受控逻辑被中间态拼字串污染。
 */
const SearchInput: FC<SearchInputProps> = (props) => {
  const {
    blurToken = 0,
    className,
    clearToken = 0,
    focusToken = 0,
    onBlur,
    onChange,
    onCompositionEnd,
    onCompositionStart,
    onFocus,
    onPressEnter,
    onSelectHistory,
    ...rest
  } = props;

  const { t } = useTranslation("clipboard");
  const { recentSearches, searchRegex } = useSnapshot(clipboardViewState);
  const [focused, setFocused] = useState(false);
  const [currentValue, setCurrentValue] = useState("");
  const [historySeed, setHistorySeed] = useState({ token: 0, value: "" });
  const inputRef = useRef<InputRef>(null);
  const composingRef = useRef(false);
  const hasText = currentValue.length > 0;

  const isRegexInvalid = useMemo(() => {
    if (!searchRegex) return false;
    const trimmed = currentValue.trim();
    if (!trimmed) return false;
    try {
      new RegExp(trimmed);
      return false;
    } catch {
      return true;
    }
  }, [currentValue, searchRegex]);

  /**
   * 聚焦搜索框并选中已有内容，便于直接覆盖输入。
   */
  const focusSearch = useCallback(async () => {
    if (!inputRef.current) return;

    await prepareClipboardWindowEditableFocus();
    inputRef.current?.focus({ cursor: "all" });
  }, []);

  useEffect(() => {
    if (clearToken <= 0) return;

    setCurrentValue("");
    setHistorySeed((current) => {
      return { token: current.token + 1, value: "" };
    });
  }, [clearToken]);

  useEffect(() => {
    if (blurToken <= 0) return;

    inputRef.current?.blur();
    setFocused(false);
  }, [blurToken]);

  useEffect(() => {
    if (focusToken <= 0) return;

    const frame = requestAnimationFrame(() => {
      void focusSearch();
    });

    return () => {
      cancelAnimationFrame(frame);
    };
  }, [focusToken, focusSearch]);

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    setCurrentValue(event.target.value);
    if (composingRef.current) return;

    onChange?.(event);
  };

  const handleCompositionStart = (
    event: CompositionEvent<HTMLInputElement>,
  ) => {
    composingRef.current = true;

    onCompositionStart?.(event);
  };

  const handleCompositionEnd = (event: CompositionEvent<HTMLInputElement>) => {
    composingRef.current = false;

    onCompositionEnd?.(event);
    // composition 结束时浏览器已派发最后一次 input，但被上面挡掉了，这里补一次。
    onChange?.(event as unknown as ChangeEvent<HTMLInputElement>);
  };

  const handleFocus = (event: FocusEvent<HTMLInputElement>) => {
    setFocused(true);
    setCurrentValue(event.target.value);
    onFocus?.(event);
  };

  const handleBlur = (event: FocusEvent<HTMLInputElement>) => {
    setFocused(false);
    const val = event.target.value.trim();
    if (val) {
      addRecentSearch(val);
    }
    onBlur?.(event);
  };

  const handlePressEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    const val = event.currentTarget.value.trim();
    if (val) {
      addRecentSearch(val);
    }
    onPressEnter?.(event);
  };

  const handleHistoryMouseDown = (event: MouseEvent<HTMLButtonElement>) => {
    // 防止点击历史项时先触发输入框 blur 导致弹层提前卸载。
    event.preventDefault();
  };

  const handleSelectHistoryTerm = (term: string) => {
    addRecentSearch(term);
    setCurrentValue(term);
    setHistorySeed((current) => {
      return { token: current.token + 1, value: term };
    });
    onSelectHistory?.(term);
    setFocused(false);
  };

  const handleToggleRegex = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    clipboardViewState.searchRegex = !clipboardViewState.searchRegex;
  };

  const showHistoryPopover = focused && !hasText && recentSearches.length > 0;

  return (
    <div className="relative">
      <Input
        autoCapitalize="off"
        autoCorrect="off"
        className={cn("rounded-2.5!", className)}
        data-allow-global-keyboard="true"
        defaultValue={historySeed.value}
        key={`${clearToken}:${historySeed.token}`}
        onBlur={handleBlur}
        onChange={handleChange}
        onCompositionEnd={handleCompositionEnd}
        onCompositionStart={handleCompositionStart}
        onFocus={handleFocus}
        onPressEnter={handlePressEnter}
        prefix={
          <KeyHint
            hintKey="F"
            iconName="i-lucide:search"
            onKeyPress={focusSearch}
          />
        }
        ref={inputRef}
        spellCheck={false}
        status={isRegexInvalid ? "error" : void 0}
        suffix={
          <Tooltip
            title={t(
              isRegexInvalid ? "header.regexInvalid" : "header.regexToggle",
            )}
          >
            <button
              aria-label={t("header.regexToggle")}
              aria-pressed={searchRegex}
              className={cn(
                "cursor-pointer rounded-1 border px-1 py-0.25 font-mono text-[11px] leading-tight transition-colors",
                searchRegex
                  ? isRegexInvalid
                    ? "border-ant-error bg-ant-error/10 text-ant-error"
                    : "border-ant-primary bg-ant-primary text-white"
                  : "border-transparent bg-transparent text-ant-tertiary hover:bg-ant-fill-secondary hover:text-ant-text",
              )}
              onClick={handleToggleRegex}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              type="button"
            >
              .*
            </button>
          </Tooltip>
        }
        variant="filled"
        {...rest}
      />

      {showHistoryPopover ? (
        <div className="absolute top-full left-0 z-50 mt-1 w-56 rounded-2 border border-ant-border-secondary bg-ant-elevated p-2 shadow-lg">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-ant-tertiary">
            <span>{t("header.recentSearches")}</span>
            <button
              className="cursor-pointer border-0 bg-transparent p-0 text-[11px] text-ant-secondary hover:text-ant-primary"
              onClick={clearRecentSearches}
              onMouseDown={handleHistoryMouseDown}
              type="button"
            >
              {t("header.clearSearchHistory")}
            </button>
          </div>
          <div className="flex flex-wrap gap-1">
            {recentSearches.map((term) => {
              return (
                <button
                  className="max-w-full cursor-pointer truncate rounded-1 border border-ant-border-secondary bg-ant-fill-quaternary px-1.5 py-0.5 text-ant-text text-xs transition-colors hover:border-ant-primary hover:text-ant-primary"
                  key={term}
                  onClick={() => {
                    handleSelectHistoryTerm(term);
                  }}
                  onMouseDown={handleHistoryMouseDown}
                  type="button"
                >
                  {term}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default SearchInput;
