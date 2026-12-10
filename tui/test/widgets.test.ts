import { expect, test } from "bun:test"
import { renderWidgets, WIDGET_FENCE, widgetsAsText, type Widget } from "../src/widgets"
import { cleanAnnotations } from "../src/text"

// Same shape as ChatGPT's checklist/diagram widgets (synthetic content).
const CHECKLIST = `## Tonight

{@body const phases=[{time:"22:00–22:30",name:"Preflight",tasks:["Check backups","Verify sync"]},{time:"22:30–23:00",name:"Failover",tasks:["Fail over to B"]}]}
{@body const [done,setDone]=DIL.useState({})}
{@body const total=phases.reduce((s,p)=>s+p.tasks.length,0)}
<card gap={3}>
  <row align="center">
    <title size="lg">{completed} / {total} completed</title>
    <spacer/>
  </row>
  <box height={2}><box width={\`\${1}%\`} background="#16a34a"/></box>
  {#each phases as phase,i}
    <divider/>
    <caption>{phase.time}</caption>
    **{phase.name}**
    {#each phase.tasks as task,j}
      <checkbox key={\`\${i}-\${j}\`} checked={!!done[\`\${i}-\${j}\`]} onChange={v=>setDone(old=>({...old,[\`\${i}-\${j}\`]:v}))}>{task}</checkbox>
    {/each}
  {/each}
  <caption>Sync continues overnight.</caption>
</card>

## Servers

<card gap={2}>
  <caption>Before</caption>
  <box border radius="md" padding={3} align="center">
    **ServerA**
    <badge color="success">Primary</badge>
  </box>
  <box align="center"><icon name="arrow-down" color="secondary" size="lg"/></box>
  <grid columns={3} gap={2}>
    {#each ["B1","B2"] as server}
      <grid-item>
        <box border radius="md" padding={2} align="center">
          <text weight="medium" size="sm">{server}</text>
          <caption>Secondary</caption>
          {#if server==="B2"}<caption>New</caption>{/if}
        </box>
      </grid-item>
    {/each}
  </grid>
</card>

- **Note:** one way only. <Cite refs={["turn1view0","turn1view1"]}/>
`

const fences = (out: string) =>
  [...out.matchAll(new RegExp("```" + WIDGET_FENCE + "\\n(.*)\\n```", "g"))].map((match) => JSON.parse(match[1]!) as Widget[])
const textOf = (nodes: Widget[]): string =>
  nodes.map((node) => ("text" in node ? node.text : `${node.tag}${JSON.stringify(node.attrs)}(${textOf(node.children)})`)).join(" ")

test("layout widgets become drawable blocks; the prose around them stays markdown", () => {
  const out = renderWidgets(CHECKLIST)
  if (process.env.SHOW) console.log(out)
  const prose = out.replace(new RegExp("```" + WIDGET_FENCE + "\\n.*\\n```", "g"), "")
  expect(prose).toContain("## Tonight")
  expect(prose).toContain("## Servers")
  expect(prose).toMatch(/- \*\*Note:\*\* one way only\.\s*$/)
  for (const leak of ["<card", "<box", "{#each", "{/each", "{@body", "<Cite"]) expect(prose).not.toContain(leak)
  expect(fences(out)).toHaveLength(2)
})

test("loops, conditions and data are filled in; unresolvable lines are left out", () => {
  const [checklist, servers] = fences(renderWidgets(CHECKLIST)).map(textOf)
  for (const text of ["22:00–22:30", "**Preflight**", "Check backups", "Verify sync", "Fail over to B", "Sync continues overnight."]) {
    expect(checklist).toContain(text)
  }
  // "{completed} / {total} completed" needs code to compute: dropped, never shown half-filled.
  expect(checklist).not.toMatch(/completed}|\u0000| \/ completed/)
  for (const leak of ["{#each", "{@body", "useState", "{phase"]) expect(checklist).not.toContain(leak)
  expect(servers).toContain("B1")
  expect(servers).toContain("B2")
  expect(servers.match(/New/g)).toHaveLength(1) // {#if server==="B2"}
})

test("Array.from, i+1, ternaries and expression attributes resolve", () => {
  const [tree] = fences(renderWidgets(`<card>
  <row>
    {#each Array.from({length:3}) as _,i}
      <box background={i===1?"#C74444":"#43866D"}><icon name={i===1?"x":"hard-drive"}/><text>{i===2?"HS":i+1}</text></box>
    {/each}
  </row>
</card>`))
  const boxes = (tree![0] as Extract<Widget, { tag: string }>).children[0]!
  expect(textOf([boxes])).toBe('row{}(box{"background":"#43866D"}(icon{"name":"hard-drive"}() text{}(1)) box{"background":"#C74444"}(icon{"name":"x"}() text{}(2)) box{"background":"#43866D"}(icon{"name":"hard-drive"}() text{}(HS)))')
})

test("code blocks and ordinary text are left alone", () => {
  const text = "Use <box> in HTML:\n\n```html\n<card>{#each x as y}</card>\n```\n\nand {braces} stay."
  expect(renderWidgets(text)).toBe(text)
})

test("cleanAnnotations renders widgets", () => {
  expect(cleanAnnotations('Done <Cite refs={["a"]}/>.')).toBe("Done.")
})

test("AsyncImage placeholders in prose are dropped", () => {
  const input = `Configure the replicas.

<AsyncImage query="SQL Server Add Replica wizard screenshot" aspectRatio="16:9"
fit="contain"/>

I would use these settings:`
  const out = renderWidgets(input)
  expect(out).not.toMatch(/AsyncImage|aspectRatio|query=/)
  expect(out).toBe("Configure the replicas.\n\nI would use these settings:")
})

test("an AsyncImage inside inline code stays", () => {
  expect(renderWidgets("Use `<AsyncImage query=\"x\"/>` here.")).toBe("Use `<AsyncImage query=\"x\"/>` here.")
})


test("copying or searching an answer sees a widget's text, not its data", () => {
  const text = widgetsAsText(renderWidgets("Intro\n\n<card><caption>Disk Group 0</caption>**RAID 6**<svg><path d='M0'/></svg></card>\n\nEnd"))
  expect(text).toBe("Intro\n\nDisk Group 0\nRAID 6\n\nEnd")
})

test("a WritingBlock draft becomes its own block (copyable), without its tags", () => {
  const input = `You could write:

<WritingBlock id="1" variant="chat_message">Thanks for the café recommendation — see you there?

Second paragraph.</WritingBlock>

Done.`
  const out = renderWidgets(input)
  expect(out).toBe("You could write:\n\n```chatgpt-draft\nThanks for the café recommendation — see you there?\n\nSecond paragraph.\n```\n\nDone.")
  // Copying the whole answer gets the draft's text, not the block markers.
  expect(widgetsAsText(out)).toBe("You could write:\n\nThanks for the café recommendation — see you there?\n\nSecond paragraph.\n\nDone.")
})

test("a WritingBlock inside inline code stays", () => {
  expect(renderWidgets("Use `<WritingBlock>x</WritingBlock>` here.")).toBe("Use `<WritingBlock>x</WritingBlock>` here.")
})

test("a <CodeBlock> becomes a fenced code block, its body left untouched", () => {
  const input = 'Hunt 4\n\n<CodeBlock language="kusto">DeviceNetworkEvents\n| where Timestamp > ago(14d)\n| where Name in~ ("<box>", "cmd.exe")\n| order by Connections desc</CodeBlock>\n\nThis query needs baselining.'
  expect(renderWidgets(input)).toBe('Hunt 4\n\n```kusto\nDeviceNetworkEvents\n| where Timestamp > ago(14d)\n| where Name in~ ("<box>", "cmd.exe")\n| order by Connections desc\n```\n\nThis query needs baselining.')
})
