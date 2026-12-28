import { useSyncExternalStore } from "react";

/**
 * Full screen for the court phone and the court monitor. `data-fullscreen` on <html> makes room inside the app
 * (globals.css); the browser's own full screen hides its bars where it can. An iPhone
 * cannot, so there only the app's header and bottom bar make way.
 */
const ATTRIBUTE = "data-fullscreen";

function subscribe(changed: () => void): () => void {
  // Left with the back button or Esc: the app's own bars come back too.
  const left = () => {
    if (!document.fullscreenElement) document.documentElement.removeAttribute(ATTRIBUTE);
  };
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: [ATTRIBUTE] });
  document.addEventListener("fullscreenchange", left);
  return () => {
    observer.disconnect();
    document.removeEventListener("fullscreenchange", left);
  };
}

const isOn = () => document.documentElement.hasAttribute(ATTRIBUTE);

export function useFullScreen(): { active: boolean; toggle: () => void } {
  const active = useSyncExternalStore(subscribe, isOn, () => false);
  function toggle() {
    const root = document.documentElement;
    const refused = () => undefined;
    if (isOn()) {
      root.removeAttribute(ATTRIBUTE);
      if (document.fullscreenElement) void document.exitFullscreen?.().catch(refused);
      return;
    }
    root.setAttribute(ATTRIBUTE, "");
    void root.requestFullscreen?.({ navigationUI: "hide" }).catch(refused);
  }
  return { active, toggle };
}
