import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { useKeyboard, useRenderer, useSelectionHandler, useTerminalDimensions } from "@opentui/solid"
import type { KeyEvent, PasteEvent, ScrollBoxRenderable, TextareaRenderable } from "@opentui/core"
import * as api from "./backend"
import { cleanAnnotations, extractImages, IMAGE_FILE, relativeTime, tagAttachments, truncate } from "./text"
import { basename } from "node:path"
import { writeFileSync } from "node:fs"
import { RESTART_CODE } from "./restart"
import { WidgetView } from "./widget-view"
import { DRAFT_FENCE, WIDGET_FENCE, widgetsAsText } from "./widgets"
import { EMPTY_BORDER, SPLIT, color, syntaxStyle } from "./theme"
import { filetypeFor } from "./parsers"
import { splitMarkdown } from "./segments"
import { findMatches, highlightSpans, matchRanges } from "./find"
import { RGBA, TextAttributes, type BoxRenderable } from "@opentui/core"
import type { SyntaxStyle } from "@opentui/core"

const TRANSPARENT = RGBA.fromInts(0, 0, 0, 0)
const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
const COMMANDS: [string, string][] = [
  ["/new", "Start a new chat"],
  ["/chats", "Open a previous chat"],
  ["/model", "Choose model and thinking"],
  ["/rename", "Rename this chat"],
  ["/copy", "Copy the last answer"],
  ["/theme", "Switch black or transparent background"],
  ["/mode", "Answers only, for a small window"],
  ["/find", "Find in this chat (Ctrl+F)"],
  ["/reload", "Reload this chat from ChatGPT"],
  ["/restart", "Restart the app to load new code (F5)"],
  ["/help", "Keys and commands"],
  ["/exit", "Quit"],
]

type Dialog = null | "model" | "chats" | "help"

export interface AppProps {
  resume: boolean
  conversationId?: string
}

/** What the answers are signed with: a friendlier name than the product's. */
const AGENT_NAME = "Gippity"

export function App(props: AppProps) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const style = syntaxStyle(renderer)
  let scroll: ScrollBoxRenderable | undefined
  let input: TextareaRenderable | undefined

  const [chat, setChat] = createStore({
    id: null as string | null,
    title: "New chat",
    messages: [] as api.Message[],
  })
  const [model, setModel] = createSignal<api.ModelState | null>(null)
  const [modelBusy, setModelBusy] = createSignal(false)
  const [modelCursor, setModelCursor] = createSignal(0)
  const [busy, setBusy] = createSignal(false)
  const [streamingIndex, setStreamingIndex] = createSignal(-1)
  const [status, setStatus] = createSignal("")
  const [notice, setNotice] = createSignal<{ text: string; error?: boolean } | null>(null)
  const [startedAt, setStartedAt] = createSignal(0)
  const [tick, setTick] = createSignal(0)
  const [dialog, setDialog] = createSignal<Dialog>(null)
  const [draft, setDraft] = createSignal("")
  const [commandCursor, setCommandCursor] = createSignal(0)
  const [findOpen, setFindOpen] = createSignal(false)
  const [findQuery, setFindQuery] = createSignal("")
  const [findIndex, setFindIndex] = createSignal(0)
  const messageBoxes: (BoxRenderable | undefined)[] = []
  let composerBox: BoxRenderable | undefined
  // What part of a long draft is visible: first line, rows shown, total rows.
  const [inputView, setInputView] = createSignal({ top: 0, visible: 1, total: 1 })
  const [chats, setChats] = createSignal<api.ConversationSummary[]>([])
  const [chatsLoading, setChatsLoading] = createSignal(false)
  const [chatsMore, setChatsMore] = createSignal(true)
  /** Highlighted row of the start screen's recent list, by hover or ↓ from an empty input; -1 for none. */
  const [recentCursor, setRecentCursor] = createSignal(-1)
  const recentChats = () => chats().slice(0, 3)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [searchResults, setSearchResults] = createSignal<api.ConversationSummary[] | null>(null)
  const [searchCursor, setSearchCursor] = createSignal<string | null>(null)
  const [searching, setSearching] = createSignal(false)
  const [chatQuery, setChatQuery] = createSignal("")
  const [chatCursor, setChatCursor] = createSignal(0)
  const [renaming, setRenaming] = createSignal(false)
  const [helpCursor, setHelpCursor] = createSignal(0)
  // OpenCode interrupts on a second Esc, so one stray Esc never stops an answer.
  const [interruptArmed, setInterruptArmed] = createSignal(false)
  let interruptTimer: ReturnType<typeof setTimeout> | undefined
  let active: api.SendHandle | null = null
  let lastCtrlC = 0

  const width = () => dimensions().width
  const compact = () => width() < 56

  const timer = setInterval(() => {
    if (busy() || modelBusy() || chatsLoading() || searching() || loadingMore() || status() || dialog() === "chats" || findOpen()) setTick((value) => value + 1)
  }, 90)
  onCleanup(() => clearInterval(timer))

  // Showing the quick terminal (or switching back to it) lands in the input
  // box, unless a dialog, find or rename has the keyboard.
  const onTerminalFocus = () => {
    if (!dialog() && !findOpen() && !renaming()) focusInput()
  }
  renderer.on("focus", onTerminalFocus)
  onCleanup(() => renderer.off("focus", onTerminalFocus))
  const settings = api.readSettings()
  const [theme, setThemeSignal] = createSignal(settings.theme)
  const [view, setViewSignal] = createSignal(settings.view)
  const answersOnly = () => view() === "answers"
  // Answers only: the input is tucked away until the bottom strip is hovered
  // or clicked, or you type. Clicked or typed into, it stays until sent,
  // Esc, or the window loses focus; hovered, it goes when the mouse leaves.
  const [composerOpen, setComposerOpen] = createSignal(false)
  let composerPinned = false
  let composerHideTimer: ReturnType<typeof setTimeout> | undefined
  const [composerHeight, setComposerHeight] = createSignal(0)
  const [composerRows, setComposerRows] = createSignal(0)
  function openComposer(pin: boolean) {
    clearTimeout(composerHideTimer)
    if (pin) composerPinned = true
    setComposerOpen(true)
    if (pin) focusInput()
  }
  function closeComposer() {
    clearTimeout(composerHideTimer)
    composerPinned = false
    setComposerOpen(false)
  }
  function leaveComposer() {
    clearTimeout(composerHideTimer)
    composerHideTimer = setTimeout(() => {
      if (!composerPinned && !input?.plainText) setComposerOpen(false)
    }, 700)
  }
  // Slide: step the visible rows toward the target a few frames at a time.
  const composerTarget = () => (!answersOnly() || composerOpen() || findOpen() ? composerHeight() : 0)
  let slide: ReturnType<typeof setInterval> | undefined
  createEffect(() => {
    const target = composerTarget()
    clearInterval(slide)
    slide = setInterval(() => {
      const rows = composerRows()
      if (rows === target) return clearInterval(slide)
      const step = Math.max(1, Math.ceil(Math.abs(target - rows) / 3))
      setComposerRows(rows < target ? Math.min(target, rows + step) : Math.max(target, rows - step))
    }, 16)
  })
  const onTerminalBlur = () => { if (!input?.plainText) closeComposer() }
  renderer.on("blur", onTerminalBlur)
  onCleanup(() => { renderer.off("blur", onTerminalBlur); clearInterval(slide); clearTimeout(composerHideTimer) })

  function flash(text: string, error = false) {
    setNotice({ text, error })
    setTimeout(() => {
      if (notice()?.text === text) setNotice(null)
    }, error ? 6000 : 2500)
  }

  function scrollToEnd() {
    queueMicrotask(() => scroll?.scrollTo(scroll.scrollHeight))
  }

  const inputMaxRows = () => Math.max(3, Math.floor(dimensions().height * 0.4))

  function measureInput() {
    // After layout, so wrapping reflects the current width. lineInfo has one
    // entry per wrapped screen line; the textarea's own height/virtualLineCount
    // do not track its layout here.
    setTimeout(() => {
      if (!input || input.isDestroyed) return
      const total = Math.max(1, input.lineInfo?.lineStartCols?.length ?? 1)
      const visible = Math.min(inputMaxRows(), total)
      setInputView({ top: Math.min(input.scrollY, Math.max(0, total - visible)), visible, total })
    }, 0)
  }  // The status or model beside the input sets its width: re-wrap when it changes.
  createEffect(on(() => [modelName(), effortName(), busy(), status(), inputOverflow(), draftImages()], () => measureInput(), { defer: true }))


  // Pasted image paths in the draft; they are attached when it is sent.
  // Pasted files show as tags like [Image #1]; each maps back to its path.
  const [attached, setAttached] = createSignal<[string, string][]>([])
  const expandTags = (text: string) =>
    attached().reduce((out, [tag, path]) => out.split(tag).join(path.includes("'") ? `"${path}"` : `'${path}'`), text)
  const draftImages = createMemo(() => {
    const text = expandTags(draft())
    return text.includes("/") ? extractImages(text).files.length : 0
  })
  function pasteFiles(event: PasteEvent) {
    let images = attached().filter(([tag]) => tag.startsWith("[Image #")).length
    const { text, tags } = tagAttachments(new TextDecoder().decode(event.bytes), (path) =>
      IMAGE_FILE.test(path) ? `[Image #${++images}]` : `[${basename(path)}]`)
    if (!tags.length) return
    event.preventDefault()
    setAttached([...attached(), ...tags])
    input?.insertText(text)
  }
  const inputOverflow = () => {
    const view = inputView()
    if (view.total <= view.visible) return undefined
    const first = view.top + 1
    const last = Math.min(view.total, view.top + view.visible)
    const up = view.top > 0 ? "↑ " : ""
    const down = last < view.total ? " ↓" : ""
    return ` ${up}lines ${first}–${last} of ${view.total}${down} `
  }

  function focusInput() {
    queueMicrotask(() => input?.focus())
  }

  // ---------- conversations ----------

  function showConversation(conversation: api.Conversation) {
    setChat({
      id: conversation.id || null,
      title: conversation.title || "Untitled",
      messages: conversation.messages,
    })
    scrollToEnd()
  }

  async function openConversation(id: string) {
    setStatus("Opening chat")
    try {
      showConversation(await api.loadConversation(id))
    } catch (error) {
      flash(`Could not open chat: ${(error as Error).message}`, true)
    } finally {
      setStatus("")
    }
  }

  function newChat() {
    if (busy()) return flash("Wait for the answer to finish, or press Ctrl+C", true)
    setChat({ id: null, title: "New chat", messages: [] })
    setDialog(null)
    focusInput()
    void refreshChats()
  }

  const PAGE = 50

  function mergeChats(current: api.ConversationSummary[], incoming: api.ConversationSummary[]) {
    const seen = new Set(current.map((item) => item.id))
    return [...current, ...incoming.filter((item) => !seen.has(item.id))]
  }

  /** Newest page in the background: at launch and whenever the list opens. */
  async function refreshChats() {
    if (!chats().length) setChatsLoading(true)
    try {
      const first = await api.listConversations(PAGE)
      const ids = new Set(first.map((item) => item.id))
      setChats((current) => [...first, ...current.filter((item) => !ids.has(item.id))])
      if (chats().length <= PAGE) setChatsMore(first.length >= PAGE)
    } catch (error) {
      if (dialog() === "chats") flash(`Could not load chats: ${(error as Error).message}`, true)
    } finally {
      setChatsLoading(false)
    }
  }

  async function loadMoreChats() {
    if (loadingMore()) return
    if (searchResults()) {
      const cursor = searchCursor()
      if (!cursor) return
      setLoadingMore(true)
      try {
        const page = await api.searchConversations(chatQuery().trim(), cursor)
        setSearchResults((current) => mergeChats(current ?? [], page.items))
        setSearchCursor(page.cursor)
      } catch (error) {
        flash((error as Error).message, true)
      } finally {
        setLoadingMore(false)
      }
      return
    }
    if (!chatsMore()) return
    setLoadingMore(true)
    try {
      const page = await api.listConversations(PAGE, chats().length)
      setChats((current) => mergeChats(current, page))
      setChatsMore(page.length >= PAGE)
    } catch (error) {
      flash(`Could not load more chats: ${(error as Error).message}`, true)
    } finally {
      setLoadingMore(false)
    }
  }

  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let searchVersion = 0
  function updateSearch(query: string) {
    setChatQuery(query)
    setChatCursor(0)
    clearTimeout(searchTimer)
    const trimmed = query.trim()
    if (!trimmed) {
      setSearchResults(null)
      setSearching(false)
      return
    }
    setSearching(true)
    const version = ++searchVersion
    searchTimer = setTimeout(async () => {
      try {
        const page = await api.searchConversations(trimmed)
        if (version !== searchVersion) return
        setSearchResults(page.items)
        setSearchCursor(page.cursor)
      } catch (error) {
        if (version === searchVersion) flash(`Search failed: ${(error as Error).message}`, true)
      } finally {
        if (version === searchVersion) setSearching(false)
      }
    }, 300)
  }

  function openChats() {
    setDialog("chats")
    setChatQuery("")
    setSearchResults(null)
    setSearching(false)
    setChatCursor(0)
    void refreshChats()
  }

  const filteredChats = createMemo(() => {
    const query = chatQuery().trim().toLowerCase()
    if (!query) return chats()
    // Server results across every chat; until they arrive, filter what is loaded.
    return searchResults() ?? chats().filter((item) => (item.title || "").toLowerCase().includes(query))
  })

  createEffect(() => {
    // Load the next page as the highlight nears the end of the list.
    if (dialog() === "chats" && filteredChats().length && chatCursor() >= filteredChats().length - 5) {
      void loadMoreChats()
    }
  })

  // ---------- model ----------

  async function refreshModel(select = "", effort = "") {
    if (modelBusy()) return
    setModelBusy(true)
    try {
      const state = await api.model(chat.id, select, effort)
      setModel(state)
      const index = state.options.indexOf(state.selected ?? "")
      if (index >= 0 && !select) setModelCursor(index)
      if (select || effort) flash(`${state.selected} · ${state.effort}`)
    } catch (error) {
      // Answers only: a background check failing is not worth covering an answer.
      if (select || effort || !answersOnly()) flash((error as Error).message, true)
    } finally {
      setModelBusy(false)
    }
  }

  type PickerRow = { kind: "model" | "level"; name: string; level?: number }

  const pickerRows = createMemo<PickerRow[]>(() => {
    const state = model()
    if (!state) return []
    const rows: PickerRow[] = state.options.map((name) => ({ kind: "model", name }))
    const power = state.power
    if (power) {
      for (let level = power.min; level <= power.max; level++) {
        const name = state.levels?.[level - power.min] ?? (level === power.value ? state.effort : `Level ${level - power.min + 1}`)
        rows.push({ kind: "level", level, name })
      }
    }
    return rows
  })

  function pickRow(row: PickerRow) {
    if (row.kind === "model") chooseModel(row.name)
    else if (row.level != null) setEffort(row.level)
  }

  function openHelp() {
    setHelpCursor(0)
    setDialog("help")
  }

  function openModel() {
    setDialog("model")
    const current = model()
    if (current) setModelCursor(Math.max(0, current.options.indexOf(current.selected ?? "")))
    void refreshModel()
  }

  function chooseModel(name: string) {
    if (name === model()?.selected) return setDialog(null)
    void refreshModel(name).then(() => setDialog(null))
  }

  function setEffort(level: number) {
    const power = model()?.power
    if (!power || level === power.value || level < power.min || level > power.max) return
    void refreshModel("", String(level))
  }

  // ---------- sending ----------

  function submit() {
    const text = expandTags(input?.plainText ?? "").trim()
    if (!text) return
    if (text.startsWith("/")) {
      const matches = commandMatches()
      const exact = COMMANDS.find(([name]) => text.split(/\s/)[0] === name)
      const command = exact ? text : matches.length ? matches[Math.min(commandCursor(), matches.length - 1)]![0] : text
      input?.clear()
      setDraft("")
      return runCommand(command)
    }
    if (renaming()) {
      input?.clear()
      setDraft("")
      setRenaming(false)
      return void renameChat(text)
    }
    if (busy()) return flash("Still answering. Press Ctrl+C to stop it.", true)
    input?.clear()
    setDraft("")
    const { prompt, files } = extractImages(text)
    const images = files.every((file) => IMAGE_FILE.test(file))
    send(prompt || (images ? "Describe the attached image." : "Take a look at the attached file."), files)
  }

  function send(prompt: string, files: string[] = []) {
    const shown = files.length ? `${files.map((file) => `[${IMAGE_FILE.test(file) ? "image" : "file"}: ${basename(file)}]`).join(" ")}\n\n${prompt}` : prompt
    setChat("messages", (messages) => [...messages, { role: "user", text: shown }, { role: "assistant", text: "" }])
    const index = chat.messages.length - 1
    setStreamingIndex(index)
    setBusy(true)
    setStartedAt(Date.now())
    setStatus("Sending")
    scrollToEnd()
    const sentWith = model()?.selected || undefined
    const began = Date.now()
    let text = ""
    active = api.send(chat.id, prompt, (event) => {
      if (event.type === "status") {
        const label = api.STATUS_LABELS[String(event.stage)]
        if (label) setStatus(label)
        return
      }
      if (event.type === "delta" && typeof event.text === "string") text += event.text
      else if (event.type === "replace" && typeof event.text === "string") text = event.text
      else return
      setStatus("Writing")
      setChat("messages", index, "text", text)
    }, files)
    active.done
      .then((result) => {
        setChat(produce((state) => {
          state.id = result.conversationId || state.id
          if (result.title) state.title = result.title
          if (result.finalText && result.finalText !== text) state.messages[index]!.text = result.finalText
          state.messages[index]!.meta = { model: sentWith, ms: Date.now() - began }
        }))
      })
      .catch((error: Error) => {
        if (!text) setChat("messages", index, "text", "")
        flash(error.message === "Stopped" ? "Stopped" : error.message, error.message !== "Stopped")
        if (chat.messages[index]) setChat("messages", index, "meta", { model: sentWith, ms: Date.now() - began, interrupted: error.message === "Stopped" })
        if (!chat.messages[index]?.text) {
          setChat("messages", (messages) => messages.filter((_, i) => i !== index))
        }
      })
      .finally(() => {
        active = null
        setInterruptArmed(false)
        setBusy(false)
        setStreamingIndex(-1)
        setStatus("")
        scrollToEnd()
      })
  }

  async function renameChat(title: string) {
    if (!chat.id) return flash("Send a message first", true)
    try {
      await api.rename(chat.id, title)
      setChat("title", title)
      flash("Renamed")
    } catch (error) {
      flash((error as Error).message, true)
    }
  }

  async function copyText(text: string, label = "Copied") {
    const value = widgetsAsText(cleanAnnotations(text))
    const file = process.env.GPT_TUI_CLIPBOARD_FILE // tests only
    if (file) {
      await Bun.write(file, value)
    } else {
      const child = Bun.spawn(["pbcopy"], { stdin: "pipe" })
      child.stdin.write(value)
      child.stdin.end()
      await child.exited
    }
    flash(label)
  }

  // Copy on select: the terminal's own copy would take the raw screen rows,
  // interface included, so copy the app's selection (messages only) on release.
  function selectedText(): string {
    return renderer.getSelection()?.getSelectedText()?.trim() ?? ""
  }
  useSelectionHandler((selection) => {
    if (selection.isDragging) return
    const text = selection.getSelectedText()?.trim()
    if (text) void copyText(text, "Copied selection")
  })

  async function copyLast() {
    const last = [...chat.messages].reverse().find((message) => message.role === "assistant" && message.text)
    if (!last) return flash("Nothing to copy yet", true)
    await copyText(last.text, "Copied the last answer")
  }

  function setTheme(argument: string) {
    const next = argument === "black" || argument === "transparent" ? argument
      : argument ? null : theme() === "black" ? "transparent" : "black"
    if (!next) return flash("Use /theme black or /theme transparent", true)
    setThemeSignal(next)
    api.saveSettings({ theme: next })
    flash(next === "black" ? "Black background" : "Transparent background")
  }

  /** Quit with RESTART_CODE; index.tsx starts a fresh copy that reopens this chat. */
  function restart() {
    const file = process.env.CHATGPT_TUI_RESTART_FILE
    if (!file) return flash("Restart works when the app is started with bun src/index.tsx", true)
    if (busy()) return flash("Wait for the answer to finish, or press Ctrl+C", true)
    writeFileSync(file, chat.id ?? "")
    process.exitCode = RESTART_CODE
    renderer.destroy()
    setTimeout(() => process.exit(RESTART_CODE), 500).unref()
  }

  function setView(argument: string) {
    const next = argument === "full" || argument === "answers" ? argument
      : argument ? null : answersOnly() ? "full" : "answers"
    if (!next) return flash("Use /mode answers or /mode full", true)
    closeComposer()
    setViewSignal(next)
    api.saveSettings({ view: next })
    flash(next === "answers" ? "Answers only: hover the bottom line to ask" : "Full view")
  }

  function runCommand(command: string) {
    const [name, ...rest] = command.split(/\s+/)
    const argument = rest.join(" ").trim()
    switch (name) {
      case "/new": return newChat()
      case "/chats": case "/resume": return openChats()
      case "/model": return argument ? void refreshModel(argument) : openModel()
      case "/rename":
        if (argument) return void renameChat(argument)
        setRenaming(true)
        return flash("Type the new title and press Enter")
      case "/copy": return void copyLast()
      case "/find": if (argument) setFindQuery(argument); return openFind()
      case "/reload": return chat.id ? void openConversation(chat.id) : flash("Nothing to reload", true)
      case "/theme": return setTheme(argument)
      case "/mode": return setView(argument)
      case "/help": return openHelp()
      case "/restart": return restart()
      case "/exit": case "/quit": return renderer.destroy()
      default: return flash(`Unknown command ${name}`, true)
    }
  }

  const commandMatches = createMemo(() => {
    const text = draft()
    if (!text.startsWith("/") || /\s/.test(text)) return []
    return COMMANDS.filter(([name]) => name.startsWith(text.toLowerCase()))
  })

  // ---------- find ----------

  const displayTexts = createMemo(() =>
    chat.messages.map((message) => message.role === "assistant" ? widgetsAsText(cleanAnnotations(message.text))
      : answersOnly() ? "" : message.text))
  const matches = createMemo(() => (findOpen() ? findMatches(displayTexts(), findQuery()) : []))
  const activeFind = () => (findOpen() ? findQuery() : "")

  function jumpToMatch(index: number) {
    const all = matches()
    if (!all.length) return
    const wrapped = ((index % all.length) + all.length) % all.length
    setFindIndex(wrapped)
    const match = all[wrapped]!
    // After the highlight re-render, scroll the match about a third down.
    setTimeout(() => {
      const box = messageBoxes[match.message]
      if (!box || !scroll) return
      const target = box.y + match.line - scroll.y
      scroll.scrollBy(target - Math.floor((scroll.height || 10) / 3))
    }, 0)
  }

  function openFind() {
    setDialog(null)
    setFindOpen(true)
    if (findQuery()) jumpToMatch(findIndex())
  }

  function closeFind() {
    setFindOpen(false)
    focusInput()
  }

  function setFind(query: string) {
    setFindQuery(query)
    setFindIndex(0)
    jumpToMatch(0)
  }

  // ---------- keyboard ----------

  useKeyboard((key: KeyEvent) => {
    const open = dialog()
    if (key.ctrl && key.name === "c") {
      key.preventDefault()
      if (open) return setDialog(null)
      if (active) return active.cancel()
      if (input?.plainText) { input.clear(); setDraft(""); return }
      if (Date.now() - lastCtrlC < 1500) return renderer.destroy()
      lastCtrlC = Date.now()
      return flash("Press Ctrl+C again to quit")
    }
    if (key.super && key.name === "c" && selectedText()) {
      key.preventDefault()
      return void copyText(selectedText(), "Copied selection")
    }
    if (key.ctrl && key.name === "d" && !input?.plainText) return renderer.destroy()
    if (key.ctrl && key.name === "n") { key.preventDefault(); return newChat() }
    if (key.name === "f5") { key.preventDefault(); return restart() }
    if (key.ctrl && key.name === "r") { key.preventDefault(); return openChats() }
    if ((key.ctrl || key.super) && key.name === "f") { key.preventDefault(); return openFind() }
    if (findOpen()) {
      key.preventDefault()
      if (key.name === "escape") return closeFind()
      if (key.name === "return" || key.name === "kpenter") return jumpToMatch(findIndex() + (key.shift ? -1 : 1))
      if (key.name === "down") return jumpToMatch(findIndex() + 1)
      if (key.name === "up") return jumpToMatch(findIndex() - 1)
      if (key.name === "backspace") return setFind(findQuery().slice(0, -1))
      if (key.sequence && key.sequence.length === 1 && key.sequence >= " " && !key.ctrl && !key.meta && !key.super) {
        return setFind(findQuery() + key.sequence)
      }
      return
    }
    if (key.ctrl && key.name === "p") { key.preventDefault(); return open === "help" ? setDialog(null) : openHelp() }
    if (key.ctrl && key.name === "o") { key.preventDefault(); return open === "model" ? setDialog(null) : openModel() }

    if (open === "model") {
      // Only arrows, Enter and Esc drive the picker. Anything else closes it
      // and goes to the composer, so typing can never change a setting.
      const rows = pickerRows()
      if (key.name === "escape") { key.preventDefault(); return setDialog(null) }
      if (key.name === "up") { key.preventDefault(); return setModelCursor((value) => (value - 1 + rows.length) % Math.max(1, rows.length)) }
      if (key.name === "down") { key.preventDefault(); return setModelCursor((value) => (value + 1) % Math.max(1, rows.length)) }
      if (key.name === "return") {
        key.preventDefault()
        const row = rows[modelCursor()]
        if (row) pickRow(row)
        return
      }
      setDialog(null)
    }
    if (open === "chats") {
      key.preventDefault()
      const items = filteredChats()
      if (key.name === "escape") return setDialog(null)
      if (key.name === "up") return setChatCursor((value) => Math.max(0, value - 1))
      if (key.name === "down") return setChatCursor((value) => Math.min(items.length - 1, value + 1))
      if (key.name === "return") {
        const item = items[chatCursor()]
        if (item) { setDialog(null); void openConversation(item.id) }
        return
      }
      if (key.name === "pagedown") return setChatCursor((value) => Math.min(items.length - 1, value + 10))
      if (key.name === "pageup") return setChatCursor((value) => Math.max(0, value - 10))
      if (key.name === "backspace") return updateSearch(chatQuery().slice(0, -1))
      if (key.sequence && key.sequence.length === 1 && key.sequence >= " " && !key.ctrl && !key.meta) {
        updateSearch(chatQuery() + key.sequence)
      }
      return
    }
    if (open === "help") {
      key.preventDefault()
      if (key.name === "escape") return setDialog(null)
      if (key.name === "up") return setHelpCursor((value) => (value - 1 + COMMANDS.length) % COMMANDS.length)
      if (key.name === "down") return setHelpCursor((value) => (value + 1) % COMMANDS.length)
      if (key.name === "return") { setDialog(null); return runCommand(COMMANDS[helpCursor()]![0]) }
      return
    }

    // Start screen: ↓ from an empty input walks into the recent chats, ↑ back out.
    const recent = recentChats()
    if (!hasMessages() && recent.length && !input?.plainText) {
      const at = recentCursor()
      if (key.name === "down") { key.preventDefault(); return setRecentCursor(Math.min(recent.length - 1, at + 1)) }
      if (key.name === "up" && at >= 0) { key.preventDefault(); return setRecentCursor(at - 1) }
      if (at >= 0 && (key.name === "return" || key.name === "kpenter")) {
        key.preventDefault()
        setRecentCursor(-1)
        return void openConversation(recent[at]!.id)
      }
      if (at >= 0 && key.name === "escape") { key.preventDefault(); return setRecentCursor(-1) }
    }
    if (recentCursor() >= 0) setRecentCursor(-1)

    const matches = commandMatches()
    if (matches.length) {
      if (key.name === "up") { key.preventDefault(); return setCommandCursor((value) => Math.max(0, value - 1)) }
      if (key.name === "down") { key.preventDefault(); return setCommandCursor((value) => Math.min(matches.length - 1, value + 1)) }
      if (key.name === "tab") {
        key.preventDefault()
        const pick = matches[Math.min(commandCursor(), matches.length - 1)]![0]
        input?.setText(pick + " ")
        input && (input.cursorOffset = pick.length + 1)
        return
      }
    }
    if (key.name === "escape" && active) {
      key.preventDefault()
      if (interruptArmed()) return active.cancel()
      setInterruptArmed(true)
      clearTimeout(interruptTimer)
      interruptTimer = setTimeout(() => setInterruptArmed(false), 3000)
      return
    }
    if (key.name === "escape" && renaming()) { setRenaming(false); input?.clear(); setDraft("") }
    else if (key.name === "escape" && answersOnly() && composerOpen() && !input?.plainText) closeComposer()
    if (key.name === "pageup") { key.preventDefault(); scroll?.scrollBy(-Math.max(1, (scroll.height ?? 10) - 2)) }
    if (key.name === "pagedown") { key.preventDefault(); scroll?.scrollBy(Math.max(1, (scroll.height ?? 10) - 2)) }
  })

  // ---------- startup ----------

  onMount(async () => {
    focusInput()
    const cached = props.resume ? api.cachedConversation(props.conversationId) : null
    if (cached) showConversation(cached)
    setStatus("Starting")
    const browser = api.ensureBrowser().catch((error: Error) => flash(`Chrome: ${error.message}`, true))
    try {
      await api.ensureService()
    } catch (error) {
      flash(`Service: ${(error as Error).message}`, true)
    }
    setStatus("")
    const resumeId = props.conversationId ?? cached?.id
    if (props.resume && resumeId) await openConversation(resumeId)
    void refreshChats()
    await browser
    void refreshModel()
  })

  // ---------- view ----------

  const spinner = () => SPINNER[tick() % SPINNER.length]
  const elapsed = () => {
    tick()
    const seconds = Math.max(0, Math.floor((Date.now() - startedAt()) / 1000))
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
  }
  const chatGroups = createMemo(() => groupChats(filteredChats()))
  let chatList: ScrollBoxRenderable | undefined
  createEffect(() => {
    // Keep the highlighted chat in view: one row per chat plus group headers.
    const cursor = chatCursor()
    let row = 0
    for (const group of chatGroups()) {
      row += group.items.length && row ? 2 : 1
      const index = group.items.findIndex((entry) => entry.index === cursor)
      if (index >= 0) { row += index; break }
      row += group.items.length
    }
    const list = chatList
    if (!list) return
    const height = list.height || 10
    if (row < list.scrollTop + 1) list.scrollTo(Math.max(0, row - 1))
    else if (row >= list.scrollTop + height - 1) list.scrollTo(row - height + 2)
  })

  const hasMessages = () => chat.messages.length > 0
  const narrow = () => width() < 44
  const gutter = () => (narrow() || answersOnly() ? 1 : 2)
  const modelName = () => model()?.selected || (modelBusy() ? "…" : "")
  const effortName = () => model()?.effort || ""
  const [copiedAnswer, setCopiedAnswer] = createSignal(-1)
  // Copy shows on the latest answer and on the one under the mouse, as on the web.
  const [hoveredAnswer, setHoveredAnswer] = createSignal(-1)
  const lastAnswer = createMemo(() => chat.messages.map((m) => m.role).lastIndexOf("assistant"))
  // An answer that is only a draft already has the draft's Copy button.
  const draftOnly = (text: string) => new RegExp("^```" + DRAFT_FENCE + "\\n[^]*\\n```$").test(cleanAnnotations(text).trim())

  const findBar = (
    <box width="100%">
      <box width="100%" border={["left"]} borderColor={color.border} customBorderChars={{ ...SPLIT, bottomLeft: "╹" }}>
        <box paddingLeft={gutter()} paddingRight={gutter()} paddingTop={1} flexGrow={1} width="100%">
          <box flexDirection="row" height={1}>
            <text selectable={false} fg={color.text}>{findQuery()}</text>
            <text selectable={false} bg={tick() % 12 < 7 ? color.text : undefined}> </text>
            <Show when={!findQuery()}><text selectable={false} fg={color.muted}>Find in chat...</text></Show>
          </box>
          <box flexDirection="row" flexShrink={0} paddingTop={1} gap={1}>
            <text selectable={false} fg={color.text} wrapMode="none">
              Find
              <Show when={findQuery()}>
                <span style={{ fg: findQuery() && !matches().length ? color.danger : color.muted }}>
                  {" · "}{matches().length ? `${findIndex() + 1}/${matches().length}` : "no matches"}
                </span>
              </Show>
            </text>
            <box flexGrow={1} />
            <box onMouseUp={() => jumpToMatch(findIndex() - 1)}><text selectable={false} fg={color.text}>↑</text></box>
            <box onMouseUp={() => jumpToMatch(findIndex() + 1)}><text selectable={false} fg={color.text}>↓</text></box>
            <box onMouseUp={closeFind}><text selectable={false} fg={color.text}>esc <span style={{ fg: color.muted }}>close</span></text></box>
          </box>
        </box>
      </box>
      <box height={1} border={["left"]} borderColor={color.border} customBorderChars={{ ...EMPTY_BORDER, vertical: "╹" }} />
      <box height={1} />
    </box>
  )

  const prompt = (
    <box width="100%" visible={!findOpen()}>
      {/* the chat's name, centered in the empty field; typing hides it (click opens chats) */}
      <Show when={hasMessages() && !draft() && !busy() && !status() && !renaming()}>
        <box position="absolute" top={theme() === "black" ? 1 : 0} left={0} width="100%" height={1} zIndex={1} flexDirection="row" justifyContent="center">
          <box maxWidth={Math.max(0, width() - 50)} onMouseUp={() => openChats()}>
            <text selectable={false} fg={color.muted} wrapMode="none" truncate>{chat.title}</text>
          </box>
        </box>
      </Show>
      {/* half-row bands of the field color above and below: breathing room around the text */}
      <Show when={theme() === "black"}>
        <text selectable={false} width="100%" wrapMode="none" fg={color.promptBg}>{"▄".repeat(Math.max(0, width()))}</text>
      </Show>
      {/* a filled field led by a › chevron: text, so it is always as tall as the row
          (Rex draws a ┃ bar shorter than the row, which looked broken on one row) */}
      <box
        width="100%"
        flexDirection="row"
        paddingLeft={1}
        paddingRight={gutter()}
        backgroundColor={theme() === "black" ? color.promptBg : undefined}
      >
        <box width={gutter()} flexShrink={0}>
          <text selectable={false} fg={renaming() ? color.warning : color.agent}>›</text>
        </box>
        <box
          flexShrink={1}
          flexGrow={1}
          minWidth={8}
          onMouseDown={() => input?.focus()}
        >
          <textarea
            ref={(element: TextareaRenderable) => (input = element)}
            width="100%"
            minWidth={1}
            height={inputView().visible}
            placeholder={renaming() ? "New title" : hasMessages() ? "Ask a follow-up" : 'Ask anything... "/" for commands'}
            placeholderColor={color.muted}
            textColor={color.text}
            focusedTextColor={color.text}
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            cursorColor={color.text}
            wrapMode="word"
            selectable={!!draft()}
            keyBindings={[
              { name: "a", super: true, action: "select-all" },
              { name: "return", action: "submit" },
              { name: "kpenter", action: "submit" },
              { name: "return", shift: true, action: "newline" },
              { name: "return", meta: true, action: "newline" },
              { name: "j", ctrl: true, action: "newline" },
            ]}
            onSubmit={() => { submit(); if (!input?.plainText) closeComposer() }}
            onCursorChange={measureInput}
            onMouseScroll={measureInput}
            onSizeChange={measureInput}
            onPaste={pasteFiles}
            onContentChange={() => {
              measureInput()
              setDraft(input?.plainText ?? "")
              if (!input?.plainText) setAttached([])
              else if (answersOnly()) openComposer(true)
              setCommandCursor(0)
            }}
          />
        </box>
        {/* right of the input: status while answering, otherwise model effort (click to change) */}
        <box flexDirection="row" flexShrink={0} gap={1} marginLeft={2} visible={!answersOnly() || busy() || !!status()}>
          <Show when={busy() || status()} fallback={<>
            <Show when={renaming()}>
              <text selectable={false} flexShrink={0} fg={color.warning}>Rename</text>
            </Show>
            {/* a draft taller than the box: its line counter takes the model's place */}
            <box flexDirection="row" gap={1} flexShrink={1} minWidth={0} visible={!inputOverflow()} onMouseUp={() => (dialog() === "model" ? setDialog(null) : openModel())}>
              <text selectable={false} flexShrink={1} minWidth={0} wrapMode="none" truncate fg={modelName() ? color.text : color.muted}>
                {modelName() || "choose model"}
              </text>
              <Show when={effortName() && !narrow()}>
                <text selectable={false} flexShrink={0} fg={color.muted}>{effortName()}</text>
              </Show>
            </box>
            <Show when={draftImages()}>
              <text selectable={false} flexShrink={0} fg={color.muted}>{`+${draftImages()} ${draftImages() === 1 ? "file" : "files"}`}</text>
            </Show>
            <Show when={inputOverflow()}>
              <text selectable={false} flexShrink={0} fg={color.muted}>{inputOverflow()}</text>
            </Show>
          </>}>
            <box flexShrink={0}><text selectable={false} fg={color.agent}>{spinner()}</text></box>
            <Show
              when={busy()}
              fallback={<text selectable={false} fg={color.muted}>{status()}</text>}
            >
              <box flexShrink={0} onMouseUp={() => active?.cancel()}>
                <Show
                  when={interruptArmed()}
                  fallback={<text selectable={false} fg={color.text}>esc <span style={{ fg: color.muted }}>interrupt</span></text>}
                >
                  <text selectable={false} fg={color.warning}>esc again to interrupt</text>
                </Show>
              </box>
              <Show when={!narrow()}>
                <text selectable={false} fg={color.muted}>{elapsed()}</text>
              </Show>
            </Show>
          </Show>
        </box>
      </box>
      <Show when={theme() === "black"}>
        <text selectable={false} width="100%" wrapMode="none" fg={color.promptBg}>{"▀".repeat(Math.max(0, width()))}</text>
      </Show>
      {/* key hints only on an empty start screen: in a chat or a draft they are clutter */}
      <box flexDirection="row" justifyContent="flex-end" gap={2} marginTop={1} paddingRight={gutter()} visible={!hasMessages() && !draft() && !answersOnly()}>
        <Show when={width() >= 72}>
          <box onMouseUp={() => openChats()}><text selectable={false} fg={color.text}>ctrl+r <span style={{ fg: color.muted }}>chats</span></text></box>
        </Show>
        <Show when={width() >= 36}>
          <box onMouseUp={() => setDialog("help")}><text selectable={false} fg={color.text}>ctrl+p <span style={{ fg: color.muted }}>commands</span></text></box>
        </Show>
      </box>
    </box>
  )

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={theme() === "black" ? color.background : TRANSPARENT} paddingLeft={gutter()} paddingRight={gutter()} paddingBottom={answersOnly() ? 0 : 1}>
      {/* home: logo above the prompt, like OpenCode's Home route */}
      <Show when={!hasMessages() && !answersOnly()}>
        <box flexGrow={1} minHeight={0} />
        <box height={3} minHeight={0} flexShrink={1} />
        <box flexShrink={0} alignItems="center"><Logo /></box>
        <box height={1} flexShrink={0} />
      </Show>

      {/* transcript */}
      <scrollbox
        ref={(element: ScrollBoxRenderable) => (scroll = element)}
        visible={hasMessages() || answersOnly()}
        flexGrow={hasMessages() || answersOnly() ? 1 : 0}
        minHeight={0}
        stickyScroll
        stickyStart="bottom"
        verticalScrollbarOptions={{ visible: false }}
      >
        <For each={chat.messages}>
          {(message, index) => (
            <box flexDirection="column" marginTop={1} flexShrink={0} visible={!(answersOnly() && message.role === "user")} ref={(element: BoxRenderable) => (messageBoxes[index()] = element)}>
              <Show
                when={message.role === "user"}
                fallback={
                  <box flexDirection="column" onMouseOver={() => setHoveredAnswer(index())} onMouseOut={() => setHoveredAnswer((at) => (at === index() ? -1 : at))}>
                    <Show
                      when={message.text}
                      fallback={
                        <box paddingLeft={answersOnly() ? 0 : 3}>
                          <text selectable={false} fg={color.muted}><span style={{ fg: color.agent }}>{spinner()}</span> {status() || "Thinking"}</text>
                        </box>
                      }
                    >
                      <box paddingLeft={answersOnly() ? 0 : 3} flexShrink={0}>
                        <AssistantMessage
                          text={cleanAnnotations(message.text)}
                          streaming={index() === streamingIndex()}
                          style={style}
                          width={width()}
                          find={activeFind()}
                          onCopy={(code) => void copyText(code, "Copied code")}
                        />
                      </box>
                      {/* AssistantFooter: Agent · model · duration, and a Copy button */}
                      <Show when={index() !== streamingIndex() && !answersOnly()}>
                        <box paddingLeft={3} marginTop={1} flexDirection="row">
                          <text selectable={false} flexGrow={1} wrapMode="none" truncate>
                            <span style={{ fg: message.meta?.interrupted ? color.muted : color.agent }}>{AGENT_NAME}</span>
                            <Show when={message.meta?.model && width() >= 28}>
                              <span style={{ fg: color.muted }}> · {message.meta!.model}</span>
                            </Show>
                            <Show when={message.meta?.ms && (width() < 28 || width() >= 36)}>
                              <span style={{ fg: color.muted }}> · {duration(message.meta!.ms!)}</span>
                            </Show>
                            <Show when={message.meta?.interrupted}>
                              <span style={{ fg: color.muted }}> · interrupted</span>
                            </Show>
                          </text>
                          <box
                            flexShrink={0}
                            visible={(index() === lastAnswer() || index() === hoveredAnswer() || copiedAnswer() === index()) && !draftOnly(message.text)}
                            onMouseUp={() => {
                              void copyText(message.text, "Copied the answer")
                              setCopiedAnswer(index())
                              setTimeout(() => setCopiedAnswer((at) => (at === index() ? -1 : at)), 2000)
                            }}
                          >
                            <text selectable={false} fg={copiedAnswer() === index() ? color.success : color.muted}>
                              {copiedAnswer() === index() ? "✓ Copied" : "⧉ Copy"}
                            </text>
                          </box>
                        </box>
                      </Show>
                    </Show>
                  </box>
                }
              >
                {/* UserMessage */}
                <box border={["left"]} borderColor={color.agent} customBorderChars={SPLIT} backgroundColor={color.raised}>
                  <box paddingTop={1} paddingBottom={1} paddingLeft={2} paddingRight={2} backgroundColor={color.raised} flexShrink={0}>
                    <HighlightedText text={message.text} query={activeFind()} fg={color.text} />
                  </box>
                </box>
              </Show>
            </box>
          )}
        </For>
      </scrollbox>

      {/* slash command autocomplete */}
      <Show when={commandMatches().length > 0 && !dialog()}>
        <box flexDirection="column" backgroundColor={color.raised} flexShrink={0} marginTop={1}>
          <For each={commandMatches()}>
            {([name, description], index) => {
              const selected = () => index() === Math.min(commandCursor(), commandMatches().length - 1)
              return (
                <box
                  flexDirection="row"
                  paddingLeft={2}
                  paddingRight={2}
                  gap={1}
                  backgroundColor={selected() ? color.focusedBg : color.raised}
                  onMouseOver={() => setCommandCursor(index())}
                  onMouseUp={() => { input?.clear(); setDraft(""); runCommand(name) }}
                >
                  <text selectable={false} fg={color.text} width={9} flexShrink={0}>{name}</text>
                  <text selectable={false} fg={selected() ? color.text : color.muted} wrapMode="none">{truncate(description, Math.max(4, width() - 2 * gutter() - 16))}</text>
                </box>
              )
            }}
          </For>
        </box>
      </Show>

      <box
        width="100%"
        alignItems="center"
        justifyContent="flex-end"
        flexShrink={0}
        marginTop={answersOnly() && !composerRows() ? 0 : 1}
        height={answersOnly() ? composerRows() : "auto"}
        overflow="hidden"
        onMouseOver={() => answersOnly() && openComposer(false)}
        onMouseOut={() => answersOnly() && leaveComposer()}
      >
        <box
          ref={(element: BoxRenderable) => (composerBox = element)}
          width="100%"
          flexShrink={0}
          maxWidth={hasMessages() || answersOnly() ? undefined : 75}
          onSizeChange={() => setComposerHeight(composerBox?.height ?? 0)}
        >
          {prompt}
          <Show when={findOpen()}>{findBar}</Show>
        </box>
      </box>

      {/* answers only: one quiet line, status when there is one; hover or click it to ask */}
      <Show when={answersOnly()}>
        <box
          width="100%"
          flexDirection="row"
          gap={1}
          height={1}
          flexShrink={0}
          onMouseOver={() => openComposer(false)}
          onMouseOut={leaveComposer}
          onMouseUp={() => openComposer(true)}
        >
          <text selectable={false} flexShrink={0} fg={busy() ? color.agent : color.faint}>{busy() ? spinner() : "›"}</text>
          <text selectable={false} flexGrow={1} minWidth={0} fg={color.muted} wrapMode="none" truncate>
            {busy() ? `${status() || "Thinking"} · ${elapsed()}` : status()}
          </text>
        </box>
      </Show>

      {/* home: the latest chats under the prompt; ↓ or click to reopen one */}
      <Show when={!hasMessages() && !answersOnly() && !findOpen() && recentChats().length > 0 && dimensions().height >= 20}>
        <box width="100%" alignItems="center" flexShrink={0} marginTop={1}>
          <box width="100%" maxWidth={75} flexDirection="column">
            <box flexDirection="row" paddingLeft={3} marginBottom={1}>
              <text selectable={false} flexGrow={1} fg={color.muted}>Recent chats</text>
              <Show when={width() >= 44}>
                <text selectable={false} flexShrink={0} fg={color.text}>
                  {recentCursor() >= 0 ? "enter " : "↓ "}
                  <span style={{ fg: color.muted }}>{recentCursor() >= 0 ? "open" : "pick"}</span>
                </text>
              </Show>
            </box>
            <For each={recentChats()}>
              {(item, index) => {
                const active = () => recentCursor() === index()
                return (
                  <box
                    border={["left"]}
                    customBorderChars={SPLIT}
                    borderColor={active() ? color.agent : RGBA.fromInts(0, 0, 0, 0)}
                    backgroundColor={active() ? color.raised : RGBA.fromInts(0, 0, 0, 0)}
                    onMouseOver={() => setRecentCursor(index())}
                    onMouseOut={() => setRecentCursor((at) => (at === index() ? -1 : at))}
                    onMouseUp={() => { setRecentCursor(-1); void openConversation(item.id) }}
                  >
                    <box flexDirection="row" gap={2} paddingLeft={2}>
                      <text
                        selectable={false}
                        flexGrow={1}
                        fg={active() ? color.text : color.md.text}
                        attributes={active() ? TextAttributes.BOLD : undefined}
                        overflow="hidden"
                        wrapMode="none"
                      >
                        {item.title || "Untitled"}
                      </text>
                      <text selectable={false} flexShrink={0} fg={active() ? color.text : color.muted}>{relativeTime(item.update_time)}</text>
                    </box>
                  </box>
                )
              }}
            </For>
          </box>
        </box>
      </Show>

      <Show when={!hasMessages() && !answersOnly()}>
        <box flexGrow={1} minHeight={0} />
      </Show>

      {/* toast (not over find results) */}
      <Show when={notice() && !findOpen()}>
        <box
          position="absolute"
          zIndex={2600}
          top={1}
          right={2}
          maxWidth={Math.min(60, width() - 6)}
          border={["left", "right"]}
          customBorderChars={SPLIT}
          borderColor={notice()!.error ? color.danger : color.success}
          onMouseUp={() => setNotice(null)}
        >
          <box paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1} backgroundColor={color.raisedHigh}>
            <text selectable={false} fg={color.text} wrapMode="word">{notice()!.text}</text>
          </box>
        </box>
      </Show>

      {/* model picker */}
      <Show when={dialog() === "model"}>
        <Dialog onClose={() => setDialog(null)}>
          <DialogHeader title="Select model" onClose={() => setDialog(null)} />
          <box height={1} />
          <Show
            when={model()}
            fallback={<box paddingLeft={DIALOG_LIST_INSET} paddingBottom={1}><text selectable={false} fg={color.muted}>{spinner()} Reading ChatGPT's models</text></box>}
          >
            <SelectList>
              <SelectCategory title="Model" first />
              <For each={pickerRows().map((row, index) => ({ row, index })).filter(({ row }) => row.kind === "model")}>
                {({ row, index }) => (
                  <SelectRow
                    title={row.name}
                    active={index === modelCursor()}
                    current={row.name === model()?.selected}
                    onHover={() => setModelCursor(index)}
                    onPick={() => pickRow(row)}
                  />
                )}
              </For>
              <Show when={pickerRows().some((row) => row.kind === "level")}>
                <SelectCategory title="Thinking" />
                <For each={pickerRows().map((row, index) => ({ row, index })).filter(({ row }) => row.kind === "level")}>
                  {({ row, index }) => (
                    <SelectRow
                      title={row.name}
                      active={index === modelCursor()}
                      current={row.level === model()?.power?.value}
                      onHover={() => setModelCursor(index)}
                      onPick={() => pickRow(row)}
                    />
                  )}
                </For>
              </Show>
            </SelectList>
          </Show>
          <Show when={modelBusy() && model()}>
            <box paddingLeft={DIALOG_LIST_INSET} paddingTop={1}><text selectable={false} fg={color.muted}><span style={{ fg: color.agent }}>{spinner()}</span> Updating ChatGPT</text></box>
          </Show>
        </Dialog>
      </Show>

      {/* history: DialogSelect with search and date groups */}
      <Show when={dialog() === "chats"}>
        <Dialog onClose={() => setDialog(null)}>
          <DialogHeader title="Chats" onClose={() => setDialog(null)} />
          <box flexDirection="row" paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET} paddingTop={1} height={2}>
            <text selectable={false} fg={color.text}>{chatQuery()}</text>
            {/* Visible caret: the list takes keys directly, so draw one here. */}
            <text selectable={false} bg={tick() % 12 < 7 ? color.text : color.raised}> </text>
            <Show when={!chatQuery()}><text selectable={false} fg={color.muted}>Search</text></Show>
            <box flexGrow={1} />
            <Show when={searching()}><text selectable={false} fg={color.agent}>{spinner()}</text></Show>
          </box>
          <box height={1} />
          <Show
            when={!chatsLoading()}
            fallback={<box paddingLeft={DIALOG_LIST_INSET} paddingBottom={1}><text selectable={false} fg={color.muted}>{spinner()} Loading chats</text></box>}
          >
            <Show
              when={filteredChats().length}
              fallback={<box paddingLeft={DIALOG_LIST_INSET} paddingBottom={1}><text selectable={false} fg={color.muted}>No results found</text></box>}
            >
              <scrollbox
                ref={(element: ScrollBoxRenderable) => (chatList = element)}
                height={Math.max(3, Math.min(
                  filteredChats().length + chatGroups().length * 2 - 1 + (loadingMore() ? 2 : 0),
                  dimensions().height - Math.floor(dimensions().height / 4) - 10,
                ))}
                paddingLeft={1}
                paddingRight={1}
                scrollbarOptions={{ visible: false }}
                onMouseScroll={() => {
                  const list = chatList
                  if (list && list.scrollTop + (list.height || 10) >= list.scrollHeight - 4) void loadMoreChats()
                }}
              >
                <For each={chatGroups()}>
                  {(group, groupIndex) => (
                    <box flexDirection="column">
                      <SelectCategory title={group.label} first={groupIndex() === 0} />
                      <For each={group.items}>
                        {(entry) => (
                          <SelectRow
                            title={entry.item.title || "Untitled"}
                            footer={relativeTime(entry.item.update_time)}
                            active={entry.index === chatCursor()}
                            current={entry.item.id === chat.id}
                            onHover={() => setChatCursor(entry.index)}
                            onPick={() => { setDialog(null); void openConversation(entry.item.id) }}
                          />
                        )}
                      </For>
                    </box>
                  )}
                </For>
                <Show when={loadingMore()}>
                  <box paddingLeft={DIALOG_LIST_INSET - 1} paddingTop={1}><text selectable={false} fg={color.muted}>{spinner()} Loading more</text></box>
                </Show>
              </scrollbox>
            </Show>
          </Show>
          <DialogFooter keys={[["ctrl+n", "new chat"], ["⏎", "open"]]} onKey={(key) => (key === "ctrl+n" ? newChat() : undefined)} />
        </Dialog>
      </Show>

      {/* commands (ctrl+p / help) */}
      <Show when={dialog() === "help"}>
        <Dialog onClose={() => setDialog(null)}>
          <DialogHeader title="Commands" onClose={() => setDialog(null)} />
          <box height={1} />
          <SelectList>
            <For each={COMMANDS}>
              {([name, description], index) => (
                <SelectRow
                  title={description}
                  footer={KEYS[name] ?? name}
                  active={index() === helpCursor()}
                  current={false}
                  onHover={() => setHelpCursor(index())}
                  onPick={() => { setDialog(null); runCommand(name) }}
                />
              )}
            </For>
          </SelectList>
          <DialogFooter keys={[["enter", "send"], ["shift+enter", "new line"], ["esc esc", "interrupt"]]} />
        </Dialog>
      </Show>
    </box>
  )
}

/** Keybinds shown beside commands, OpenCode-style. */
const KEYS: Record<string, string> = {
  "/new": "ctrl+n",
  "/chats": "ctrl+r",
  "/model": "ctrl+o",
  "/find": "ctrl+f",
  "/restart": "f5",
  "/exit": "ctrl+c",
}

function duration(ms: number) {
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`
}

// ---------- ported from OpenCode (MIT): logo, dialog, select ----------

/** Wordmark in OpenCode's logo font: "_" shadow cell, "^" shadowed ▀, "~" shadow ▀. */
// Tables exactly as OpenCode's session view draws them (routes/session/message-parts.tsx).
const TABLE = { style: "grid", cellPaddingX: 1, borderColor: color.border } as const

const LOGO_LEFT = ["     ▄         ▄   ", "█▀▀▀ █▀▀█ ▀▀▀█ █▀▀ ", "█___ █  █ █▀▀█ █   ", "▀▀▀▀ ▀  ▀ ▀▀▀▀ ▀▀▀ "]
const LOGO_RIGHT = ["          ▄   ", "█▀▀▀ █▀▀█ █▀▀ ", "█_^█ █__█ █   ", "▀▀▀▀ █▀▀▀ ▀▀▀ "]

const SHADOW = (fg: string) => {
  // tint(background, fg, 0.25)
  const bg = RGBA.fromHex(color.background), c = RGBA.fromHex(fg)
  return RGBA.fromValues(bg.r + (c.r - bg.r) * 0.25, bg.g + (c.g - bg.g) * 0.25, bg.b + (c.b - bg.b) * 0.25, 1)
}

function Logo() {
  const dimensions = useTerminalDimensions()
  const line = (text: string, fg: string, bold: boolean) => {
    const shadow = SHADOW(fg)
    return Array.from(text).map((char) => {
      if (char === "_") return <text selectable={false} fg={fg} bg={shadow}>{" "}</text>
      if (char === "^") return <text selectable={false} fg={fg} bg={shadow}>▀</text>
      if (char === "~") return <text selectable={false} fg={shadow}>▀</text>
      return <text selectable={false} fg={fg} attributes={bold ? TextAttributes.BOLD : undefined}>{char}</text>
    })
  }
  return (
    <box>
      {dimensions().height < 12 ? null : dimensions().width < 44 ? (
        <>
          <For each={LOGO_LEFT.slice(1)}>{(row) => <box flexDirection="row">{line(row, color.muted, false)}</box>}</For>
          <For each={LOGO_RIGHT}>{(row) => <box flexDirection="row">{line(row, color.text, true)}</box>}</For>
        </>
      ) : (
        <For each={LOGO_LEFT}>
          {(row, index) => (
            <box flexDirection="row">
              <box flexDirection="row">{line(row, color.muted, false)}</box>
              <box flexDirection="row">{line(LOGO_RIGHT[index()]!, color.text, true)}</box>
            </box>
          )}
        </For>
      )}
    </box>
  )
}

const DIALOG_INSET = 3
const DIALOG_LIST_INSET = DIALOG_INSET + 1

function Dialog(props: { onClose: () => void; children: any }) {
  const dimensions = useTerminalDimensions()
  const renderer = useRenderer()
  let dismiss = false
  return (
    <box
      onMouseDown={() => { dismiss = !!renderer.getSelection() }}
      onMouseUp={() => {
        if (dismiss) { dismiss = false; return }
        props.onClose()
      }}
      width={dimensions().width}
      height={dimensions().height}
      alignItems="center"
      position="absolute"
      zIndex={3000}
      paddingTop={Math.floor(dimensions().height / 4)}
      left={0}
      top={0}
      backgroundColor={RGBA.fromInts(0, 0, 0, 150)}
    >
      <box
        onMouseUp={(event: any) => {
          if (renderer.getSelection()?.getSelectedText()) return
          dismiss = false
          event.stopPropagation()
        }}
        width={60}
        maxWidth={dimensions().width - 2}
        backgroundColor={color.raised}
        paddingTop={1}
        paddingBottom={1}
        flexDirection="column"
      >
        {props.children}
      </box>
    </box>
  )
}

function DialogHeader(props: { title: string; onClose: () => void }) {
  return (
    <box flexDirection="row" justifyContent="space-between" paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
      <text selectable={false} attributes={TextAttributes.BOLD} fg={color.text}>{props.title}</text>
      <box onMouseUp={props.onClose}><text selectable={false} fg={color.muted}>esc</text></box>
    </box>
  )
}

function DialogFooter(props: { keys: [string, string][]; onKey?: (key: string) => void }) {
  return (
    <box flexDirection="row" gap={2} paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET} paddingTop={1}>
      <For each={props.keys}>
        {([key, label]) => (
          <box onMouseUp={() => props.onKey?.(key)}>
            <text selectable={false} fg={color.text}>{key} <span style={{ fg: color.muted }}>{label}</span></text>
          </box>
        )}
      </For>
    </box>
  )
}

function SelectList(props: { children: any }) {
  return <box flexDirection="column" paddingLeft={1} paddingRight={1}>{props.children}</box>
}

function SelectCategory(props: { title: string; first?: boolean }) {
  return (
    <box paddingTop={props.first ? 0 : 1} paddingLeft={DIALOG_LIST_INSET - 1}>
      <text selectable={false} fg={color.category} attributes={TextAttributes.BOLD}>{props.title}</text>
    </box>
  )
}

function SelectRow(props: {
  title: string
  footer?: string
  active: boolean
  current: boolean
  onHover: () => void
  onPick: () => void
}) {
  const fg = () => (props.active ? color.text : props.current ? color.agent : color.text)
  return (
    <box
      flexDirection="row"
      paddingLeft={props.current ? DIALOG_LIST_INSET - 3 : DIALOG_LIST_INSET - 1}
      paddingRight={DIALOG_LIST_INSET - 1}
      gap={1}
      backgroundColor={props.active ? color.focusedBg : RGBA.fromInts(0, 0, 0, 0)}
      onMouseMove={props.onHover}
      onMouseOver={props.onHover}
      onMouseUp={props.onPick}
    >
      <Show when={props.current}>
        <text selectable={false} flexShrink={0} fg={fg()}>●</text>
      </Show>
      <text selectable={false} flexGrow={1} fg={fg()} attributes={props.active ? TextAttributes.BOLD : undefined} overflow="hidden" wrapMode="none">
        {props.title}
      </text>
      <Show when={props.footer}>
        <text selectable={false} flexShrink={0} fg={props.active ? color.text : color.muted}>{props.footer}</text>
      </Show>
    </box>
  )
}

type ChatEntry = { item: api.ConversationSummary; index: number }

/** ChatGPT-style sidebar groups: Today, Yesterday, Previous 7/30 days, months. */
function groupChats(items: api.ConversationSummary[], now = new Date()): { label: string; items: ChatEntry[] }[] {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const day = 86_400_000
  const groups = new Map<string, ChatEntry[]>()
  items.forEach((item, index) => {
    const value = item.update_time
    const time = typeof value === "number" ? value * 1000 : typeof value === "string" ? Date.parse(value) : NaN
    let label = "Older"
    if (Number.isFinite(time)) {
      if (time >= startOfToday) label = "Today"
      else if (time >= startOfToday - day) label = "Yesterday"
      else if (time >= startOfToday - 7 * day) label = "Previous 7 days"
      else if (time >= startOfToday - 30 * day) label = "Previous 30 days"
      else label = new Date(time).toLocaleDateString("en-US", { month: "long", year: "numeric" })
    }
    if (!groups.has(label)) groups.set(label, [])
    groups.get(label)!.push({ item, index })
  })
  return [...groups].map(([label, entries]) => ({ label, items: entries }))
}

/** A reply: prose as markdown, code blocks as cards with language, Copy and highlighting. */
export function AssistantMessage(props: {
  text: string
  streaming: boolean
  style: SyntaxStyle
  width: number
  find?: string
  onCopy: (code: string) => void
}) {
  const segments = createMemo(() => splitMarkdown(props.text))
  const inlineHook = () => {
    const query = props.find
    if (!query) return undefined
    return (spans: any[]) => highlightSpans(spans, query, (span) => ({ ...span, fg: MATCH_FG, bg: MATCH_BG }))
  }
  return (
    <box flexDirection="column">
      <For each={segments()}>
        {(segment, index) => {
          const last = () => index() === segments().length - 1
          if (segment.kind === "prose") {
            return (
              <box marginBottom={last() ? 0 : 1}>
                <markdown
                  content={segment.text}
                  syntaxStyle={props.style}
                  streaming={props.streaming && last()}
                  conceal
                  fg={color.md.text}
                  tableOptions={TABLE}
                  inlineHook={inlineHook()}
                />
              </box>
            )
          }
          if (segment.language === DRAFT_FENCE) {
            return <DraftBlock text={segment.code} style={props.style} last={last()} onCopy={props.onCopy} />
          }
          if (segment.language === WIDGET_FENCE) {
            return <box marginBottom={last() ? 0 : 1}><WidgetView tree={segment.code} /></box>
          }
          return (
            <CodeBlock
              language={segment.language}
              code={segment.code}
              open={segment.open}
              style={props.style}
              last={last()}
              find={props.find}
              onCopy={props.onCopy}
            />
          )
        }}
      </For>
    </box>
  )
}

/** A text ChatGPT drafted for you (a message to send): its own panel with Copy. */
function DraftBlock(props: { text: string; style: SyntaxStyle; last: boolean; onCopy: (text: string) => void }) {
  const [copied, setCopied] = createSignal(false)
  const text = () => props.text.replace(/\u200b(```|~~~)/g, "$1")
  return (
    <box flexDirection="column" marginBottom={props.last ? 0 : 1} backgroundColor={color.codeBg} paddingTop={1}>
      <box flexDirection="row" height={1} paddingLeft={2} paddingRight={2}>
        <text selectable={false} fg={color.muted}>Draft</text>
        <box flexGrow={1} />
        <box
          onMouseUp={() => {
            props.onCopy(text())
            setCopied(true)
            setTimeout(() => setCopied(false), 2000)
          }}
        >
          <text selectable={false} fg={copied() ? color.success : color.muted}>{copied() ? "✓ Copied" : "⧉ Copy"}</text>
        </box>
      </box>
      <box paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1}>
        <markdown content={text()} syntaxStyle={props.style} conceal fg={color.md.text} />
      </box>
    </box>
  )
}

function CodeBlock(props: {
  language: string
  code: string
  open: boolean
  style: SyntaxStyle
  last: boolean
  find?: string
  onCopy: (code: string) => void
}) {
  const [copied, setCopied] = createSignal(false)
  const onHighlight = () => {
    const query = props.find
    if (!query) return undefined
    return (highlights: any[], context: { content: string }) =>
      [...highlights, ...matchRanges(context.content, query).map(([start, end]) => [start, end, "search.match"])] as any
  }
  const filetype = () => filetypeFor(props.language)
  const label = () => props.language ? props.language[0]!.toUpperCase() + props.language.slice(1) : "Code"
  return (
    <box flexDirection="column" marginBottom={props.last ? 0 : 1} backgroundColor={color.codeBg} paddingTop={1}>
      <box flexDirection="row" height={1} paddingLeft={2} paddingRight={2}>
        <text selectable={false} fg={color.muted}>{label()}</text>
        <box flexGrow={1} />
        <box
          onMouseUp={() => {
            props.onCopy(props.code)
            setCopied(true)
            setTimeout(() => setCopied(false), 2000)
          }}
        >
          <text selectable={false} fg={copied() ? color.success : color.muted}>{copied() ? "✓ Copied" : "⧉ Copy"}</text>
        </box>
      </box>
      <box paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1}>
        <code
          content={props.code}
          filetype={filetype()}
          syntaxStyle={props.style}
          streaming={props.open}
          drawUnstyledText
          fg={color.text}
          onHighlight={onHighlight()}
        />
      </box>
    </box>
  )
}

const MATCH_FG = RGBA.fromHex("#111111")
const MATCH_BG = RGBA.fromHex("#e5c07b")

/** Plain text with find matches highlighted. */
function HighlightedText(props: { text: string; query: string; fg: string }) {
  const pieces = createMemo(() => {
    const ranges = matchRanges(props.text, props.query)
    if (!ranges.length) return [{ text: props.text, hit: false }]
    const result: { text: string; hit: boolean }[] = []
    let cursor = 0
    for (const [start, end] of ranges) {
      if (start > cursor) result.push({ text: props.text.slice(cursor, start), hit: false })
      result.push({ text: props.text.slice(start, end), hit: true })
      cursor = end
    }
    if (cursor < props.text.length) result.push({ text: props.text.slice(cursor), hit: false })
    return result
  })
  return (
    <text fg={props.fg}>
      <For each={pieces()}>
        {(piece) => (piece.hit ? <span style={{ fg: "#111111", bg: "#e5c07b" }}>{piece.text}</span> : piece.text)}
      </For>
    </text>
  )
}
