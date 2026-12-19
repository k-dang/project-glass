# greeter

Greets people by name, on the command line and on a web page.

## Command line

```sh
pnpm greet Ada
pnpm greet Ada --lang fr
```

You recieve the greeting in English unless you pass `--lang`. Run `pnpm greet --help` for the options.

## Web page

`pnpm start` serves the page at http://localhost:4100. Type a name, pick a language, and press Greet.

## Tests

`pnpm test` runs the tests. `pnpm verify` runs the checks and the tests together.
