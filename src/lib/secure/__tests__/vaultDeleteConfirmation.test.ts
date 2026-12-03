import { describe, it, expect, vi } from "vitest";
import { createVaultDeleteConfirmation } from "../vaultDeleteConfirmation";
const ticket={account:"a",id:"file1",revision:2,generation:3};
const context={account:"a",revision:2,generation:3,unlocked:true,busy:false,exists:true};
describe("private vault deletion confirmation",()=>{
 it("does not delete on request or cancel",()=>{
  const gate=createVaultDeleteConfirmation(),remove=vi.fn();
  gate.request(ticket);
  expect(remove).not.toHaveBeenCalled();
  gate.cancel();
  const confirmed=gate.consume(context);if(confirmed)remove(confirmed);
  expect(remove).not.toHaveBeenCalled();
 });
 it("requires explicit consumption and rejects repeat confirmation",()=>{
  const gate=createVaultDeleteConfirmation();
  expect(gate.consume(context)).toBeNull();
  gate.request(ticket);
  expect(gate.consume(context)).toEqual(ticket);
  expect(gate.consume(context)).toBeNull();
 });
 it.each([{account:"b"},{revision:4},{generation:4},{unlocked:false},{busy:true},{exists:false}])("rejects changed or unsafe context %j",change=>{
  const gate=createVaultDeleteConfirmation();gate.request(ticket);
  expect(gate.consume({...context,...change})).toBeNull();
  expect(gate.consume(context)).toBeNull();
 });
});
