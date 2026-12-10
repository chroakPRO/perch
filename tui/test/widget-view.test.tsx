import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { WidgetView } from "../src/widget-view"
import { renderWidgets, WIDGET_FENCE } from "../src/widgets"

// Same structure as ChatGPT's disk-layout widgets (synthetic content).
const DISKS = `<card gap={3}>
  <grid columns={2} gap={3}>
    <grid-item>
      <caption>5 × 480 GB – Model A</caption>
      <row gap={1}>
        {#each Array.from({length:5}) as _,i}
          <box flex={1} background={i===1?"#C74444":i===4?"#D49B48":"#43866D"} radius="sm" padding={1} align="center">
            <icon name={i===1?"x":"hard-drive"} color="#FFFFFF" size="lg"/>
            <text color="#FFFFFF" size="xs">{i===4?"HS":i+1}</text>
          </box>
        {/each}
      </row>
      <row justify="center"><icon name="arrow-down" color="secondary"/></row>
      <box border radius="md" padding={2} align="center">
        <caption>Disk Group 0</caption>
        **RAID 6**
        <title size="lg">1 440 GB</title>
      </box>
      <svg viewBox="0 0 320 35"><path d="M160 0 V15" stroke="currentColor"/></svg>
    </grid-item>
    <grid-item>
      <label>Disk size (TB)</label>
      <segmented-control options={[{"label":"4","value":"4"},{"label":"8","value":"8"}]} value="8"/>
      <box border><caption>Virtual Drive 1</caption>**DATA**</box>
    </grid-item>
  </grid>
</card>`

test("a disk widget draws as boxes, chips and arrows, like the web page", async () => {
  const tree = renderWidgets(DISKS).match(new RegExp("```" + WIDGET_FENCE + "\\n(.*)\\n```"))![1]!
  const setup = await testRender(() => <WidgetView tree={tree} />, { width: 80, height: 20 })
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  if (process.env.SHOW_FRAME) console.log(frame)
  for (const text of ["Model A", "✗ 2", "HS", "↓", "Disk Group 0", "RAID 6", "1 440 GB", "4 · 8", "Virtual Drive 1", "DATA", "╭", "╰"]) {
    expect(frame).toContain(text)
  }
  for (const leak of ["<", "{", "viewBox", "stroke", "**", "▮ 1"]) expect(frame).not.toContain(leak)
  // Columns side by side: both group headings share a row.
  expect(frame.split("\n").some((line) => line.includes("Model A") && line.includes("Disk size"))).toBe(true)
  setup.renderer.destroy()
})

test("a half-streamed widget draws nothing instead of failing", async () => {
  const setup = await testRender(() => <WidgetView tree={'[{"tag":"card","attrs":{},"chi'} />, { width: 40, height: 5 })
  await setup.renderOnce()
  expect(setup.captureCharFrame().trim()).toBe("")
  setup.renderer.destroy()
})
