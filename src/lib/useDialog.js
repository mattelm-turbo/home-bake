import { useEffect, useRef } from "react";

// Keyboard and screen-reader behaviour for pop-ups: focus moves in, Tab stays inside, Escape closes
// the top one only, and focus goes back to where it was. Put the returned ref on the
// role="dialog" element, with tabIndex={-1}.
const stack = [];
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function useDialog(open, onClose) {
  const ref = useRef(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    if (!open) return;
    const me = {};
    const from = document.activeElement;
    stack.push(me);
    ref.current?.focus({ preventScroll: true });
    const onKey = e => {
      const el = ref.current;
      if (!el || stack[stack.length - 1] !== me) return;
      // A suburb or address list inside the pop-up closes first (it calls preventDefault).
      if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); close.current(); return; }
      if (e.key !== "Tab") return;
      const f = [...el.querySelectorAll(FOCUSABLE)];
      if (!f.length) { e.preventDefault(); return; }
      const at = document.activeElement, first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (at === first || at === el || !el.contains(at))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (at === last || !el.contains(at))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      stack.splice(stack.indexOf(me), 1);
      document.removeEventListener("keydown", onKey);
      if (from?.isConnected) from.focus?.({ preventScroll: true });
    };
  }, [open]);
  return ref;
}
