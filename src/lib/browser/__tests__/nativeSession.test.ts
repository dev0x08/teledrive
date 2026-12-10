import { afterEach, expect, it } from "vitest";
import { browserDraft, queueBrowserCommand, resetBrowserDraft } from "../nativeSession";

afterEach(resetBrowserDraft);

it("continues processing visibility updates when a native open fails", async () => {
  const order: string[] = [];
  let rejectOpen!: (error: Error) => void;
  const opening = queueBrowserCommand(() => new Promise<void>((_, reject) => {
    order.push("open");
    rejectOpen = reject;
  }));
  const hiding = queueBrowserCommand(async () => { order.push("hide"); });
  const closing = queueBrowserCommand(async () => { order.push("close"); });
  await Promise.resolve();
  expect(order).toEqual(["open"]);
  rejectOpen(new Error("Native browser unavailable"));
  await expect(opening).rejects.toThrow("Native browser unavailable");
  await Promise.all([hiding, closing]);
  expect(order).toEqual(["open", "hide", "close"]);
});

it("clears saved and unsaved editor state at the session boundary", () => {
  browserDraft.steps = [{ id: 0, kind: "wait", seconds: 2 }];
  browserDraft.applied = [{ kind: "wait", seconds: 2 }];
  browserDraft.nextId = 1;
  resetBrowserDraft();
  expect(browserDraft).toEqual({ steps: [], applied: [], nextId: 0 });
});
