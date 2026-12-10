"use strict";

// replyState() runs inside the ChatGPT page, so test it in a real browser.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { replyState } = require("../chrome-send.js");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function turn(role, text, markup = "current") {
  return markup === "current"
    ? `<h4 data-conversation-role=${role}>${role}</h4><div><p>${text}</p></div>`
    : `<div data-message-author-role=${role}><p>${text}</p></div>`;
}
const turns = (pairs, markup) => pairs.map(([q, a]) => turn("user", q, markup) + turn("assistant", a, markup)).join("");

// Read the state before sending `prompt`, apply `change` to the page, read it again.
function run(prompt, body, change) {
  const state = replyState(prompt);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reply-state-"));
  try {
    fs.writeFileSync(path.join(dir, "page.html"), `<!doctype html><body>${body}<script>
      const main = document.getElementById("main");
      const before = ${state};
      (${change})();
      const after = ${state};
      document.title = "OUT:" + encodeURIComponent(JSON.stringify({ before, after }));
    </script></body>`);
    const dom = execFileSync(CHROME, ["--headless=new", `--user-data-dir=${path.join(dir, "profile")}`,
      "--dump-dom", `file://${path.join(dir, "page.html")}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const { before, after } = JSON.parse(decodeURIComponent(dom.match(/<title>OUT:(.*?)<\/title>/s)[1]));
    // chrome-send.js reports a reply once the sent prompt has a new turn.
    return after.sent > before.sent ? after.text : "";
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const skip = !fs.existsSync(CHROME) && "Google Chrome is not installed";

test("baseline read while the previous chat is still on screen", { skip }, () => {
  // The URL changes before the page swaps in the requested chat.
  const previous = turns([["a1", "x"], ["a2", "x"], ["a3", "x"], ["a4", "x"], ["a5", "x"]]);
  const reply = run("Create a script", `<main id=main>${previous}</main>`, `() => {
    main.innerHTML = ${JSON.stringify(turns([["b1", "y"], ["b2", "y"], ["Create a script", "Here is the script"]]))};
  }`);
  assert.match(reply, /Here is the script/);
});

test("a floating-chat copy of the conversation does not hide the new reply", { skip }, () => {
  const first = turns([["first question", "first answer"]]);
  const reply = run("second question",
    `<main id=main>${first}</main><div role=dialog id=float>${first}</div>`,
    `() => {
      document.getElementById("float").textContent = "Floating chat";
      main.insertAdjacentHTML("beforeend", ${JSON.stringify(turns([["second question", "second answer"]]))});
    }`);
  assert.match(reply, /second answer/);
});

test("repeating an earlier prompt waits for the new turn", { skip }, () => {
  const body = `<main id=main>${turns([["same", "old answer"]])}</main>`;
  assert.equal(run("same", body, `() => {}`), "");
  assert.match(run("same", body, `() => main.insertAdjacentHTML("beforeend",
    ${JSON.stringify(turns([["same", "new answer"]]))})`), /new answer/);
});

test("the reply is the last assistant turn after the sent prompt", { skip }, () => {
  const reply = run("q2", `<main id=main>${turns([["q1", "a1"]])}</main>`, `() => main.insertAdjacentHTML("beforeend",
    ${JSON.stringify(turn("user", "q2") + turn("assistant", "thinking") + turn("assistant", "final answer"))})`);
  assert.match(reply, /final answer/);
});

test("old [data-message-author-role] markup still works", { skip }, () => {
  const reply = run("q2", `<main id=main>${turns([["q1", "a1"]], "old")}</main>`, `() => main.insertAdjacentHTML("beforeend",
    ${JSON.stringify(turns([["q2", "a2"]], "old"))})`);
  assert.match(reply, /a2/);
});
