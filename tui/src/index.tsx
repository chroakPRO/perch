import { supervise } from "./restart"

const args = process.argv.slice(2)
if (args.includes("-h") || args.includes("--help")) {
  console.log("usage: gpt [-r | --resume [CONVERSATION_ID]]\n\n  gpt            new chat\n  gpt -r         reopen your last chat\n  gpt -r ID      open a specific chat\n\nF5 or /restart restarts the app in place, to load new code.")
  process.exit(0)
}
// The first process only supervises; the app itself runs in a child it can restart.
if (!process.env.CHATGPT_TUI_RESTART_FILE) await supervise(import.meta.path, args)

const resumeIndex = args.findIndex((arg) => arg === "-r" || arg === "--resume")
const resume = resumeIndex >= 0
const conversationId = resume && args[resumeIndex + 1] && !args[resumeIndex + 1]!.startsWith("-")
  ? args[resumeIndex + 1]
  : undefined

const { render } = await import("@opentui/solid")
const { App } = await import("./app")
await render(() => <App resume={resume} conversationId={conversationId} />, {
  exitOnCtrlC: false,
  targetFps: 30,
})
