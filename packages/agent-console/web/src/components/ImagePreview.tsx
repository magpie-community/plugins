// 对话图片全屏预览：遮罩 + 原图，支持 Esc、点击遮罩或关闭按钮退出。
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icons";
import { t } from "../i18n/index.js";

/** 在 body 上以 Portal 渲染单张图片的灯箱，避免被虚拟列表行裁剪。 */
export function ImagePreview({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  // 打开后聚焦关闭按钮，并让 Esc 在任意位置都能关闭预览；卸载时把焦点还给触发按钮。
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      previous?.focus();
    };
  }, [onClose]);

  return createPortal(
    <div className="img-view-scrim" role="dialog" aria-modal="true" aria-label={t("timeline.imagePreview")}
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <button ref={closeRef} type="button" className="img-view-close" aria-label={t("common.close")} title={t("common.close")} onClick={onClose}>
        <Icon name="x" size={18} />
      </button>
      <img className="img-view-img" src={src} alt={alt} />
    </div>,
    document.body,
  );
}
