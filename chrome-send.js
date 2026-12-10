#!/usr/bin/env node

// Submit a prompt through the authenticated ChatGPT frontend. This deliberately
// leaves challenge-token generation to the web application.

const fs = require("fs");
const http = require("http");
const path = require("path");
const { cdpPage, submitPrompt } = require("./chrome-composer.js");
const { selectModel } = require("./chrome-model.js");

const cdpBase = process.env.CHATGPT_WEB_CDP_URL || "http://127.0.0.1:9222";
const timeoutMs = Number(process.env.CHATGPT_WEB_SEND_TIMEOUT_MS || "300000");

function fail(message) {
  process.stderr.write(`chatgpt-web send: ${message}\n`);
  process.exit(1);
}

function readInput() {
  return new Promise((resolve, reject) => {
    let body = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { body += chunk; });
    process.stdin.on("end", () => {
      try {
        resolve(JSON.parse(body));
      } catch (_error) {
        reject(new Error("invalid prompt request"));
      }
    });
  });
}

// Rebuild markdown from a rendered reply so formatting streams too. Evaluated
// in the page; must stay self-contained.
function pageMarkdown(root) {
  const inline = (node) => [...node.childNodes].map(convert).join("");
  const block = (text) => `${text.trim()}\n\n`;
  function codeBlock(element) {
    const content = element.querySelector(".cm-content");
    const label = element.querySelector("[data-markdown-copy=exclude]")?.textContent.trim().split(/\s+/)[0];
    const language = (content?.getAttribute("data-language") ||
      element.querySelector("[class*=language-]")?.className.match(/language-([\w+#-]+)/)?.[1] ||
      label || "").toLowerCase();
    const copied = element.closest("[data-chatgpt-copy-code]")?.getAttribute("data-chatgpt-copy-code");
    const lines = content ? [...content.querySelectorAll(".cm-line")].map((line) => line.textContent)
      : [copied ?? (element.querySelector("pre code") || element.querySelector("pre") || element).textContent.replace(/\n$/, "")];
    return `\`\`\`${language}\n${lines.join("\n")}\n\`\`\`\n\n`;
  }
  function list(element, depth) {
    const ordered = element.tagName === "OL";
    let index = Number(element.getAttribute("start") || 1);
    return [...element.children].filter((child) => child.tagName === "LI").map((item) => {
      const marker = ordered ? `${index++}. ` : "- ";
      const nested = [];
      const text = [...item.childNodes].map((child) => {
        if (child.nodeType === 1 && (child.tagName === "UL" || child.tagName === "OL")) {
          nested.push(list(child, depth + 1));
          return "";
        }
        if (child.nodeType === 1) {
          const lists = [...child.querySelectorAll("ul,ol")].filter((inner) => inner.closest("li") === item);
          lists.forEach((inner) => nested.push(list(inner, depth + 1)));
          if (lists.length) {
            const copy = child.cloneNode(true);
            copy.querySelectorAll("ul,ol").forEach((inner) => inner.remove());
            return convert(copy);
          }
        }
        return convert(child);
      }).join("").replace(/\s*\n\s*/g, " ").trim();
      return "  ".repeat(depth) + marker + text + "\n" + nested.join("");
    }).join("");
  }
  function table(element) {
    const rows = [...element.querySelectorAll("tr")].map((row) =>
      [...row.children].map((cell) => inline(cell).replace(/\|/g, "\\|").replace(/\s+/g, " ").trim()));
    if (!rows.length) return "";
    const head = `| ${rows[0].join(" | ")} |\n| ${rows[0].map(() => "---").join(" | ")} |\n`;
    return head + rows.slice(1).map((row) => `| ${row.join(" | ")} |`).join("\n") + "\n\n";
  }
  function convert(node) {
    // Source formatting between elements ("\n    ") is not content; <pre> is handled by codeBlock.
    if (node.nodeType === 3) return /^\s*\n\s*$/.test(node.textContent) ? "" : node.textContent;
    if (node.nodeType !== 1) return "";
    const element = node;
    if (element.getAttribute("data-markdown-copy") === "exclude") return "";
    if (element.matches("[data-code-block=true], pre")) return codeBlock(element);
    switch (element.tagName) {
      case "SVG": case "BUTTON": case "STYLE": case "SCRIPT": return "";
      case "H1": case "H2": case "H3": case "H4": case "H5": case "H6":
        return block(`${"#".repeat(Number(element.tagName[1]))} ${inline(element).replace(/\*\*/g, "")}`);
      case "P": return block(inline(element));
      case "STRONG": case "B": { const text = inline(element); return text.trim() ? `**${text}**` : text; }
      case "EM": case "I": { const text = inline(element); return text.trim() ? `*${text}*` : text; }
      case "DEL": case "S": return `~~${inline(element)}~~`;
      case "CODE": return `\`${element.textContent}\``;
      case "A": return `[${inline(element)}](${element.getAttribute("href") || ""})`;
      case "BR": return "\n";
      case "HR": return "---\n\n";
      case "UL": case "OL": return list(element, 0) + "\n";
      case "BLOCKQUOTE": return inline(element).trim().split("\n").map((line) => `> ${line}`).join("\n") + "\n\n";
      case "TABLE": return table(element);
      case "INPUT":
        return element.type === "checkbox" ? `[${element.checked ? "x" : " "}] ` : "";
      default: {
        // Widgets (checklists, cards) are divs and labels laid out as blocks:
        // keep their rows apart instead of running the text together.
        const display = getComputedStyle(element).display;
        if (display === "none") return "";
        const text = inline(element);
        if (!/^(block|flex|grid|list-item|table)/.test(display)) return text;
        const line = text.trim();
        if (!line) return "";
        return /^\[[ x]\] /.test(line) ? `- ${line.replace(/\s+/g, " ")}\n` : block(line);
      }
    }
  }
  return convert(root).replace(/\n{3,}/g, "\n\n").trim();
}

// Find the reply to `prompt` on the page. Turns come in old markup
// ([data-message-author-role]) or the current one: an h4[data-conversation-role]
// label followed by the message body. Only the main thread counts; a
// floating-chat copy (a dialog) comes and goes. The reply is tied to the prompt
// text, not to how many turns the page shows: the URL changes before the page
// swaps in the requested chat, so a count taken then can belong to the previous
// chat. `sent` counts user turns showing the prompt; `text` is the last
// assistant turn after the last of them.
function replyState(prompt) {
  const key = String(prompt).replace(/\s+/g, " ").trim().slice(0, 200);
  return `(()=>{const md=${pageMarkdown};const key=${JSON.stringify(key)};const root=document.querySelector("main")||document;` +
    `let t=[...root.querySelectorAll("[data-message-author-role]")].map(e=>({role:e.dataset.messageAuthorRole,el:e}));` +
    `if(!t.length)t=[...root.querySelectorAll("[data-conversation-role]")].map(h=>({role:h.dataset.conversationRole,el:h.nextElementSibling}));` +
    `t=t.filter(x=>x.el&&!x.el.closest("[role=dialog]"));` +
    `const norm=e=>(e.innerText||e.textContent||"").replace(/\\s+/g," ").trim();` +
    `const mine=t.map((x,i)=>x.role==="user"&&norm(x.el).includes(key)?i:-1).filter(i=>i>=0);` +
    `if(!mine.length)return {sent:0,text:""};` +
    `const r=t.slice(mine[mine.length-1]+1).filter(x=>x.role==="assistant").pop();` +
    `let text="";if(r){try{text=md(r.el)}catch(_){text=r.el.innerText||r.el.textContent||""}}` +
    `return {sent:mine.length,text}})()`;
}

const GENERATING = `!!(document.querySelector("button[data-testid=stop-button]")||` +
  `[...document.querySelectorAll("form button")].find(b=>/stop/i.test(b.getAttribute("aria-label")||"")))`;

// Attach local files through the composer's "Add files" input and wait until
// ChatGPT shows a tile for each and no upload is in progress. In the
// dedicated profile, leftover tiles from a failed send are removed first.
const ATTACHMENTS = `(()=>{const f=document.querySelector("form");if(!f)return null;` +
  `return {names:[...f.querySelectorAll("button")].map(b=>b.getAttribute("aria-label")||"").filter(l=>l.startsWith("Remove ")).map(l=>l.slice(7)),` +
  `uploading:f.querySelectorAll("[role=progressbar]").length}})()`;
const FILE_INPUT = `document.querySelector("form input[type=file]:not([accept])")||` +
  `document.querySelector("form input[type=file][multiple]")`;
const REMOVE_ATTACHMENTS = `(()=>{const f=document.querySelector("form");` +
  `const b=f?[...f.querySelectorAll("button")].filter(x=>(x.getAttribute("aria-label")||"").startsWith("Remove ")):[];` +
  `b.forEach(x=>x.click());return b.length})()`;

async function attachFiles(call, files, options = {}) {
  const now = options.now || Date.now;
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const deadline = options.deadline ?? now() + 60000;
  const state = async () => (await call("Runtime.evaluate", { expression: ATTACHMENTS, returnByValue: true })).result?.value;
  if (options.clearDraft) {
    for (let tries = 0; ((await state())?.names.length || 0) > 0; tries++) {
      if (tries >= 3) throw new Error("ChatGPT composer has attachments that could not be removed; nothing was sent");
      await call("Runtime.evaluate", { expression: REMOVE_ATTACHMENTS, returnByValue: true });
      await sleep(300);
    }
  }
  // The page may replace the composer while it hydrates; retry until it takes.
  for (;;) {
    const found = await call("Runtime.evaluate", { expression: FILE_INPUT }).catch(() => null);
    const objectId = found?.result?.objectId;
    if (objectId && await call("DOM.setFileInputFiles", { objectId, files }).then(() => true, () => false)) break;
    if (now() >= deadline) throw new Error("ChatGPT file upload was unavailable; nothing was sent");
    await sleep(250);
  }
  const wanted = files.map((file) => path.basename(file));
  let since = 0;
  for (;;) {
    const current = await state();
    const ready = current && !current.uploading && wanted.every((name) => current.names.includes(name));
    if (!ready) since = 0;
    else if (!since) since = now();
    else if (now() - since >= 500) return;
    if (now() >= deadline) throw new Error("ChatGPT did not finish uploading the image; nothing was sent");
    await sleep(150);
  }
}

function getJson(url, method = "GET") {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => {
        try { resolve(JSON.parse(body)); }
        catch (_error) { reject(new Error("invalid Chrome debugger response")); }
      });
    }).on("error", reject);
    request.end();
  });
}

async function main() {
  const input = await readInput();
  const modelOperation = typeof input.model_selection === "string";
  if (!modelOperation && (typeof input.prompt !== "string" || !input.prompt.trim())) {
    fail("prompt must not be empty");
  }
  const files = Array.isArray(input.files) ? input.files : [];
  for (const file of files) {
    if (typeof file !== "string" || !path.isAbsolute(file) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      fail("an attached image could not be found; nothing was sent");
    }
  }
  const pages = await getJson(`${cdpBase}/json/list`);
  const page = pages.find((item) =>
    item.type === "page" && new URL(item.url).origin === "https://chatgpt.com")
    || await getJson(`${cdpBase}/json/new?https://chatgpt.com/`, "PUT");
  if (!page.webSocketDebuggerUrl) fail("could not find or open a ChatGPT tab");

  const socket = new WebSocket(page.webSocketDebuggerUrl);
  const pending = new Map();
  let sequence = 0;
  let conversationRequest = null;
  let conversationStatus = null;
  let finished = false;
  let baselineSent = 0;
  let renderedText = "";
  let polling = false;
  // Set when ChatGPT aborts its streaming request and continues another way.
  let domCompletion = false;
  let stableSince = 0;

  function emit(value) {
    process.stdout.write(`${JSON.stringify(value)}\n`);
  }

  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out; send outcome may be ambiguous; not retried`));
      }, 10000);
      const settle = (fn) => (value) => { clearTimeout(timeout); fn(value); };
      pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    await new Promise((resolve) => setTimeout(resolve, 250));
    // Flush the final DOM text before reporting completion.
    await pollAssistant(true);
    const location = await call("Runtime.evaluate", {
      expression: "location.href",
      returnByValue: true,
    });
    const url = location.result.value;
    const match = typeof url === "string" ? url.match(/\/c\/([^/?#]+)/) : null;
    emit({
      type: "completed",
      completed: true,
      conversation_id: match ? match[1] : input.conversation_id || null,
    });
    socket.close();
  }

  async function pollAssistant(force = false) {
    if (polling || (finished && !force) || socket.readyState !== WebSocket.OPEN) return;
    polling = true;
    try {
      const result = await call("Runtime.evaluate", {
        expression: `(()=>{const s=${replyState(input.prompt)};return {sent:s.sent,text:s.text,generating:${GENERATING}}})()`,
        returnByValue: true,
      });
      const state = result.result.value || {};
      // Wait for the sent prompt's own turn; until then any reply is an old one.
      const text = state.sent > baselineSent ? state.text || "" : "";
      if (text && text !== renderedText) {
        if (text.startsWith(renderedText)) {
          emit({ type: "delta", text: text.slice(renderedText.length) });
        } else {
          emit({ type: "replace", text });
        }
        renderedText = text;
        stableSince = Date.now();
      }
      if (domCompletion && !finished && text && !state.generating &&
          Date.now() - stableSince >= 1500) {
        polling = false;
        await finish();
        return;
      }
    } catch (_error) {
      // Navigation can briefly invalidate the execution context.
    } finally {
      polling = false;
    }
  }

  const timer = setTimeout(() => {
    if (!finished) {
      socket.close();
      fail("timed out waiting for ChatGPT; send outcome may be ambiguous; not retried");
    }
  }, timeoutMs);

  socket.addEventListener("message", async (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const request = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
      return;
    }
    if (message.method === "Network.requestWillBeSent") {
      const request = message.params.request;
      const url = new URL(request.url);
      if (request.method === "POST" &&
          url.pathname === "/backend-api/f/conversation") {
        conversationRequest = message.params.requestId;
      }
    } else if (conversationRequest &&
               message.method === "Network.responseReceived" &&
               message.params.requestId === conversationRequest) {
      conversationStatus = message.params.response.status;
    } else if (conversationRequest &&
               message.method === "Network.loadingFinished" &&
               message.params.requestId === conversationRequest) {
      if (conversationStatus === 429) {
        fail("ChatGPT web rate limit reached; wait before sending another prompt");
      }
      if (conversationStatus && conversationStatus >= 400) {
        fail(`ChatGPT submission returned HTTP ${conversationStatus}`);
      }
      await finish();
    } else if (conversationRequest &&
               message.method === "Network.loadingFailed" &&
               message.params.requestId === conversationRequest) {
      if (message.params.errorText === "net::ERR_ABORTED") {
        // The page cancels this request when a new chat gets its URL and
        // resumes the stream itself; follow the rendered reply instead.
        domCompletion = true;
        stableSince = Date.now();
        return;
      }
      fail(`ChatGPT request failed: ${message.params.errorText}`);
    }
  });

  socket.addEventListener("open", async () => {
    try {
      if (!modelOperation) await call("Network.enable");
      const target = input.conversation_id
        ? `https://chatgpt.com/c/${encodeURIComponent(input.conversation_id)}`
        : "https://chatgpt.com/";
      const current = await call("Runtime.evaluate", {
        expression: "location.href",
        returnByValue: true,
      });
      if (current.result.value !== target) {
        const navigation = await call("Page.navigate", { url: target });
        if (navigation.errorText) fail("could not open the requested conversation; nothing was sent");
        const deadline = Date.now() + 30000;
        let arrived = false;
        while (Date.now() < deadline) {
          try {
            const location = await call("Runtime.evaluate", {
              expression: "location.href", returnByValue: true,
            });
            if (location.result?.value === target) { arrived = true; break; }
          } catch (_error) { /* Navigation replaces the execution context. */ }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!arrived) fail("requested conversation did not open; nothing was sent");
      }
      if (modelOperation) {
        const model = await selectModel(call, input.model_selection, input.effort_direction, input.probe_levels === true);
        finished = true;
        clearTimeout(timer);
        process.stdout.write(JSON.stringify(model), () => process.exit(0));
        return;
      }
      const baseline = await call("Runtime.evaluate", {
        expression: `${replyState(input.prompt)}.sent`,
        returnByValue: true,
      });
      baselineSent = baseline.result.value || 0;
      const clearDraft = process.env.CHATGPT_WEB_CLEAR_DRAFTS !== "0";
      if (files.length) {
        await attachFiles(call, files, { clearDraft, deadline: Date.now() + Math.min(timeoutMs, 120000) });
      }
      await submitPrompt(cdpPage(call), input.prompt, {
        // CHATGPT_WEB_CDP_URL points at the client's own Chrome profile.
        clearDraft,
        deadline: Date.now() + Math.min(timeoutMs, 45000),
      });
      const pollTimer = setInterval(pollAssistant, 100);
      const heartbeat = setInterval(() => {
        if (!finished) emit({ type: "heartbeat" });
      }, 1000);
      socket.addEventListener("close", () => {
        clearInterval(pollTimer);
        clearInterval(heartbeat);
      });
    } catch (error) {
      fail(error.message);
    }
  });
  socket.addEventListener("error", () => fail("lost the Chrome debugger connection; send outcome may be ambiguous; not retried"));
  socket.addEventListener("close", () => {
    if (!finished) fail("Chrome debugger disconnected; send outcome may be ambiguous; not retried");
  });

  process.on("SIGTERM", async () => {
    try {
      if (socket.readyState === WebSocket.OPEN) {
        await call("Runtime.evaluate", {
          expression: `(()=>{const b=document.querySelector("button[data-testid=stop-button]")||[...document.querySelectorAll("button")].find(x=>/stop generating/i.test(x.getAttribute("aria-label")||""));if(!b)return false;b.click();return true})()`,
          returnByValue: true,
        });
      }
    } catch (_error) {
      // The page may already have completed or navigated.
    }
    setTimeout(() => process.exit(130), 200);
  });
}

if (require.main === module) main().catch((error) => fail(error.message));

module.exports = { replyState, attachFiles, pageMarkdown };
