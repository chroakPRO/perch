import { render } from "@opentui/solid"
import { App } from "./app"

const args = process.argv.slice(2)
if (args.includes("-h") || args.includes("--help")) {
  console.log("usage: gpt [-r | --resume [CONVERSATION_ID]]\n\n  gpt            new chat\n  gpt -r         reopen your last chat\n  gpt -r ID      open a specific chat")
  process.exit(0)
}
const resumeIndex = args.findIndex((arg) => arg === "-r" || arg === "--resume")
const resume = resumeIndex >= 0
const conversationId = resume && args[resumeIndex + 1] && !args[resumeIndex + 1]!.startsWith("-")
  ? args[resumeIndex + 1]
  : undefined

await render(() => <App resume={resume} conversationId={conversationId} />, {
  exitOnCtrlC: false,
  targetFps: 30,
})
