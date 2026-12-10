import { expect, test } from "bun:test"
import { testRender, useRenderer } from "@opentui/solid"
import { AssistantMessage } from "../src/app"
import { syntaxStyle } from "../src/theme"

const SAMPLE = "# Test Heading\n\n**Bold** and `inline`\n\n- First item\n- Second item\n\n```python\nx = 10\nprint(x)\n```\n\n```bash\necho \"Hello\"\n```"

function Harness(props: { text: string; streaming?: boolean }) {
  const style = syntaxStyle(useRenderer())
  return <AssistantMessage text={props.text} streaming={!!props.streaming} style={style} width={60} onCopy={() => {}} />
}

test("a reply renders markdown and code cards with Copy", async () => {
  const setup = await testRender(() => <Harness text={SAMPLE} />, { width: 60, height: 24 })
  await new Promise((resolve) => setTimeout(resolve, 400))
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(frame)
  expect(frame).toContain("Test Heading")
  expect(frame).not.toContain("**")
  expect(frame).toContain("Python")
  expect(frame).toContain("Bash")
  expect(frame.match(/⧉ Copy/g)?.length).toBe(2)
  expect(frame).toContain('echo "Hello"')
  setup.renderer.destroy()
})

test("an unclosed fence streams as a code card", async () => {
  const setup = await testRender(() => <Harness text={"Run this:\n\n```bash\necho hi"} streaming />, { width: 40, height: 10 })
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  expect(frame).toContain("Bash")
  expect(frame).toContain("echo hi")
  expect(frame).not.toContain("```")
  setup.renderer.destroy()
})
