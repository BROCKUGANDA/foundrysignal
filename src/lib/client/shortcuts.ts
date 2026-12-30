// Keyboard-shortcut predicates shared by the app shell and unit tests.

export interface ShortcutEventLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
}

export function isCommandPaletteShortcut(event: ShortcutEventLike): boolean {
  if (event.repeat || event.altKey || event.shiftKey) return false;
  if (!(event.metaKey || event.ctrlKey)) return false;
  return event.key.toLowerCase() === "k";
}

export function platformShortcutLabel(platform: string): "⌘K" | "Ctrl K" {
  return /Mac|iPhone|iPad|iPod/i.test(platform) ? "⌘K" : "Ctrl K";
}
