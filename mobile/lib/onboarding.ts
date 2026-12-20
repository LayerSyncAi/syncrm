/**
 * Whether this device has seen the welcome tour.
 *
 * Kept in the app's own documents folder rather than the Keychain, so it is
 * cleared when the app is deleted: a fresh install always shows the tour.
 * The web preview uses localStorage. Until the flag has been read the value
 * is undefined, and the splash screen stays up.
 */
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { File, Paths } from "expo-file-system";

const NAME = "welcome-tour-seen";

let seen: boolean | undefined;
let started = false;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function flagFile() {
  return new File(Paths.document, NAME);
}

function read(): boolean {
  try {
    if (Platform.OS === "web") return typeof localStorage !== "undefined" && localStorage.getItem(NAME) === "1";
    return flagFile().exists;
  } catch {
    // If storage cannot be read, skip the tour rather than block sign-in.
    return true;
  }
}

function start() {
  if (started) return;
  started = true;
  // Read after the first render so the check never delays start-up.
  setTimeout(() => {
    seen = read();
    emit();
  }, 0);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** true once the tour has been seen or skipped; undefined while loading. */
export function useWelcomeSeen(): boolean | undefined {
  start();
  return useSyncExternalStore(subscribe, () => seen, () => seen);
}

/** Remember that the tour was finished or skipped. */
export function markWelcomeSeen() {
  seen = true;
  emit();
  try {
    if (Platform.OS === "web") localStorage.setItem(NAME, "1");
    else flagFile().writeSync("1");
  } catch {
    // Not fatal: the tour may show once more on the next launch.
  }
}
