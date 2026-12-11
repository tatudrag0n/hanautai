import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * GlobalTooltip
 * アプリ全体の `title` 属性を、遅延 360ms の読みやすいツールチップに置き換える。
 * - ネイティブの title は表示直前に外し、離れたら戻す（スクリーンリーダー向けの情報は保持）
 * - 画面端では自動でクランプし、上下は空きに応じて反転
 */
interface Anchor {
  left: number;
  top: number;
  bottom: number;
  width: number;
}

interface TipState {
  text: string;
  anchor: Anchor;
  placement: "top" | "bottom";
}

const SHOW_DELAY = 360;

export const GlobalTooltip: React.FC = () => {
  const [tip, setTip] = useState<TipState | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const activeRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const restoreTitle = () => {
      const el = activeRef.current;
      if (el && el.dataset.hsTip !== undefined) {
        el.setAttribute("title", el.dataset.hsTip);
        delete el.dataset.hsTip;
      }
      activeRef.current = null;
    };

    const hide = () => {
      clearTimer();
      restoreTitle();
      setTip(null);
      setPos(null);
    };

    const present = (el: HTMLElement) => {
      const text = el.getAttribute("title")?.trim();
      if (!text) return;
      el.dataset.hsTip = text;
      el.removeAttribute("title");
      activeRef.current = el;

      const r = el.getBoundingClientRect();
      setTip({
        text,
        anchor: { left: r.left, top: r.top, bottom: r.bottom, width: r.width },
        placement: r.top < 72 ? "bottom" : "top",
      });
    };

    const onPointerOver = (e: PointerEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.("[title]") as HTMLElement | null;
      if (!el || el === activeRef.current) return;
      if (el.closest("input, textarea, select, [contenteditable='true']")) return;
      clearTimer();
      timerRef.current = window.setTimeout(() => present(el), SHOW_DELAY);
    };

    const onPointerOut = (e: PointerEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.("[title]") as HTMLElement | null;
      if (!el) return;
      if (el === activeRef.current) hide();
      clearTimer();
    };

    const onFocusIn = (e: FocusEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.("[title]") as HTMLElement | null;
      if (!el) return;
      clearTimer();
      present(el);
    };

    document.addEventListener("pointerover", onPointerOver);
    document.addEventListener("pointerout", onPointerOut);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", hide, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);

    return () => {
      hide();
      document.removeEventListener("pointerover", onPointerOver);
      document.removeEventListener("pointerout", onPointerOut);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !nodeRef.current) return;
    const rect = nodeRef.current.getBoundingClientRect();
    const pad = 10;
    const half = rect.width / 2;
    const left = Math.min(
      Math.max(tip.anchor.left + tip.anchor.width / 2, pad + half),
      window.innerWidth - pad - half,
    );
    const top =
      tip.placement === "top" ? tip.anchor.top - rect.height - 10 : tip.anchor.bottom + 10;
    setPos({ left, top: Math.max(pad, top) });
  }, [tip]);

  if (!tip) return null;

  return (
    <div
      ref={nodeRef}
      className="hs-tip"
      role="tooltip"
      data-show={pos ? "1" : "0"}
      data-placement={tip.placement}
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
    >
      {tip.text}
    </div>
  );
};
