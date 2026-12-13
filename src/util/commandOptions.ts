import type { ApplicationCommandOption, CommandOptionType } from '../constants';

/** @hidden */
type AnyOptions = readonly ApplicationCommandOption[];
/** @hidden */
type SubcommandType = CommandOptionType.SUB_COMMAND | CommandOptionType.SUB_COMMAND_GROUP;
/** @hidden */
type NumericType = CommandOptionType.INTEGER | CommandOptionType.NUMBER;
/** @hidden */
type Simplify<T> = { [K in keyof T]: T[K] } & {};
/** @hidden */
type NoOptions = {};

/**
 * An option that infers its name and choice values as literal types.
 * @hidden
 */
export type LiteralOption<Name extends string, Choice extends string | number, Child> = ApplicationCommandOption & {
  name: Name;
  choices?: { name: string; value: Choice }[] | [];
  options?: Child[] | [];
};

/** @hidden */
type SubcommandsOf<O extends AnyOptions> = Extract<O[number], { type: SubcommandType }>;

/** @hidden */
type ChildOptions<P> = P extends { options: infer S } ? (S extends AnyOptions ? S : []) : [];

/** @hidden */
type ChoiceValue<P, Base> = P extends { choices: readonly { value: infer V }[] }
  ? [Extract<V, Base>] extends [never]
    ? Base
    : Extract<V, Base>
  : Base;

/** @hidden */
type OptionValue<P> = P extends { type: CommandOptionType.BOOLEAN }
  ? boolean
  : P extends { type: NumericType }
    ? ChoiceValue<P, number>
    : P extends { type: CommandOptionType.STRING }
      ? ChoiceValue<P, string>
      : string;

/** @hidden */
type ArgumentOptions<P extends ApplicationCommandOption> = Simplify<
  { [O in P as O extends { required: true } ? O['name'] : never]: OptionValue<O> } & {
    [O in P as O extends { required: true } ? never : O['name']]?: OptionValue<O>;
  }
>;

/**
 * The options, subcommands and subcommand of a single way a command can be used.
 * @hidden
 */
export interface CommandUsage {
  options: { [key: string]: any };
  subcommands: string[];
  subcommand: string;
}

/** @hidden */
type SubcommandUsages<P extends ApplicationCommandOption, Names extends string> = P extends ApplicationCommandOption
  ? InferCommandUsages<ChildOptions<P>> extends infer U
    ? U extends CommandUsage
      ? {
          options: Simplify<{ [K in P['name']]: U['options'] } & { [K in Exclude<Names, P['name']>]?: never }>;
          subcommands: P extends { type: CommandOptionType.SUB_COMMAND_GROUP }
            ? [P['name'], ...U['subcommands']]
            : [P['name']];
          subcommand: P extends { type: CommandOptionType.SUB_COMMAND_GROUP }
            ? `${P['name']} ${U['subcommand']}`
            : P['name'];
        }
      : never
    : never
  : never;

/**
 * Every way a command can be used, with one member per subcommand.
 * @hidden
 */
export type InferCommandUsages<O extends AnyOptions> = string extends O[number]['name']
  ? CommandUsage
  : [SubcommandsOf<O>] extends [never]
    ? {
        options: [O[number]] extends [never] ? NoOptions : ArgumentOptions<O[number]>;
        subcommands: [];
        subcommand: '';
      }
    : SubcommandUsages<SubcommandsOf<O>, SubcommandsOf<O>['name']>;

/**
 * The shape of {@link CommandContext#options} for a set of command options.
 * Options that were not defined with {@link defineOptions} (or `as const`) result in `{ [key: string]: any }`.
 *
 * - Options marked with `required: true` are always present, any other option may be `undefined`.
 * - Options with `choices` are narrowed to the values of the choices.
 * - Subcommands (and groups) become a union with one member per subcommand, which can be narrowed by checking the key.
 * @example
 * const options = defineOptions([
 *   { type: CommandOptionType.STRING, name: 'food', description: 'What food do you like?', required: true }
 * ]);
 * type Options = InferCommandOptions<typeof options>; // { food: string }
 */
export type InferCommandOptions<O extends AnyOptions> = InferCommandUsages<O>['options'];

/**
 * The shape of {@link CommandContext#subcommands} for a set of command options.
 * Options that were not defined with {@link defineOptions} (or `as const`) result in `string[]`.
 * @example
 * // For a command with a `list` subcommand and an `item` group with `add` and `remove`:
 * type Subcommands = InferSubcommands<typeof options>; // ['list'] | ['item', 'add'] | ['item', 'remove']
 */
export type InferSubcommands<O extends AnyOptions> = InferCommandUsages<O>['subcommands'];

/**
 * Defines command options while keeping the names, types and choices as literal types,
 * allowing {@link CommandContext} to infer the options and subcommands from them.
 * This returns the same array that was passed in.
 * @param options The options to define
 * @example
 * const options = defineOptions([
 *   { type: CommandOptionType.STRING, name: 'food', description: 'What food do you like?', required: true },
 *   { type: CommandOptionType.INTEGER, name: 'amount', description: 'How many do you want?' }
 * ]);
 *
 * class OrderCommand extends SlashCommand {
 *   constructor(creator: SlashCreator) {
 *     super(creator, { name: 'order', description: 'Order some food.', options });
 *   }
 *
 *   async run(ctx: TypedCommandContext<typeof options>) {
 *     ctx.options.food; // string
 *     ctx.options.amount; // number | undefined
 *   }
 * }
 */
export function defineOptions<
  Name extends string,
  Choice extends string | number,
  // Options can only be nested three levels deep: group -> subcommand -> option
  T extends LiteralOption<Name, Choice, LiteralOption<Name, Choice, LiteralOption<Name, Choice, never>>>[] | []
>(options: T): T {
  return options;
}
