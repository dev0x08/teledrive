import { describe, expect, it, vi } from "vitest";
import { createActionConfirmation } from "../actionConfirmation";
const context={account:"a",session:"s",route:"settings",allowed:true};
describe("destructive confirmation gate",()=>{
 it("opening and cancelling never invokes a mutation",()=>{
  const gate=createActionConfirmation<typeof context & {run:()=>void}>(),run=vi.fn();
  gate.request({...context,run});expect(run).not.toHaveBeenCalled();
  gate.cancel();gate.consume(context)?.run();expect(run).not.toHaveBeenCalled();
 });
 it("only an explicit confirmation consumes the original request once",()=>{
  const gate=createActionConfirmation<typeof context & {run:()=>void}>(),run=vi.fn(),other=vi.fn();
  expect(gate.request({...context,run})).toBe(true);
  expect(gate.request({...context,run:other})).toBe(false);
  gate.consume(context)?.run();gate.consume(context)?.run();
  expect(run).toHaveBeenCalledTimes(1);expect(other).not.toHaveBeenCalled();
 });
 it.each([{account:"b"},{session:"other"},{route:"drive"},{allowed:false}])("rejects stale or unsafe context %j",change=>{
  const gate=createActionConfirmation<typeof context>();gate.request(context);
  expect(gate.consume({...context,...change})).toBeNull();expect(gate.consume(context)).toBeNull();
 });
});
