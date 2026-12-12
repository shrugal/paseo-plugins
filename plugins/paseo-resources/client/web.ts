import { Platform } from "react-native";

// The DOM's types aren't part of this build, which runs on iOS and Android too.
type WebWindow = {
  document?: { hasFocus(): boolean };
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
};
const web = Platform.OS === "web" ? (globalThis as WebWindow) : null;

/** Desktop and web: whether the app's window has focus. Phones: always; their app state says the rest. */
export const windowFocused = (): boolean => web?.document?.hasFocus() ?? true;

/** Calls back when the window gains or loses focus; does nothing on phones. */
export function onWindowFocus(listener: () => void): () => void {
  if (!web?.addEventListener) return () => {};
  web.addEventListener("focus", listener);
  web.addEventListener("blur", listener);
  return () => {
    web.removeEventListener?.("focus", listener);
    web.removeEventListener?.("blur", listener);
  };
}
