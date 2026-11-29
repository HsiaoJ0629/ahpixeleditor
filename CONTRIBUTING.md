# Contributing

Thanks for helping. Issues and pull requests are welcome.

## Set up and test

```sh
npm install
npm run build   # core, server, editor
npm test        # vitest, all packages
```

CI runs the same build and tests on every push and pull request; please make sure they pass.

## How the code fits together

- Nothing changes the document except `core` commands. The AI and the user use the same commands.
- One MCP tool call = one transaction = one undo step.
- The server owns the document; the editor only shows it and sends requests.
- The server never writes to stdout (it carries MCP). Log to stderr.

More in [docs/design.md](docs/design.md). Please update it when you change a design decision.

## Licence rules

The project is MIT and must stay releasable as MIT.

- This project is inspired by Aseprite, but contains none of its code. Do not paste Aseprite code,
  comments or documentation text into the repo. Learn the idea, then write it your own way.
- New dependencies and assets must be permissively licensed (MIT, ISC, BSD, Apache-2.0). No GPL or
  AGPL. Record bundled assets and adapted code in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Do not use "Aseprite" (or other trademarks) in product names, logos or preset names.

By contributing you agree that your contribution is licensed under the [MIT licence](LICENSE).
