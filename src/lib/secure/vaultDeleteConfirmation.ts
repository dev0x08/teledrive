export type VaultDeleteTicket={account:string;id:string;revision:number;generation:number};
type Context={account:string|null;revision:number|null;generation:number;unlocked:boolean;busy:boolean;exists:boolean};
/** A request is inert until consumed by the explicit confirmation handler. */
export function createVaultDeleteConfirmation(){
 let pending:VaultDeleteTicket|null=null;
 return {
  request(ticket:VaultDeleteTicket){pending=ticket;return ticket;},
  cancel(){pending=null;},
  consume(context:Context):VaultDeleteTicket|null{
   const ticket=pending;pending=null;
   if(!ticket||!context.unlocked||context.busy||!context.exists||
     ticket.account!==context.account||ticket.revision!==context.revision||
     ticket.generation!==context.generation)return null;
   return ticket;
  }
 };
}
