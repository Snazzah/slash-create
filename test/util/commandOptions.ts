import { expect as chaiExpect } from 'chai';
import { SlashCommand } from '../../src/command';
import { ApplicationCommandOption, ChannelType, CommandOptionType } from '../../src/constants';
import { SlashCreator } from '../../src/node/creator';
import { CommandContext, TypedCommandContext } from '../../src/structures/interfaces/commandContext';
import { defineOptions, InferCommandOptions, InferSubcommands } from '../../src/util/commandOptions';

// The assertions on types in this file are checked with `tsc --noEmit -p test`.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
function expect<T extends true>(): T | void {}

const flat = defineOptions([
  { type: CommandOptionType.STRING, name: 'food', description: 'x', required: true },
  { type: CommandOptionType.INTEGER, name: 'amount', description: 'x', min_value: 1 },
  { type: CommandOptionType.BOOLEAN, name: 'fries', description: 'x' },
  {
    type: CommandOptionType.STRING,
    name: 'size',
    description: 'x',
    required: true,
    choices: [
      { name: 'S', value: 's' },
      { name: 'L', value: 'l' }
    ]
  },
  {
    type: CommandOptionType.NUMBER,
    name: 'tip',
    description: 'x',
    choices: [
      { name: 'a', value: 0.1 },
      { name: 'b', value: 0.2 }
    ]
  },
  { type: CommandOptionType.USER, name: 'who', description: 'x', required: true },
  { type: CommandOptionType.CHANNEL, name: 'where', description: 'x', channel_types: [ChannelType.GUILD_TEXT] },
  { type: CommandOptionType.ATTACHMENT, name: 'file', description: 'x', file_types: ['image'] },
  { type: CommandOptionType.STRING, name: 'auto', description: 'x', autocomplete: true, required: false }
]);
expect<
  Equal<
    InferCommandOptions<typeof flat>,
    {
      food: string;
      size: 's' | 'l';
      who: string;
      amount?: number;
      fries?: boolean;
      tip?: 0.1 | 0.2;
      where?: string;
      file?: string;
      auto?: string;
    }
  >
>();
expect<Equal<InferSubcommands<typeof flat>, []>>();

const nested = defineOptions([
  { type: CommandOptionType.SUB_COMMAND, name: 'list', description: 'x' },
  {
    type: CommandOptionType.SUB_COMMAND,
    name: 'order',
    description: 'x',
    options: [
      { type: CommandOptionType.STRING, name: 'food', description: 'x', required: true },
      { type: CommandOptionType.STRING, name: 'drink', description: 'x' }
    ]
  },
  {
    type: CommandOptionType.SUB_COMMAND_GROUP,
    name: 'item',
    description: 'x',
    options: [
      {
        type: CommandOptionType.SUB_COMMAND,
        name: 'add',
        description: 'x',
        options: [{ type: CommandOptionType.INTEGER, name: 'id', description: 'x', required: true }]
      },
      { type: CommandOptionType.SUB_COMMAND, name: 'clear', description: 'x' }
    ]
  }
]);
expect<Equal<InferSubcommands<typeof nested>, ['list'] | ['order'] | ['item', 'add'] | ['item', 'clear']>>();

export class Flat extends SlashCommand {
  constructor(creator: SlashCreator) {
    super(creator, { name: 'flat', description: 'd', options: flat });
  }
  async run(ctx: TypedCommandContext<typeof flat>) {
    const food: string = ctx.options.food;
    // @ts-expect-error optional
    const amount: number = ctx.options.amount;
    // @ts-expect-error unknown option
    ctx.options.nope;
    expect<Equal<typeof ctx.subcommands, []>>();
    loose(ctx);
    return [food, amount];
  }
}

export class Nested extends SlashCommand {
  constructor(creator: SlashCreator) {
    super(creator, { name: 'nested', description: 'd', options: nested });
    this.options = nested;
  }
  async run(ctx: TypedCommandContext<typeof nested, { req: 1 }>) {
    const o = ctx.options;
    if (o.order) {
      expect<Equal<typeof o.order, { food: string; drink?: string }>>();
      expect<Equal<typeof o.list, undefined>>();
    } else if (o.item) {
      if (o.item.add) expect<Equal<typeof o.item.add, { id: number }>>();
      else expect<Equal<typeof o.item.clear, {}>>();
    } else expect<Equal<typeof o.list, {}>>();
    if ('list' in o) void o.list;
    switch (ctx.subcommands[0]) {
      case 'item':
        break;
      // @ts-expect-error not a subcommand
      case 'nope':
        break;
    }
    if (ctx.subcommands[0] === 'item') expect<Equal<(typeof ctx.subcommands)[1], 'add' | 'clear'>>();
    const req: 1 = ctx.serverContext.req;
    loose(ctx);
    return req;
  }
}

// `as const` also works for the type side
const ro = [{ type: CommandOptionType.ROLE, name: 'role', description: 'x', required: true }] as const;
expect<Equal<InferCommandOptions<typeof ro>, { role: string }>>();
// non-literal options fall back to the old loose types
const wide = [{ type: CommandOptionType.ROLE, name: 'role', description: 'x', required: true }];
expect<Equal<InferCommandOptions<typeof wide>, { [key: string]: any }>>();
expect<Equal<InferSubcommands<typeof wide>, string[]>>();
expect<Equal<TypedCommandContext<typeof wide>['subcommand'], string>>();
expect<Equal<CommandContext['options'], { [key: string]: any }>>();
expect<Equal<CommandContext['subcommands'], string[]>>();
expect<Equal<TypedCommandContext<any>['options'], { [key: string]: any }>>();
expect<Equal<InferCommandOptions<[]>, {}>>();

// subcommand groups
const groups = defineOptions([
  {
    type: CommandOptionType.SUB_COMMAND_GROUP,
    name: 'role',
    description: 'x',
    options: [
      {
        type: CommandOptionType.SUB_COMMAND,
        name: 'give',
        description: 'x',
        options: [
          { type: CommandOptionType.USER, name: 'user', description: 'x', required: true },
          { type: CommandOptionType.ROLE, name: 'role', description: 'x', required: true },
          {
            type: CommandOptionType.STRING,
            name: 'duration',
            description: 'x',
            choices: [
              { name: 'Hour', value: '1h' },
              { name: 'Day', value: '1d' }
            ]
          }
        ]
      },
      { type: CommandOptionType.SUB_COMMAND, name: 'list', description: 'x' }
    ]
  },
  {
    type: CommandOptionType.SUB_COMMAND_GROUP,
    name: 'channel',
    description: 'x',
    options: [
      {
        type: CommandOptionType.SUB_COMMAND,
        name: 'lock',
        description: 'x',
        options: [{ type: CommandOptionType.BOOLEAN, name: 'silent', description: 'x' }]
      }
    ]
  },
  {
    type: CommandOptionType.SUB_COMMAND,
    name: 'info',
    description: 'x',
    options: [{ type: CommandOptionType.INTEGER, name: 'page', description: 'x', required: true }]
  }
]);
expect<Equal<InferSubcommands<typeof groups>, ['role', 'give'] | ['role', 'list'] | ['channel', 'lock'] | ['info']>>();

// switching on the subcommand narrows the options
export function switching(ctx: TypedCommandContext<typeof groups>) {
  switch (ctx.subcommand) {
    case 'role give':
      expect<Equal<typeof ctx.options.role.give, { user: string; role: string; duration?: '1h' | '1d' }>>();
      expect<Equal<typeof ctx.subcommands, ['role', 'give']>>();
      return ctx.options.role.give.user;
    case 'role list':
      return ctx.options.role.list;
    case 'channel lock':
      return ctx.options.channel.lock.silent;
    case 'info':
      return ctx.options.info.page;
    // @ts-expect-error not a subcommand
    case 'role':
      return;
    default:
      expect<Equal<typeof ctx, never>>();
  }
}

// checking a whole group narrows the options to the subcommands of that group
export function grouped(ctx: TypedCommandContext<typeof groups>, untyped: CommandContext) {
  if (ctx.inSubcommand('role')) {
    expect<Equal<typeof ctx.subcommand, 'role give' | 'role list'>>();
    expect<Equal<typeof ctx.subcommands, ['role', 'give'] | ['role', 'list']>>();
    if (ctx.subcommand === 'role give') return ctx.options.role.give.user;
    return ctx.options.role.list;
  } else if (ctx.inSubcommand('channel lock')) {
    return ctx.options.channel.lock.silent;
  } else {
    expect<Equal<typeof ctx.subcommand, 'info'>>();
    void ctx.options.info.page;
  }
  // @ts-expect-error not a subcommand or group
  ctx.inSubcommand('give');

  if (untyped.inSubcommand('anything')) return untyped.options.anything;
  return untyped.options.other;
}

export function destructured({ subcommand, options }: TypedCommandContext<typeof groups>) {
  if (subcommand === 'channel lock') return options.channel.lock.silent;
  if (subcommand === 'info') return options.info.page;
  return options.role.give?.user;
}
expect<Equal<TypedCommandContext<typeof flat>['subcommand'], ''>>();
expect<Equal<CommandContext['subcommand'], string>>();

interface Client {
  token: string;
}

// options held by the command
export class Groups extends SlashCommand<Client, typeof groups> {
  constructor(creator: SlashCreator) {
    super(creator, { name: 'groups', description: 'd', options: groups });
  }

  async run(ctx: this['$context']) {
    const o = ctx.options;
    if (o.role) {
      if (o.role.give) {
        expect<Equal<typeof o.role.give, { user: string; role: string; duration?: '1h' | '1d' }>>();
        expect<Equal<typeof o.role.list, undefined>>();
      } else expect<Equal<typeof o.role.list, {}>>();
      expect<Equal<typeof o.channel, undefined>>();
    } else if (o.channel) expect<Equal<typeof o.channel, { lock: { silent?: boolean } }>>();
    else expect<Equal<typeof o.info, { page: number }>>();

    const duration = ctx.options.role?.give?.duration;
    expect<Equal<typeof duration, '1h' | '1d' | undefined>>();

    const [group, sub] = ctx.subcommands;
    expect<Equal<typeof group, 'role' | 'channel' | 'info'>>();
    expect<Equal<typeof sub, 'give' | 'list' | 'lock' | undefined>>();
    if (ctx.subcommands[0] === 'role') expect<Equal<(typeof ctx.subcommands)[1], 'give' | 'list'>>();

    const token: string = this.client.token;
    loose(ctx);
    return token;
  }

  onError(err: Error, ctx: this['$context']) {
    return ctx.send(String(ctx.options.info?.page));
  }

  hasPermission(ctx: TypedCommandContext<typeof groups>) {
    return !!ctx.options.info;
  }
}

// base classes pass the options down to their subclasses
abstract class BaseCommand<O extends readonly ApplicationCommandOption[] = any> extends SlashCommand<Client, O> {
  abstract handle(ctx: this['$context']): Promise<string>;

  async run(ctx: this['$context']) {
    return this.handle(ctx);
  }
}

export class Inherited extends BaseCommand<typeof flat> {
  constructor(creator: SlashCreator) {
    super(creator, { name: 'inherited', description: 'd', options: flat });
  }

  async handle(ctx: this['$context']) {
    expect<Equal<typeof ctx.options.size, 's' | 'l'>>();
    return ctx.options.food;
  }
}

export class Untyped extends BaseCommand {
  constructor(creator: SlashCreator) {
    super(creator, { name: 'untyped', description: 'd', options: [{ type: 3, name: 'a', description: 'x' }] });
  }

  async handle(ctx: this['$context']) {
    expect<Equal<typeof ctx.options, { [key: string]: any }>>();
    return ctx.options.anything;
  }
}

export function wrongOptions(creator: SlashCreator) {
  class Wrong extends SlashCommand<any, typeof groups> {
    constructor() {
      // @ts-expect-error options do not match the type parameter
      super(creator, { name: 'wrong', description: 'd', options: flat });
    }
  }
  class Missing extends SlashCommand<any, typeof groups> {
    constructor() {
      // @ts-expect-error options are required when given as a type parameter
      super(creator, { name: 'missing', description: 'd' });
    }
  }
  return [Wrong, Missing];
}

// typed commands are still commands
export function register(creator: SlashCreator) {
  const commands: SlashCommand[] = [new Groups(creator), new Inherited(creator), new Flat(creator)];
  const typed: SlashCommand<Client> = new Groups(creator);
  creator.registerCommand(Groups);
  creator.registerCommands([Groups, Inherited, Untyped]);
  creator.on('commandRun', (command) => void command.options?.push(flat[0]));
  return [commands, typed];
}

function loose(ctx: CommandContext) {
  return ctx.options.anything;
}

describe('util/commandOptions', () => {
  describe('defineOptions()', () => {
    it('should return the same array', () => {
      const options = [{ type: CommandOptionType.STRING as const, name: 'food', description: 'x' }];
      chaiExpect(defineOptions(options)).to.equal(options);
    });

    it('should reject invalid options at compile time', () => {
      // @ts-expect-error missing description
      defineOptions([{ type: CommandOptionType.STRING, name: 'bad' }]);
      // @ts-expect-error bad type
      defineOptions([{ type: 99, name: 'bad', description: 'x' }]);
    });
  });

  it('should match the options converted at runtime', () => {
    const converted = CommandContext.convertOptions([
      {
        name: 'item',
        type: CommandOptionType.SUB_COMMAND_GROUP,
        options: [{ name: 'add', options: [{ name: 'id', value: 1 }] }]
      }
    ]) as InferCommandOptions<typeof nested>;
    chaiExpect(converted.item?.add?.id).to.equal(1);
    chaiExpect(converted.order).to.equal(undefined);
  });

  it('should match the subcommands of a group at runtime', () => {
    const data = [
      {
        name: 'role',
        type: CommandOptionType.SUB_COMMAND_GROUP as const,
        options: [
          {
            name: 'give',
            type: CommandOptionType.SUB_COMMAND as const,
            options: [
              { name: 'user', value: '1' },
              { name: 'role', value: '2' },
              { name: 'duration', value: '1d' }
            ]
          }
        ]
      }
    ];
    const subcommands = CommandContext.getSubcommandArray(data) as InferSubcommands<typeof groups>;
    const options = CommandContext.convertOptions(data) as InferCommandOptions<typeof groups>;
    chaiExpect(subcommands).to.deep.equal(['role', 'give']);
    chaiExpect(options.role?.give).to.deep.equal({ user: '1', role: '2', duration: '1d' });
    chaiExpect(options.channel).to.equal(undefined);
  });
});
