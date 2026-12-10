// Serialize native visibility changes across route unmounts, remounts and security transitions.
let tail:Promise<unknown>=Promise.resolve();
export function queueBrowserCommand<T>(run:()=>Promise<T>):Promise<T>{
 const next=tail.then(run,run);
 tail=next.catch(()=>{});
 return next;
}

export type BrowserStep =
 | { kind: "wait"; seconds: number }
 | { kind: "scroll"; pixels: number }
 | { kind: "click"; selector: string };
export type BrowserDraftStep = BrowserStep & { id: number };
export const browserDraft: { steps: BrowserDraftStep[]; applied: BrowserStep[]; nextId: number } = {
 steps: [], applied: [], nextId: 0,
};

export function resetBrowserDraft() {
 browserDraft.steps = [];
 browserDraft.applied = [];
 browserDraft.nextId = 0;
}
