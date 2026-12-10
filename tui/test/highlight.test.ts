import { expect, test } from "bun:test"
import "../src/parsers"
import { getTreeSitterClient } from "@opentui/core"

test("vendored grammars highlight", async () => {
  const client = getTreeSitterClient()
  await client.initialize()
  const failed: string[] = []
  for (const [filetype, code] of [
    ["python", "def f(x):\n    return x"], ["bash", "echo hi | grep h"], ["json", '{"a": 1}'],
    ["go", "func main() {}"], ["rust", "fn main() {}"], ["cpp", "int main() { return 0; }"],
    ["c", "int x = 1;"], ["java", "class A {}"], ["html", "<p>hi</p>"], ["css", "a { color: red; }"],
    ["yaml", "a: 1"], ["ruby", "def f; end"],
    ["powershell", '$User = Get-LocalUser -Name "alice"\n# comment'],
    ["sql", "SELECT id FROM users WHERE name = 'a';"], ["dart", "void main() { print('hi'); }"],
    ["csharp", "class A { int x = 1; }"], ["kotlin", "fun main() { val x = 1 }"], ["php", "<?php echo 1; ?>"],
    ["scala", "object A { val x = 1 }"], ["vue", "<template><div>{{ x }}</div></template>"],
    ["hcl", 'resource "a" "b" { x = 1 }'], ["haskell", "main = print 1"], ["julia", "f(x) = x + 1"],
    ["lua", "local x = 1"], ["ocaml", "let x = 1"], ["clojure", "(defn f [x] x)"], ["swift", "let x = 1"],
    ["toml", 'a = "b"'], ["nix", "{ a = 1; }"], ["diff", "--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y"],
    ["elixir", "defmodule A do end"], ["fsharp", "let x = 1"], ["r", "x <- c(1, 2)"],
    ["make", "all:\n\techo hi"], ["vim", "let g:x = 1"], ["xml", "<a b=\"1\">t</a>"], ["agda", "module A where"],
  ] as const) {
    const result: any = await client.highlightOnce(code, filetype)
    if (result.error || !(result.highlights ?? []).length) failed.push(`${filetype}: ${result.error ?? "no highlights"}`)
  }
  expect(failed).toEqual([])
}, 30_000)

test("PowerShell fences map to the PowerShell grammar", async () => {
  const { filetypeFor } = await import("../src/parsers")
  for (const name of ["powershell", "PowerShell", "ps1", "pwsh", "ps"]) expect(filetypeFor(name)).toBe("powershell")
})
