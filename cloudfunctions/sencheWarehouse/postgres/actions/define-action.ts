import type { TransactionContext } from '../database.ts';

type Transaction<Context> = <T>(run: (tx: Context) => Promise<T>) => Promise<T>;

type ActionPolicy<Actor, Input, Result, Context> = {
  tx: Transaction<Context>;
  auth: (tx: Context) => Promise<Actor>;
  perm?: (tx: Context, actor: Actor) => Promise<void>;
  schema?: { parse: (value: unknown) => Input };
  audit?: (tx: Context, actor: Actor, result: Result) => Promise<void>;
};

export function defineAction<Actor, Input, Result, Context = TransactionContext>(
  policy: ActionPolicy<Actor, Input, Result, Context>,
  handler: (tx: Context, actor: Actor, input: Input) => Promise<Result>,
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
