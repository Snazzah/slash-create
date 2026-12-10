import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
chai.use(chaiAsPromised);
import 'mocha';
const expect = chai.expect;
import FakeTimers from '@sinonjs/fake-timers';

import { ChannelType, CommandOptionType, InteractionResponseType } from '../../../src/constants';
import { SlashCommand, SlashCommandOptions } from '../../../src/command';
import { SlashCreator } from '../../../src/node/creator';
import {
  CommandContext,
  InferCommandOptions,
  InferCommandSubcommands
} from '../../../src/structures/interfaces/commandContext';
import {
  creator,
  noop,
  basicInteraction,
  subCommandInteraction,
  subCommandGroupInteraction,
  optionsInteraction,
  subCommandOptionsInteraction
} from '../../__util__/constants';

describe('CommandContext', () => {
  describe('constructor', () => {
    it('auto-defers on timeout', function (done) {
      this.timeout(10000);
      this.slow(6000);
      const clock = FakeTimers.install();

      new CommandContext(
        creator,
        basicInteraction,
        async (treq) => {
          expect(treq.body).to.deep.equal({
            type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
            data: { flags: 0 }
          });
          expect(treq.status).to.equal(200);
          done();
        },
        false,
        undefined,
        undefined,
        undefined
      );

      clock.tick(3000);
      clock.uninstall();
    });

    describe('For an interaction with no options', () => {
      const ctx = new CommandContext(creator, basicInteraction, noop, false, undefined, undefined, undefined);

      it('does not have options in the context', () => expect(ctx.options).to.deep.equal({}));
      it('does not have subcommands in the context', () => expect(ctx.subcommands).to.deep.equal([]));
    });

    describe('For an interaction with options', () => {
      const ctx = new CommandContext(creator, optionsInteraction, noop, false, undefined, undefined, undefined);

      it('has options in the context', () => expect(ctx.options).to.deep.equal({ string: 'hi', int: 2, bool: true }));
      it('does not have subcommands in the context', () => expect(ctx.subcommands).to.deep.equal([]));
    });

    describe('For an interaction with a sub-command', () => {
      const ctx = new CommandContext(creator, subCommandInteraction, noop, false, undefined, undefined, undefined);

      it('has an empty options object within the sub-command', () =>
        expect(ctx.options).to.deep.equal({ 'sub-command': {} }));
      it('has a subcommand in the context', () => expect(ctx.subcommands).to.deep.equal(['sub-command']));
    });

    describe('For an interaction with a sub-command group', () => {
      const ctx = new CommandContext(creator, subCommandGroupInteraction, noop, false, undefined, undefined, undefined);

      it('has an empty options object within the sub-command group', () =>
        expect(ctx.options).to.deep.equal({ 'sub-command-group': { 'sub-command': {} } }));
      it('has subcommands in the context', () =>
        expect(ctx.subcommands).to.deep.equal(['sub-command-group', 'sub-command']));
    });

    describe('For an interaction with a sub-command with options', () => {
      const ctx = new CommandContext(
        creator,
        subCommandOptionsInteraction,
        noop,
        false,
        undefined,
        undefined,
        undefined
      );

      it('has options within the sub-command', () =>
        expect(ctx.options).to.deep.equal({ 'sub-command': { string: 'hi', int: 2, bool: true } }));
      it('has subcommands in the context', () => expect(ctx.subcommands).to.deep.equal(['sub-command']));
    });

    it('assigns properties properly', async () => {
      const ctx = new CommandContext(creator, basicInteraction, noop, false, undefined, undefined, undefined);
      await ctx.defer();

      expect(ctx.users.size).to.equal(0);
      expect(ctx.channels.size).to.equal(0);
      expect(ctx.members.size).to.equal(0);
      expect(ctx.roles.size).to.equal(0);
      expect(ctx.commandID).to.equal(basicInteraction.data.id);
      expect(ctx.commandName).to.equal(basicInteraction.data.name);
    });
  });

  describe('type inference', () => {
    type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
    function expectType<_T extends true>() {}

    it('infers CommandContext.options and CommandContext.subcommands from SlashCommandOptions', () => {
      // Unparameterized and wide SlashCommandOptions preserve defaults
      expectType<Equal<CommandContext['options'], { [key: string]: any }>>();
      expectType<Equal<CommandContext['subcommands'], string[]>>();
      expectType<Equal<InferCommandOptions<SlashCommandOptions>, { [key: string]: any }>>();
      expectType<Equal<InferCommandSubcommands<SlashCommandOptions>, string[]>>();

      // Empty or omitted options
      const noOpts = { name: 'ping', description: 'Pong' } as const satisfies SlashCommandOptions;
      const undefOpts = {
        name: 'pong',
        description: 'Ping',
        options: undefined
      } as const satisfies SlashCommandOptions;
      const emptyOpts = { name: 'empty', description: 'Empty', options: [] } as const satisfies SlashCommandOptions;
      expectType<Equal<CommandContext<unknown, typeof noOpts>['options'], Record<string, never>>>();
      expectType<Equal<CommandContext<unknown, typeof noOpts>['subcommands'], []>>();
      expectType<Equal<CommandContext<unknown, typeof undefOpts>['options'], Record<string, never>>>();
      expectType<Equal<CommandContext<unknown, typeof undefOpts>['subcommands'], []>>();
      expectType<Equal<CommandContext<unknown, typeof emptyOpts>['options'], Record<string, never>>>();
      expectType<Equal<CommandContext<unknown, typeof emptyOpts>['subcommands'], []>>();

      // Single subcommand keeps subcommand key required
      const singleSubOpts = {
        name: 'order',
        description: 'Order food',
        options: [
          {
            type: CommandOptionType.SUB_COMMAND,
            name: 'pizza',
            description: 'Order pizza',
            options: [{ type: CommandOptionType.STRING, name: 'crust', description: 'Crust', required: true }]
          }
        ]
      } as const satisfies SlashCommandOptions;
      expectType<Equal<CommandContext<unknown, typeof singleSubOpts>['options'], { pizza: { crust: string } }>>();
      expectType<Equal<CommandContext<unknown, typeof singleSubOpts>['subcommands'], ['pizza']>>();

      // All Discord value option types, required vs. optional, and literal choices
      const leafOpts = {
        name: 'leaf',
        description: 'Leaf options',
        options: [
          { type: CommandOptionType.STRING, name: 'text', description: 'Text', required: true },
          {
            type: CommandOptionType.STRING,
            name: 'tier',
            description: 'Tier',
            required: true,
            choices: [
              { name: 'Free', value: 'free' },
              { name: 'Pro', value: 'pro' }
            ]
          },
          {
            type: CommandOptionType.INTEGER,
            name: 'priority',
            description: 'Priority',
            choices: [
              { name: 'Low', value: 1 },
              { name: 'High', value: 2 }
            ]
          },
          { type: CommandOptionType.NUMBER, name: 'ratio', description: 'Ratio' },
          { type: CommandOptionType.BOOLEAN, name: 'confirm', description: 'Confirm', required: true },
          { type: CommandOptionType.USER, name: 'target', description: 'User' },
          {
            type: CommandOptionType.CHANNEL,
            name: 'chan',
            description: 'Channel',
            channel_types: [ChannelType.GUILD_TEXT],
            required: true
          },
          { type: CommandOptionType.ROLE, name: 'role', description: 'Role' },
          { type: CommandOptionType.MENTIONABLE, name: 'ping', description: 'Mention' },
          { type: CommandOptionType.ATTACHMENT, name: 'file', description: 'File', file_types: ['.png'] }
        ]
      } as const satisfies SlashCommandOptions;

      type LeafCtx = CommandContext<unknown, typeof leafOpts>;
      expectType<
        Equal<
          LeafCtx['options'],
          {
            text: string;
            tier: 'free' | 'pro';
            priority?: 1 | 2;
            ratio?: number;
            confirm: boolean;
            target?: string;
            chan: string;
            role?: string;
            ping?: string;
            file?: string;
          }
        >
      >();
      expectType<Equal<LeafCtx['subcommands'], []>>();
      expectType<Equal<CommandContext<unknown, typeof leafOpts.options>['options'], LeafCtx['options']>>();

      // Nested subcommands and subcommand groups
      const nestedOpts = {
        name: 'manage',
        description: 'Manage resources',
        options: [
          { type: CommandOptionType.SUB_COMMAND, name: 'status', description: 'Status' },
          {
            type: CommandOptionType.SUB_COMMAND_GROUP,
            name: 'users',
            description: 'User controls',
            options: [
              {
                type: CommandOptionType.SUB_COMMAND,
                name: 'ban',
                description: 'Ban user',
                options: [
                  { type: CommandOptionType.USER, name: 'user', description: 'User', required: true },
                  { type: CommandOptionType.STRING, name: 'reason', description: 'Reason' }
                ]
              },
              {
                type: CommandOptionType.SUB_COMMAND,
                name: 'unban',
                description: 'Unban user',
                options: [{ type: CommandOptionType.USER, name: 'user', description: 'User', required: true }]
              }
            ]
          }
        ]
      } as const satisfies SlashCommandOptions;

      type NestedCtx = CommandContext<unknown, typeof nestedOpts>;
      expectType<
        Equal<
          NestedCtx['options'],
          {
            status?: Record<string, never>;
            users?: {
              ban?: { user: string; reason?: string };
              unban?: { user: string };
            };
          }
        >
      >();
      expectType<Equal<NestedCtx['subcommands'], ['status'] | ['users', 'ban'] | ['users', 'unban']>>();

      // Works seamlessly with SlashCommand subclasses and SlashCreator registration
      class ManageCommand extends SlashCommand<unknown, unknown, typeof nestedOpts> {
        constructor(c: SlashCreator) {
          super(c, nestedOpts);
        }

        async run(runCtx: CommandContext<unknown, typeof nestedOpts>) {
          return runCtx.options.users?.ban?.user ?? runCtx.subcommands.join(' ');
        }

        onError(err: Error, errCtx: CommandContext<unknown, typeof nestedOpts>) {
          return `${err.message}:${errCtx.subcommands.join('.')}`;
        }
      }

      const testCreator = new SlashCreator({ applicationID: '1' });
      const registered = testCreator.registerCommand(ManageCommand);
      const genericRef: SlashCommand = registered;
      expect(genericRef.commandName).to.equal('manage');
    });
  });
});
