import {
  AutoComplete,
  Button,
  Empty,
  Input,
  Modal,
  Select,
  Switch,
  Tag,
} from "antd";
import type { FC } from "react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSnapshot } from "valtio";
import {
  applyAutoGroupRulesToHistory,
  listClipboardGroups,
  listClipboardSourceApps,
} from "@/commands";
import ClipboardGroupIcon from "@/components/ClipboardGroupIcon";
import CustomIconButton from "@/components/CustomIconButton";
import Dropdown from "@/components/Dropdown";
import Tooltip from "@/components/Tooltip";
import { settingsState, updateSettings } from "@/stores/settings";
import type {
  ClipboardApp,
  ClipboardCategory,
  ClipboardGroupRecord,
} from "@/types/clipboard";
import type { AutoGroupRule } from "@/types/settings";
import { getMessageApi } from "@/utils/feedback";

interface AutoGroupRulesModalProps {
  open: boolean;
  onCancel: () => void;
}

/**
 * 智能自动归类规则管理弹窗：支持基于内容类型、来源应用、关键词/正则匹配自动分入指定自定义分组。
 */
const AutoGroupRulesModal: FC<AutoGroupRulesModalProps> = (props) => {
  const { onCancel, open } = props;
  const { t } = useTranslation(["preferences", "clipboard", "common"]);
  const settings = useSnapshot(settingsState);
  const rules = settings.clipboard.autoGroupRules;

  const [groups, setGroups] = useState<ClipboardGroupRecord[]>([]);
  const [sourceApps, setSourceApps] = useState<ClipboardApp[]>([]);
  const [saving, setSaving] = useState(false);
  const [applyingHistory, setApplyingHistory] = useState(false);

  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [groupId, setGroupId] = useState<string | undefined>(void 0);
  const [kind, setKind] = useState<ClipboardCategory | undefined>(void 0);
  const [sourceAppId, setSourceAppId] = useState("");
  const [keyword, setKeyword] = useState("");
  const [isRegex, setIsRegex] = useState(false);

  const resetForm = useCallback(() => {
    setEditingRuleId(null);
    setName("");
    setGroupId(void 0);
    setKind(void 0);
    setSourceAppId("");
    setKeyword("");
    setIsRegex(false);
  }, []);

  useEffect(() => {
    if (!open) return;

    resetForm();
    void Promise.all([listClipboardGroups(), listClipboardSourceApps()])
      .then(([nextGroups, nextApps]) => {
        setGroups(nextGroups);
        setSourceApps(nextApps);
      })
      .catch(() => {
        // 错误提示与日志已由 commands 层统一收口。
      });
  }, [open, resetForm]);

  const groupMap = new Map<string, ClipboardGroupRecord>();
  for (const record of groups) {
    groupMap.set(record.id, record);
  }

  const persistRules = async (nextRules: AutoGroupRule[]) => {
    setSaving(true);
    try {
      await updateSettings({
        clipboard: {
          autoGroupRules: nextRules,
        },
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitRule = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      getMessageApi().warning(t("preferences:autoGroupRules.nameRequired"));
      return;
    }

    if (!groupId) {
      getMessageApi().warning(t("preferences:autoGroupRules.groupRequired"));
      return;
    }

    const trimmedKeyword = keyword.trim();
    const trimmedAppId = sourceAppId.trim();
    if (!kind && !trimmedAppId && !trimmedKeyword) {
      getMessageApi().warning(
        t("preferences:autoGroupRules.conditionRequired"),
      );
      return;
    }

    if (isRegex && trimmedKeyword) {
      try {
        new RegExp(trimmedKeyword);
      } catch {
        getMessageApi().error(t("preferences:autoGroupRules.invalidRegex"));
        return;
      }
    }

    const existing = editingRuleId
      ? (rules.find((rule) => {
          return rule.id === editingRuleId;
        }) ?? null)
      : null;

    const nextRule: AutoGroupRule = {
      enabled: existing?.enabled ?? true,
      groupId,
      id: existing?.id ?? crypto.randomUUID(),
      isRegex,
      keyword: trimmedKeyword || null,
      kind: kind ?? null,
      name: trimmedName,
      sourceAppId: trimmedAppId || null,
    };

    const nextRules = existing
      ? rules.map((rule) => {
          return rule.id === existing.id ? nextRule : rule;
        })
      : [...rules, nextRule];

    await persistRules(nextRules);
    getMessageApi().success(t("preferences:autoGroupRules.saved"));
    resetForm();
  };

  const handleToggleRule = async (id: string, enabled: boolean) => {
    const nextRules = rules.map((rule) => {
      return rule.id === id ? { ...rule, enabled } : rule;
    });
    await persistRules(nextRules);
  };

  const handleDeleteRule = async (id: string) => {
    const nextRules = rules.filter((rule) => {
      return rule.id !== id;
    });
    await persistRules(nextRules);
    if (editingRuleId === id) {
      resetForm();
    }
  };

  const handleEditRule = (rule: AutoGroupRule) => {
    setEditingRuleId(rule.id);
    setName(rule.name);
    setGroupId(rule.groupId);
    setKind(rule.kind ?? void 0);
    setSourceAppId(rule.sourceAppId ?? "");
    setKeyword(rule.keyword ?? "");
    setIsRegex(rule.isRegex);
  };

  const handleMoveRule = async (index: number, delta: -1 | 1) => {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= rules.length) return;

    const nextRules = [...rules];
    const [moved] = nextRules.splice(index, 1);
    nextRules.splice(targetIndex, 0, moved);
    await persistRules(nextRules);
  };

  const handleApplyToHistory = async (onlyUngrouped: boolean) => {
    setApplyingHistory(true);
    try {
      const updated = await applyAutoGroupRulesToHistory(onlyUngrouped);
      if (updated > 0) {
        getMessageApi().success(
          t("preferences:autoGroupRules.applySuccess", { count: updated }),
        );
      } else {
        getMessageApi().info(t("preferences:autoGroupRules.applyEmpty"));
      }
    } finally {
      setApplyingHistory(false);
    }
  };

  const groupOptions = groups.map((record) => {
    return {
      label: (
        <span className="inline-flex items-center gap-1.5">
          <ClipboardGroupIcon icon={record.icon} inheritColor />
          <span>{record.name}</span>
        </span>
      ),
      value: record.id,
    };
  });

  const appOptions = sourceApps.map((app) => {
    return {
      label: `${app.name} (${app.id})`,
      value: app.id,
    };
  });

  const kindOptions: Array<{ label: string; value: ClipboardCategory }> = [
    { label: t("clipboard:groups.text"), value: "text" },
    { label: t("clipboard:groups.image"), value: "image" },
    { label: t("clipboard:groups.files"), value: "files" },
  ];

  return (
    <Modal
      destroyOnHidden
      footer={null}
      onCancel={onCancel}
      open={open}
      title={t("preferences:autoGroupRules.modalTitle")}
      width={560}
    >
      <div className="flex flex-col gap-4 pt-1">
        <div className="max-h-56 overflow-y-auto rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary p-2">
          {rules.length > 0 ? (
            <div className="flex flex-col gap-2">
              {rules.map((rule, index) => {
                const targetGroup = groupMap.get(rule.groupId);
                return (
                  <div
                    className="flex items-center justify-between gap-2 rounded-1.5 border border-ant-border-secondary bg-ant-container px-2.5 py-2"
                    key={rule.id}
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-ant-text text-sm">
                          {rule.name}
                        </span>
                        <Tag className="m-0!" color="blue">
                          {targetGroup?.name ?? rule.groupId}
                        </Tag>
                      </div>
                      <div className="flex flex-wrap gap-1 text-xs">
                        {rule.kind ? (
                          <Tag className="m-0!">
                            {t(`clipboard:groups.${rule.kind}`)}
                          </Tag>
                        ) : null}
                        {rule.sourceAppId ? (
                          <Tag className="m-0!">
                            {t("preferences:autoGroupRules.appTag", {
                              app: rule.sourceAppId,
                            })}
                          </Tag>
                        ) : null}
                        {rule.keyword ? (
                          <Tag className="m-0!">
                            {rule.isRegex ? `/${rule.keyword}/` : rule.keyword}
                          </Tag>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <Switch
                        checked={rule.enabled}
                        disabled={saving || applyingHistory}
                        onChange={(checked) => {
                          void handleToggleRule(rule.id, checked);
                        }}
                        size="small"
                      />
                      <Tooltip title={t("preferences:autoGroupRules.moveUp")}>
                        <CustomIconButton
                          aria-label={t("preferences:autoGroupRules.moveUp")}
                          disabled={saving || applyingHistory || index === 0}
                          icon={
                            <i
                              aria-hidden="true"
                              className="i-lucide:chevron-up text-sm!"
                            />
                          }
                          onClick={() => {
                            void handleMoveRule(index, -1);
                          }}
                          size="small"
                          type="text"
                        />
                      </Tooltip>
                      <Tooltip title={t("preferences:autoGroupRules.moveDown")}>
                        <CustomIconButton
                          aria-label={t("preferences:autoGroupRules.moveDown")}
                          disabled={
                            saving ||
                            applyingHistory ||
                            index === rules.length - 1
                          }
                          icon={
                            <i
                              aria-hidden="true"
                              className="i-lucide:chevron-down text-sm!"
                            />
                          }
                          onClick={() => {
                            void handleMoveRule(index, 1);
                          }}
                          size="small"
                          type="text"
                        />
                      </Tooltip>
                      <Tooltip title={t("common:actions.edit")}>
                        <CustomIconButton
                          aria-label={t("common:actions.edit")}
                          disabled={saving}
                          icon={
                            <i
                              aria-hidden="true"
                              className="i-lucide:pencil text-sm!"
                            />
                          }
                          onClick={() => {
                            handleEditRule(rule);
                          }}
                          size="small"
                          type="text"
                        />
                      </Tooltip>
                      <Tooltip title={t("common:actions.delete")}>
                        <CustomIconButton
                          aria-label={t("common:actions.delete")}
                          danger
                          disabled={saving}
                          icon={
                            <i
                              aria-hidden="true"
                              className="i-lucide:trash-2 text-sm!"
                            />
                          }
                          onClick={() => {
                            void handleDeleteRule(rule.id);
                          }}
                          size="small"
                          type="text"
                        />
                      </Tooltip>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty
              description={t("preferences:autoGroupRules.empty")}
              image={Empty.PRESENTED_IMAGE_SIMPLE}
            />
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <Dropdown
            disabled={rules.length === 0 || saving || applyingHistory}
            menu={{
              items: [
                {
                  key: "ungrouped",
                  label: t("preferences:autoGroupRules.applyUngroupedOnly"),
                },
                {
                  key: "all",
                  label: t("preferences:autoGroupRules.applyAllItems"),
                },
              ],
              onClick: (info) => {
                void handleApplyToHistory(info.key === "ungrouped");
              },
            }}
            trigger={["click"]}
          >
            <Button
              disabled={rules.length === 0 || saving}
              icon={
                <i aria-hidden="true" className="i-lucide:wand-2 text-xs!" />
              }
              loading={applyingHistory}
              size="small"
            >
              {t("preferences:autoGroupRules.applyToHistory")}
            </Button>
          </Dropdown>
        </div>

        <div className="flex flex-col gap-2.5 rounded-2 border border-ant-border-secondary bg-ant-fill-quaternary p-3">
          <div className="font-medium text-ant-text text-xs">
            {editingRuleId
              ? t("preferences:autoGroupRules.editRuleTitle")
              : t("preferences:autoGroupRules.addRuleTitle")}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Input
              onChange={(event) => {
                setName(event.target.value);
              }}
              placeholder={t("preferences:autoGroupRules.namePlaceholder")}
              value={name}
            />
            <Select
              onChange={setGroupId}
              options={groupOptions}
              placeholder={t("preferences:autoGroupRules.groupPlaceholder")}
              value={groupId}
            />
            <Select
              allowClear
              onChange={(val) => {
                setKind(val);
              }}
              options={kindOptions}
              placeholder={t("preferences:autoGroupRules.kindPlaceholder")}
              value={kind}
            />
            <AutoComplete
              allowClear
              onChange={(val) => {
                setSourceAppId(val ?? "");
              }}
              options={appOptions}
              placeholder={t("preferences:autoGroupRules.appPlaceholder")}
              value={sourceAppId}
            />
          </div>

          <div className="flex items-center gap-2">
            <Input
              className="flex-1"
              onChange={(event) => {
                setKeyword(event.target.value);
              }}
              placeholder={t("preferences:autoGroupRules.keywordPlaceholder")}
              value={keyword}
            />
            <div className="flex shrink-0 items-center gap-1.5">
              <Switch checked={isRegex} onChange={setIsRegex} size="small" />
              <span className="text-ant-secondary text-xs">
                {t("preferences:autoGroupRules.isRegex")}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            {editingRuleId ? (
              <Button disabled={saving} onClick={resetForm} size="small">
                {t("common:actions.cancel")}
              </Button>
            ) : null}
            <Button
              loading={saving}
              onClick={() => {
                void handleSubmitRule();
              }}
              size="small"
              type="primary"
            >
              {editingRuleId
                ? t("common:actions.save")
                : t("preferences:autoGroupRules.addButton")}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

export default AutoGroupRulesModal;
