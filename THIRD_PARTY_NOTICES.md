# Third-party notices

## Adapted code

None. No code in this repository is copied or adapted from another project, including Aseprite
(which inspired the design; see [docs/design.md](https://github.com/HsiaoJ0629/ahpixeleditor/blob/main/docs/design.md)).

## Assets

| Asset | Source | Licence |
|-------|--------|---------|
| `docs/screenshot.png` | Made for this project (screenshot of the editor) | MIT, same as the project |
| `docs/example-ninja.png` | Left half: reference image the project author generated with Google Gemini. Right half: sprite drawn with this project from that reference | MIT, same as the project |
| Default 16-colour palette (`packages/core/src/model.ts`) | Chosen for this project | MIT, same as the project |
| Built-in keyword library (`packages/server/library/`): `chibi (turnaround)`, `humanoid (turnaround)`, `skeleton`, `goblin`, `bat`, and the 22 `(chibi girl hairstyle)` and `(chibi boy hairstyle)` links | Generated for this project with Stable Diffusion XL base 1.0 (CreativeML Open RAIL++-M) and the `pixel-art-xl` LoRA by nerijs (CreativeML Open RAIL-M), then converted to save files with this project's `import_pixel_art` and touched up (background and stray pixels removed). Neither licence claims rights in generated output | MIT, same as the project |
| Built-in keyword library: `slime` | Drawn by Claude for this project in code, converted to a save file | MIT, same as the project |
| Chibi kit: `chibi girl (base)` | The earlier chibi girl base generated with Stable Diffusion XL base 1.0 and the `pixel-art-xl` LoRA (licences as in the built-in keyword library row), made bald and given a new outline by Claude in code, moved onto the 80x120 kit canvas and remapped to the library palette (`packages/server/scripts/library-palette.json`); made mirror-symmetric in code (0.6.0) | MIT, same as the project |
| Chibi kit: `chibi boy (base)`, `chibi muscular (base)`, `chibi heavy (base)` | The head of `chibi girl (base)`; the body below the neck repainted (muscular and heavy: legs then lengthened in code so the feet stand on row 116) with Stable Diffusion XL base 1.0 and the `pixel-art-xl` LoRA (licences as in the built-in keyword library row), read back at grid 8 and remapped to the library palette; made mirror-symmetric in code (0.6.0) | MIT, same as the project |
| Chibi kit: `chibi long (hair)`, `chibi short (hair)`, `chibi ponytail (hair)`, `chibi twin tails (hair)`, `chibi braids (hair)`, `chibi bob (hair)`, `chibi bun (hair)`, `chibi side part (hair)`, `chibi afro (hair)` | Repainted onto `chibi girl (base)` with Stable Diffusion XL base 1.0 and the `pixel-art-xl` LoRA (licences as in the built-in keyword library row); the changed pixels kept as the part, remapped to the library palette | MIT, same as the project |
| Chibi kit: `chibi elf (ears)`, `chibi cat (ears)`, `chibi glasses (round)`, `chibi buzz cut (hair)`, `chibi fox (ears)`, `chibi demon (horns)`, `chibi ram (horns)`, `chibi witch hat (hat)`, `chibi cap (hat)`, `chibi earrings (earrings)`, `chibi cat (tail)`, `chibi demon (tail)`, `chibi bat (wings)`, `chibi angel (wings)`, `chibi sword (held)`, `chibi staff (held)`, `chibi shoulder bag (bag)` | Drawn by Claude for this project in code on the library palette | MIT, same as the project |
| Chibi kit text links: `chibi (kit)`, `skin (ramps)`, `hair (ramps)` | Written for this project; colours chosen for this project | MIT, same as the project |
| Normal kit: `woman (normal base)` | Generated for this project with Stable Diffusion XL base 1.0 and the `pixel-art-xl` LoRA (licences as in the built-in keyword library row), read back at grid 8, remapped to the library palette, the head made bald and the face redrawn by Claude in code, moved onto the 64x128 kit canvas; made mirror-symmetric in code (0.6.0) | MIT, same as the project |
| Normal kit: `man (normal base)`, `tall (normal base)`, `muscular (normal base)`, `heavy (normal base)` | The head of `woman (normal base)`; the body below the neck repainted with Stable Diffusion XL base 1.0 and the `pixel-art-xl` LoRA (licences as in the built-in keyword library row), read back at grid 8, floor shadow removed, legs lengthened in code so the feet stand on row 126, remapped to the library palette; made mirror-symmetric in code (0.6.0) | MIT, same as the project |
| Normal kit: `long hair (normal hair)`, `short hair (normal hair)`, `ponytail (normal hair)`, `bob (normal hair)` | Repainted onto `woman (normal base)` with Stable Diffusion XL base 1.0 and the `pixel-art-xl` LoRA (licences as in the built-in keyword library row); the changed pixels kept as the part and remapped to the library palette | MIT, same as the project |
| Normal kit: `elf (normal ears)`, `cat (normal ears)`, `demon (normal horns)`, `glasses (normal round)`, `witch hat (normal hat)`, `sword (normal held)`; text link `normal (kit)` | Drawn (and written) by Claude in code for this project, library palette | MIT, same as the project |

No third-party icons, fonts or images are bundled. The built-in library holds only the sprites listed above.

## Dependencies

Dependencies are installed from npm and are not stored in this repository. Production
dependencies are all under permissive licences (MIT, ISC, BSD-2-Clause, BSD-3-Clause,
Apache-2.0, 0BSD). The main ones:

| Package | Used by | Licence |
|---------|---------|---------|
| `@modelcontextprotocol/sdk` | server | MIT |
| `ws` | server | MIT |
| `pngjs` | server | MIT |
| `jpeg-js` (Copyright (c) 2014, Eugene Ware) | server (reads JPEG files for `import_pixel_art`) | BSD-3-Clause |
| `zod` | server | MIT |
| `@angular/*` | editor | MIT |
| `rxjs` | editor | Apache-2.0 |
| `tslib` | editor | 0BSD |
| `@modelcontextprotocol/ext-apps` | editor (bundled into the built editor, for the MCP App) | MIT per its `package.json`; its LICENSE file says new contributions are Apache-2.0 (both permissive) |

The built editor (`packages/editor/dist`) bundles Angular, rxjs, tslib and `@modelcontextprotocol/ext-apps` (with the `@modelcontextprotocol/sdk`, `zod` and `zod-to-json-schema` code it uses). `ng build` writes their
licence texts to `packages/editor/dist/3rdpartylicenses.txt` (in the npm package `ahpixeleditor`:
`editor/3rdpartylicenses.txt`); keep that file with any copy of the built editor you distribute.

Some build-only tools are under other licences (for example `lightningcss`, MPL-2.0, used while
building CSS). They are not included in the built output.
