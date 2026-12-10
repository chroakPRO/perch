# Third-party notices

The TUI theme, layout and components in `src/app.tsx` and `src/theme.ts`
(prompt, messages, dialogs, select lists, toast, logo rendering) are ported
from OpenCode (https://github.com/sst/opencode, packages/tui, commit 01367019).

```
MIT License

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## tree-sitter-powershell

`parsers/powershell/` (wasm and highlights.scm) is from the npm package
`tree-sitter-powershell@0.26.6` (https://github.com/airbus-cert/tree-sitter-powershell).

```
MIT License

Copyright (c) 2023 Airbus CERT

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Grammars in parsers/

Each grammar keeps its upstream license (MIT unless its repository says otherwise).

- Sources for agda, clojure, csharp, diff, elixir, fsharp, haskell, hcl, julia, kotlin, lua, make,
  nix, ocaml, php, r, scala, swift, toml, vim, vue and xml are listed in `parsers-config.ts`
  (ported from OpenCode). Most highlight queries come from nvim-treesitter (Apache-2.0).
  Re-fetch them with `bun scripts/fetch-parsers.ts --force`.
- `sql`: built with `tree-sitter build --wasm` from `@derekstride/tree-sitter-sql@0.3.13` (MIT).
- `dart`: `tree-sitter-dart@1.0.0` from npm (MIT).
