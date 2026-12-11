When getting options from a context, it's important to know the format of the options. This is dependent on the options that you defined in the command.

### Normal commands
For commands without any subcommands, each option should be mapped to a key with it's respective value.

```js
options: [{
  type: CommandOptionType.STRING,
  name: 'food',
  description: 'What food do you like?'
}, {
  type: CommandOptionType.STRING,
  name: 'drink',
  description: 'What drink do you want?'
}]

console.log(ctx.options)
/*
  {
    food: 'cheeseburger',
    drink: 'fanta'
  }
*/
```

### Nested commands
For commands with subcommands or subcommand groups, options go down the line of the subcommand it came from.

```js
options: [{
  type: CommandOptionType.SUB_COMMAND,
  name: 'order',
  description: 'Order some food.'
  options: [{
    type: CommandOptionType.STRING,
    name: 'food',
    description: 'What food do you want?'
  }, {
    type: CommandOptionType.STRING,
    name: 'drink',
    description: 'What drink do you want?'
  }]
}]

console.log(ctx.options)
/*
  {
    order: {
      food: 'cheeseburger',
      drink: 'fanta'
    }
  }
*/
```

### Nested commands with no options
If any nested command have optional options and the user provides nothing, an empty object will be in place.

```js
options: [{
  type: CommandOptionType.SUB_COMMAND,
  name: 'order',
  description: 'Order some food.'
  options: [{
    type: CommandOptionType.STRING,
    name: 'food',
    description: 'What food do you want?'
  }, {
    type: CommandOptionType.STRING,
    name: 'drink',
    description: 'What drink do you want?'
  }]
}]

console.log(ctx.options)
/*
  {
    order: {}
  }
*/
```

### Typing options in TypeScript
By default, `ctx.options` is typed as `{ [key: string]: any }` and `ctx.subcommands` as `string[]`. To have them inferred from your command's options, define the options with `defineOptions`, pass their type to `SlashCommand` and use `this['$context']` as the type of the context.

```ts
import { CommandOptionType, SlashCommand, SlashCreator, defineOptions } from 'slash-create';

const options = defineOptions([{
  type: CommandOptionType.SUB_COMMAND,
  name: 'order',
  description: 'Order some food.',
  options: [{
    type: CommandOptionType.STRING,
    name: 'food',
    description: 'What food do you want?',
    required: true
  }, {
    type: CommandOptionType.STRING,
    name: 'size',
    description: 'What size do you want?',
    choices: [{ name: 'Small', value: 'small' }, { name: 'Large', value: 'large' }]
  }]
}, {
  type: CommandOptionType.SUB_COMMAND,
  name: 'menu',
  description: 'Show the menu.'
}]);

export default class FoodCommand extends SlashCommand<any, typeof options> {
  constructor(creator: SlashCreator) {
    super(creator, { name: 'food', description: 'Food commands.', options });
  }

  async run(ctx: this['$context']) {
    ctx.subcommands; // ['order'] | ['menu']

    switch (ctx.subcommand) {
      case 'order':
        ctx.options.order.food; // string
        ctx.options.order.size; // 'small' | 'large' | undefined
        break;
      case 'menu':
        ctx.options.menu; // {}
        break;
    }
  }
}
```

- Options with `required: true` are always present, every other option can be `undefined`.
- Options with `choices` are narrowed to the values of the choices.
- User, channel, role, mentionable and attachment options are typed as `string` IDs.
- `ctx.subcommand` is the subcommands joined with a space, like `'role give'` for a subcommand in a group. Checking it narrows down `ctx.options`, which checking `ctx.subcommands[0]` can't do.
- `ctx.inSubcommand('role')` checks for a whole subcommand group (or a single subcommand) and narrows down `ctx.options` to it. `ctx.subcommand.startsWith('role')` works when running, but TypeScript can't narrow from it.
- Subcommand groups nest one level deeper: `ctx.options.group.subcommand.option`, with `ctx.subcommands` typed as `['group', 'subcommand']`.
- `this['$context']` also works in `onError`, `onBlock`, `hasPermission` and in classes that extend your command.
- Outside of the command class, or with a custom server context, use `TypedCommandContext<typeof options, MyServerContext>`.

Options that aren't defined with `defineOptions` keep the default types.
