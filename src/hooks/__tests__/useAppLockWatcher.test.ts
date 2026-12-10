import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { state, cleanups } = vi.hoisted(() => ({
  state: { platform: "ios", privacyShield: true, enabled: false, isLocked: false },
  cleanups: [] as (() => void)[],
}));
vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect();
    if (cleanup) cleanups.push(cleanup);
  },
}));
vi.mock("@/lib/platform", () => ({ getPlatform: () => state.platform }));
vi.mock("@/stores/appLockStore", () => ({
  useAppLockStore: (select: (s: typeof state) => unknown) => select(state),
}));
import { useAppLockWatcher } from "../useAppLockWatcher";

describe("native browser focus and privacy shield", () => {
  let page: EventTarget & { hidden: boolean };
  let win: EventTarget;
  let classes: Set<string>;
  const shield = "teledrive-privacy-shield";
  beforeEach(() => {
    state.platform = "ios";
    state.privacyShield = true;
    classes = new Set();
    page = Object.assign(new EventTarget(), {
      hidden: false,
      documentElement: { classList: {
        add: (name: string) => classes.add(name),
        remove: (name: string) => classes.delete(name),
        toggle: (name: string, on: boolean) => on ? classes.add(name) : classes.delete(name),
      }},
    });
    win = new EventTarget();
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", win);
  });
  afterEach(() => {
    cleanups.splice(0).forEach(fn => fn());
    vi.unstubAllGlobals();
  });
  it("keeps the iOS shell visible when a native URL field or browser receives focus", () => {
    useAppLockWatcher();
    win.dispatchEvent(new Event("blur"));
    expect(classes.has(shield)).toBe(false);
  });
  it("shields actual background transitions and clears on foreground without window focus", () => {
    useAppLockWatcher();
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(classes.has(shield)).toBe(true);
    win.dispatchEvent(new Event("focus"));
    expect(classes.has(shield)).toBe(true);
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(classes.has(shield)).toBe(false);
  });
  it("retains desktop blur protection", () => {
    state.platform = "desktop";
    useAppLockWatcher();
    win.dispatchEvent(new Event("blur"));
    expect(classes.has(shield)).toBe(true);
    win.dispatchEvent(new Event("focus"));
    expect(classes.has(shield)).toBe(false);
  });
});
