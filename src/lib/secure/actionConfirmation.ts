type Scope={account:string;session:string|null;route:string};
type Context={account:string|null;session:string|null;route:string;allowed:boolean};
/** Inert, single-use confirmation. Dismissals cannot run an operation. */
export function createActionConfirmation<T extends Scope>(){
 let pending:T|null=null;
 return {
  request(ticket:T){if(pending)return false;pending=ticket;return true;},
  cancel(){pending=null;},
  consume(context:Context):T|null{
   const ticket=pending;pending=null;
   if(!ticket||!context.allowed||ticket.account!==context.account||ticket.session!==context.session||ticket.route!==context.route)return null;
   return ticket;
  }
 };
}
