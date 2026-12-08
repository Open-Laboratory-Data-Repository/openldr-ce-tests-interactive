// Radix uses react-remove-scroll to trap scroll inside overlays. Its optional
// scrollbar helper injects a style tag, which the page CSP correctly rejects.
// Keep scroll trapping and focus handling intact and use our external CSS for
// the body lock instead. Reference counting also covers nested overlays.
import { useLayoutEffect } from "react";
export function RemoveScrollBar() {
  useLayoutEffect(() => {
    const body = document.body,
      attr = "data-ui-scroll-lock";
    body.setAttribute(attr, String(Number(body.getAttribute(attr)) + 1));
    return () => {
      const n = Number(body.getAttribute(attr)) - 1;
      if (n > 0) body.setAttribute(attr, String(n));
      else body.removeAttribute(attr);
    };
  }, []);
  return null;
}
