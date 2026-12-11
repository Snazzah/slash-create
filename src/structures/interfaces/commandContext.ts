import { RespondFunction } from '../../server';
import { BaseSlashCreator } from '../../creator';
import {
  AnyCommandOption,
  ApplicationCommandOption,
  ApplicationCommandType,
  InteractionRequestData
} from '../../constants';
import { ModalSendableContext } from './modalSendableContext';
import type { CommandUsage, InferCommandUsages } from '../../util/commandOptions';

/**
 * Context representing a command interaction.
 *
 * To infer {@link CommandContext#options} and {@link CommandContext#subcommands} from the options of a command,
 * define the options with {@link defineOptions} and use {@link TypedCommandContext}.
 */
export class CommandContext<
  ServerContext extends any = unknown,
  Options extends { [key: string]: any } = { [key: string]: any },
  Subcommands extends string[] = string[],
  Subcommand extends string = string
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
  readonly options: Options;
  /** The subcommands the member used in order. */
  readonly subcommands: Subcommands;
  /**
   * The subcommands the member used, joined with a space. This is an empty string if no subcommand was used.
   * With a {@link TypedCommandContext}, checking this narrows down {@link CommandContext#options}.
   * @example
   * switch (ctx.subcommand) {
   *   case 'role give':
   *     return ctx.options.role.give.user;
   * }
   */
  readonly subcommand: Subcommand;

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
    this.options = (data.data.options ? CommandContext.convertOptions(data.data.options) : {}) as Options;
    this.subcommands = (data.data.options ? CommandContext.getSubcommandArray(data.data.options) : []) as Subcommands;
    this.subcommand = this.subcommands.join(' ') as Subcommand;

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

  /**
   * Whether the member used a subcommand, or any subcommand inside of a subcommand group.
   * With a {@link TypedCommandContext}, this narrows down {@link CommandContext#options}
   * like checking {@link CommandContext#subcommand} would, but can cover a whole group at once.
   * @param name The name of the subcommand group or subcommand, or both joined with a space
   * @example
   * if (ctx.inSubcommand('role')) {
   *   ctx.subcommand; // 'role give' | 'role list'
   *   ctx.options.role; // { give: ... } | { list: ... }
   * }
   */
  inSubcommand<Context extends { readonly subcommand: string }, Name extends SubcommandPrefix<Context['subcommand']>>(
    this: Context,
    name: Name
  ): this is WithinSubcommand<Context, Name> {
    return this.subcommand === name || this.subcommand.startsWith(`${name} `);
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

/**
 * A {@link CommandContext} with its options and subcommands inferred from command options
 * that were defined with {@link defineOptions}.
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
export type TypedCommandContext<
  Options extends readonly ApplicationCommandOption[],
  ServerContext extends any = unknown
> = CommandUsageContext<InferCommandUsages<Options>, ServerContext>;

/** @hidden */
type CommandUsageContext<Usage, ServerContext> = Usage extends CommandUsage
  ? CommandContext<ServerContext, Usage['options'], Usage['subcommands'], Usage['subcommand']>
  : never;

/** @hidden */
type SubcommandPrefix<Subcommand extends string> =
  | Subcommand
  | (Subcommand extends `${infer Group} ${string}` ? Group : never);

/** @hidden */
type WithinSubcommand<Context extends { readonly subcommand: string }, Name extends string> = Context extends unknown
  ? string extends Context['subcommand']
    ? Context & { readonly subcommand: Name | `${Name} ${string}` }
    : Extract<Context, { readonly subcommand: Name | `${Name} ${string}` }>
  : never;
