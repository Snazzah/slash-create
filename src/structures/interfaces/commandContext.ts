import { RespondFunction } from '../../server';
import { BaseSlashCreator } from '../../creator';
import {
  AnyCommandOption,
  ApplicationCommandOption,
  ApplicationCommandType,
  CommandOptionType,
  InteractionRequestData
} from '../../constants';
import { ModalSendableContext } from './modalSendableContext';

/** A `SlashCommandOptions` object or options tuple used to infer {@link CommandContext} types. */
export type CommandOptionsInput =
  | readonly ApplicationCommandOption[]
  | { readonly name: string }
  | { readonly options?: readonly ApplicationCommandOption[] };

type Flatten<T> = { [K in keyof T]: T[K] };
type EmptyOptions = Record<string, never>;
type DynamicOptions = { [key: string]: any };
type SubcommandType = CommandOptionType.SUB_COMMAND | CommandOptionType.SUB_COMMAND_GROUP;

/** Maps each Discord value option type to its runtime JavaScript value type. */
type OptionValueMap = {
  [CommandOptionType.STRING]: string;
  [CommandOptionType.INTEGER]: number;
  [CommandOptionType.NUMBER]: number;
  [CommandOptionType.BOOLEAN]: boolean;
  [CommandOptionType.USER]: string;
  [CommandOptionType.CHANNEL]: string;
  [CommandOptionType.ROLE]: string;
  [CommandOptionType.MENTIONABLE]: string;
  [CommandOptionType.ATTACHMENT]: string;
};

/** Narrows an option value type to its literal `choices` union when `choices` is a fixed tuple. */
type NarrowByChoices<Opt, Fallback> = Opt extends { readonly choices: infer Choices extends readonly unknown[] }
  ? number extends Choices['length']
    ? Fallback
    : Choices[number] extends { readonly value: infer V }
      ? Extract<V, Fallback> extends never
        ? Fallback
        : Extract<V, Fallback>
      : Fallback
  : Fallback;

/** Resolves the value type of any single option (nested object for subcommands, primitive/ID for leaf options). */
type ResolveOptionValue<Opt extends ApplicationCommandOption> = Opt extends { readonly type: SubcommandType }
  ? Opt extends { readonly options?: infer SubOpts }
    ? [Exclude<SubOpts, undefined>] extends [readonly ApplicationCommandOption[]]
      ? OptionsTupleToObject<Exclude<SubOpts, undefined>>
      : EmptyOptions
    : EmptyOptions
  : Opt extends { readonly type: keyof OptionValueMap }
    ? NarrowByChoices<Opt, OptionValueMap[Opt['type']]>
    : any;

/** Converts a literal tuple of `ApplicationCommandOption` definitions into a typed `ctx.options` object. */
type OptionsTupleToObject<Opts extends readonly ApplicationCommandOption[]> = [Opts] extends [readonly []]
  ? EmptyOptions
  : number extends Opts['length']
    ? DynamicOptions
    : string extends Opts[number]['name']
      ? DynamicOptions
      : Opts extends readonly [infer Only extends ApplicationCommandOption]
        ? Only extends { readonly type: SubcommandType }
          ? { [K in Only['name']]: ResolveOptionValue<Only> }
          : Only extends { readonly required: true }
            ? { [K in Only['name']]: ResolveOptionValue<Only> }
            : { [K in Only['name']]?: ResolveOptionValue<Only> }
        : Flatten<
            {
              [Opt in Extract<Opts[number], { readonly required: true }> as Opt['name']]: ResolveOptionValue<Opt>;
            } & {
              [Opt in Exclude<Opts[number], { readonly required: true }> as Opt['name']]?: ResolveOptionValue<Opt>;
            }
          >;

/** Maps a subcommand or subcommand group option to its `[subcommand]` / `[group, subcommand]` tuple path. */
type OptionSubcommandPath<Opt extends ApplicationCommandOption> = Opt extends {
  readonly type: CommandOptionType.SUB_COMMAND;
  readonly name: infer Name extends string;
}
  ? string extends Name
    ? string[]
    : [Name]
  : Opt extends {
        readonly type: CommandOptionType.SUB_COMMAND_GROUP;
        readonly name: infer Group extends string;
        readonly options?: infer Children;
      }
    ? string extends Group
      ? string[]
      : [Exclude<Children, undefined>] extends [readonly ApplicationCommandOption[]]
        ? number extends Exclude<Children, undefined>['length']
          ? [Group, ...string[]]
          : OptionSubcommandPath<Exclude<Children, undefined>[number]> extends infer Child extends [string, ...string[]]
            ? [Group, ...Child]
            : [Group]
        : [Group]
    : never;

type SubcommandsTupleToPaths<Opts extends readonly ApplicationCommandOption[]> = [Opts] extends [readonly []]
  ? []
  : number extends Opts['length']
    ? string[]
    : OptionSubcommandPath<Opts[number]> extends infer Paths extends string[]
      ? [Paths] extends [never]
        ? []
        : Paths
      : [];

/** Extracts the `options` tuple from a `SlashCommandOptions` object or raw options array. */
type ExtractOptionsTuple<T> = 0 extends 1 & T
  ? undefined
  : [T] extends [undefined] | [never]
    ? undefined
    : [T] extends [readonly ApplicationCommandOption[]]
      ? T
      : 'options' extends keyof T
        ? [Exclude<T['options'], undefined>] extends [never]
          ? readonly []
          : [Exclude<T['options'], undefined>] extends [readonly ApplicationCommandOption[]]
            ? Exclude<T['options'], undefined>
            : undefined
        : [T] extends [{ readonly name: string }]
          ? readonly []
          : undefined;

/** Infers `ctx.options` from a {@link CommandOptionsInput}. */
export type InferCommandOptions<T = undefined> = 0 extends 1 & T
  ? any
  : [ExtractOptionsTuple<T>] extends [infer Opts extends readonly ApplicationCommandOption[]]
    ? OptionsTupleToObject<Opts>
    : DynamicOptions;

/** Infers `ctx.subcommands` from a {@link CommandOptionsInput}. */
export type InferCommandSubcommands<T = undefined> = 0 extends 1 & T
  ? any
  : [ExtractOptionsTuple<T>] extends [infer Opts extends readonly ApplicationCommandOption[]]
    ? SubcommandsTupleToPaths<Opts>
    : string[];

/** Context representing a command interaction. */
export class CommandContext<
  ServerContext extends any = unknown,
  CommandOpts extends CommandOptionsInput | undefined = undefined
> extends ModalSendableContext<ServerContext> {
  /** The full interaction data. */
  readonly data: InteractionRequestData;

  /** The command's type. */
  readonly commandType: ApplicationCommandType;
  /** The command's name. */
  readonly commandName: string;
  /** The command's ID. */
  readonly commandID: string;
  /** The ID of the target user/message. */
  readonly targetID?: string;
  /**
   * The options given to the command.
   * @see https://slash-create.js.org/#/docs/main/latest/general/context-options
   */
  readonly options: InferCommandOptions<CommandOpts>;
  /** The subcommands the member used in order. */
  readonly subcommands: InferCommandSubcommands<CommandOpts>;

  /** Whether the context is from a webserver. */
  private webserverMode: boolean;

  /**
   * @param creator The instantiating creator.
   * @param data The interaction data for the context.
   * @param respond The response function for the interaction.
   * @param webserverMode Whether the interaction was from a webserver.
   * @param deferEphemeral Whether the context should auto-defer ephemeral messages.
   * @param useTimeout Whether to use the deferral timeout.
   */
  constructor(
    creator: BaseSlashCreator,
    data: InteractionRequestData,
    respond: RespondFunction,
    webserverMode: boolean,
    deferEphemeral = false,
    useTimeout = true,
    serverContext: ServerContext
  ) {
    super(creator, data, respond, serverContext);
    this.data = data;
    this.webserverMode = webserverMode;

    this.commandType = data.data.type;
    this.commandName = data.data.name;
    this.commandID = data.data.id;
    if (data.data.target_id) this.targetID = data.data.target_id;
    this.options = (
      data.data.options ? CommandContext.convertOptions(data.data.options) : {}
    ) as InferCommandOptions<CommandOpts>;
    this.subcommands = (
      data.data.options ? CommandContext.getSubcommandArray(data.data.options) : []
    ) as InferCommandSubcommands<CommandOpts>;

    // Auto-defer if no response was given in 2 seconds
    if (useTimeout) this._timeout = setTimeout(() => this.defer(deferEphemeral || false), 2000);
  }

  /**
   * The target message of the interaction.
   * Will be `null` if it's not from a message command.
   */
  get targetMessage() {
    if (this.commandType === ApplicationCommandType.MESSAGE && this.targetID) return this.messages.get(this.targetID);
    else return null;
  }

  /**
   * The target user of the interaction.
   * Will be `null` if it's not from a user command.
   */
  get targetUser() {
    if (this.commandType === ApplicationCommandType.USER && this.targetID) return this.users.get(this.targetID);
    else return null;
  }

  /**
   * The target member of the interaction.
   * Will be `null` if it's not from a user command.
   */
  get targetMember() {
    if (this.commandType === ApplicationCommandType.USER && this.targetID) return this.members.get(this.targetID);
    else return null;
  }

  /** @private */
  static convertOptions(options: AnyCommandOption[]) {
    const convertedOptions: { [key: string]: any } = {};
    for (const option of options) {
      if ('options' in option)
        convertedOptions[option.name] = option.options ? CommandContext.convertOptions(option.options) : {};
      else convertedOptions[option.name] = 'value' in option && option.value !== undefined ? option.value : {};
    }
    return convertedOptions;
  }

  /** @private */
  static getSubcommandArray(options: AnyCommandOption[]) {
    const result: string[] = [];
    for (const option of options) {
      if ('options' in option || !('value' in option))
        result.push(option.name, ...(option.options ? CommandContext.getSubcommandArray(option.options) : []));
    }
    return result;
  }
}

export const Context = CommandContext;
