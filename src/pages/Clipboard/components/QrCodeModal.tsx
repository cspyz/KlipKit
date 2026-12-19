import { Button, Empty, Modal, QRCode, Spin } from "antd";
import type { FC } from "react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  copyPlainTextToClipboard,
  decodeClipboardImageQr,
  getClipboardPreviewPayload,
  openExternalUrl,
} from "@/commands";
import type { ClipboardItem } from "@/types/clipboard";

export type QrModalMode = "decode" | "generate";

interface QrCodeModalProps {
  item: ClipboardItem | null;
  mode: QrModalMode | null;
  onClose: () => void;
}

const HTTP_URL_RE = /^https?:\/\/\S+$/i;

/**
 * 离线二维码弹窗：支持文本生成二维码 / 图片离线扫描解码并复制或打开链接。
 */
const QrCodeModal: FC<QrCodeModalProps> = (props) => {
  const { item, mode, onClose } = props;
  const { t } = useTranslation(["clipboard", "common"]);
  const [loading, setLoading] = useState(false);
  const [qrText, setQrText] = useState("");
  const [decodedList, setDecodedList] = useState<string[]>([]);

  useEffect(() => {
    if (!item || !mode) return;

    let cancelled = false;
    setLoading(true);
    setQrText("");
    setDecodedList([]);

    if (mode === "generate") {
      void getClipboardPreviewPayload(item.id)
        .then((payload) => {
          if (!cancelled) {
            setQrText(payload?.text ?? item.summary ?? "");
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      void decodeClipboardImageQr(item.id)
        .then((results) => {
          if (!cancelled) {
            setDecodedList(results);
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [item, mode]);

  const handleCopyText = async (value: string) => {
    if (!value) return;
    await copyPlainTextToClipboard(value, { isReplay: mode === "generate" });
  };

  return (
    <Modal
      destroyOnHidden
      footer={null}
      onCancel={onClose}
      open={Boolean(item && mode)}
      title={
        mode === "decode"
          ? t("clipboard:qr.decodeTitle")
          : t("clipboard:qr.generateTitle")
      }
      width={360}
    >
      <Spin spinning={loading}>
        {mode === "generate" ? (
          <div className="flex flex-col items-center gap-3 py-2">
            {qrText ? (
              <>
                <QRCode
                  bgColor="#ffffff"
                  bordered={false}
                  size={210}
                  value={qrText.slice(0, 1200)}
                />
                {qrText.length > 1200 ? (
                  <span className="text-ant-warning text-xs">
                    {t("clipboard:qr.truncatedNotice")}
                  </span>
                ) : null}
                <div className="line-clamp-3 w-full break-all rounded-1.5 border border-ant-border-secondary bg-ant-fill-quaternary p-2 text-ant-secondary text-xs">
                  {qrText}
                </div>
                <Button
                  onClick={() => {
                    void handleCopyText(qrText);
                  }}
                  size="small"
                  type="primary"
                >
                  {t("clipboard:quickActions.copy")}
                </Button>
              </>
            ) : !loading ? (
              <Empty
                description={t("clipboard:qr.emptySource")}
                image={Empty.PRESENTED_IMAGE_SIMPLE}
              />
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-2 py-2">
            {decodedList.length > 0 ? (
              decodedList.map((entry) => {
                const isHttp = HTTP_URL_RE.test(entry);
                return (
                  <div
                    className="flex flex-col gap-1.5 rounded-1.5 border border-ant-border-secondary bg-ant-fill-quaternary p-2"
                    key={entry}
                  >
                    <div className="max-h-28 select-text overflow-y-auto break-all text-ant-text text-xs leading-relaxed">
                      {entry}
                    </div>
                    <div className="flex items-center justify-end gap-1.5">
                      {isHttp ? (
                        <Button
                          onClick={() => {
                            void openExternalUrl(entry);
                          }}
                          size="small"
                        >
                          {t("clipboard:quickActions.openLink")}
                        </Button>
                      ) : null}
                      <Button
                        onClick={() => {
                          void handleCopyText(entry);
                        }}
                        size="small"
                        type="primary"
                      >
                        {t("clipboard:quickActions.copy")}
                      </Button>
                    </div>
                  </div>
                );
              })
            ) : !loading ? (
              <Empty
                description={t("clipboard:qr.notDetected")}
                image={Empty.PRESENTED_IMAGE_SIMPLE}
              />
            ) : null}
          </div>
        )}
      </Spin>
    </Modal>
  );
};

export default QrCodeModal;
