import { expect, test } from "bun:test"
import { extractImages } from "../src/text"
import { visibleMessages } from "../src/backend"

const exists = (path: string) => path.startsWith("/var/") || path.startsWith("/Users/me/")

test("takes a pasted Rex clipboard path out of the prompt", () => {
  const path = "/var/folders/xx/x/T/rex-clipboard-00000001.png"
  expect(extractImages(`How can I dig deeper into this ${path}`, exists))
    .toEqual({ prompt: "How can I dig deeper into this", files: [path] })
})

test("handles quoted and escaped paths and leaves the rest alone", () => {
  const result = extractImages(`'/Users/me/Shot 1.png' and /Users/me/Shot\\ 2.jpg\n  keep  indent /nope.png notes.png`, exists)
  expect(result.files).toEqual(["/Users/me/Shot 1.png", "/Users/me/Shot 2.jpg"])
  expect(result.prompt).toBe("and\n  keep  indent /nope.png notes.png")
})

test("an image alone leaves an empty prompt", () => {
  expect(extractImages("/var/a.png", exists)).toEqual({ prompt: "", files: ["/var/a.png"] })
})

test("image turns from history keep their text with an [image] marker", () => {
  const text = '{"asset_pointer": "sediment://file_1", "content_type": "image_asset_pointer"}\nWhat color?'
  expect(visibleMessages([{ role: "user", content_type: "multimodal_text", text }]))
    .toEqual([{ role: "user", text: "[image]\nWhat color?" }])
})

test("documents, data and code files are attached too", () => {
  const paths = ["/Users/me/report.pdf", "/Users/me/report-script.ps1", "/Users/me/data.xlsx", "/Users/me/notes.txt"]
  expect(extractImages(`check ${paths.join(" ")}`, exists)).toEqual({ prompt: "check", files: paths })
})

test("paths without a supported extension stay in the prompt", () => {
  expect(extractImages("look at /Users/me/hosts and /Users/me/app.exe", exists).files).toEqual([])
})
