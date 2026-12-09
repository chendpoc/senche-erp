import type { TransactionContext } from '../database.ts';

type Transaction = <T>(run: (tx: TransactionContext) => Promise<T>) => Promise<T>;

type ActionPolicy<Actor, Input, Result> = {
  tx: Transaction;
  auth: (tx: TransactionContext) => Promise<Actor>;
  perm?: (tx: TransactionContext, actor: Actor) => Promise<void>;
  schema?: { parse: (value: unknown) => Input };
  audit?: (tx: TransactionContext, actor: Actor, result: Result) => Promise<void>;
};

export function defineAction<Actor, Input, Result>(
  policy: ActionPolicy<Actor, Input, Result>,
  handler: (tx: TransactionContext, actor: Actor, input: Input) => Promise<Result>,
) {
  return (input: Input) => policy.tx(async (tx) => {
    const actor = await policy.auth(tx);
    await policy.perm?.(tx, actor);
    const parsed = policy.schema ? policy.schema.parse(input) : input;
    const result = await handler(tx, actor, parsed);
    await policy.audit?.(tx, actor, result);
    return result;
  });
}
