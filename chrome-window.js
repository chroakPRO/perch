#!/usr/bin/env node

// Minimize the debugging browser's ChatGPT window. Only window bounds are
// touched; page content is never read.

const cdpBase = process.env.CHATGPT_WEB_CDP_URL || "http://127.0.0.1:9222";

async function main() {
  const version = await (await fetch(`${cdpBase}/json/version`)).json();
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  const pending = new Map();
  let sequence = 0;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    const handler = pending.get(message.id);
    if (!handler) return;
    pending.delete(message.id);
    if (message.error) handler.reject(new Error(message.error.message));
    else handler.resolve(message.result);
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", () => reject(new Error("could not reach Chrome")));
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });

  try {
    // A freshly launched browser may need a moment to create its tab.
    const deadline = Date.now() + 10000;
    let page = null;
    while (!page && Date.now() < deadline) {
      const { targetInfos } = await call("Target.getTargets");
      page = targetInfos.find((item) => item.type === "page" &&
        item.url.startsWith("https://chatgpt.com"))
        || targetInfos.find((item) => item.type === "page");
      if (!page) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    if (!page) throw new Error("no browser window to minimize");
    const { windowId } = await call("Browser.getWindowForTarget", { targetId: page.targetId });
    await call("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
  } finally {
    socket.close();
  }
}

main().catch((error) => {
  process.stderr.write(`chatgpt-web window: ${error.message}\n`);
  process.exit(1);
});
