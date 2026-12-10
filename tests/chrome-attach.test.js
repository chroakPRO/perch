"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { attachFiles } = require("../chrome-send.js");

// A fake CDP page: setFileInputFiles shows an uploading tile that finishes later.
function fakePage({ leftovers = [], uploadPolls = 2, input = true } = {}) {
  const page = { names: [...leftovers], uploading: 0, set: null, polls: 0 };
  let clock = 0;
  const call = async (method, params) => {
    if (method === "Runtime.evaluate" && params.expression.includes("input[type=file]")) {
      return { result: input ? { type: "object", objectId: "input-1" } : { type: "object", subtype: "null" } };
    }
    if (method === "DOM.setFileInputFiles") {
      // The first input found was replaced by hydration before the files were set.
      if (!page.replaced) { page.replaced = true; throw new Error("Could not find node with given id"); }
      page.set = params;
      page.names.push(...params.files.map((file) => file.split("/").pop()));
      page.uploading = 1;
      return {};
    }
    if (params.expression.includes("click()")) { page.names = []; return { result: { value: 1 } }; }
    if (page.uploading && ++page.polls > uploadPolls) page.uploading = 0;
    return { result: { value: { names: [...page.names], uploading: page.uploading } } };
  };
  const options = { now: () => clock, sleep: async (ms) => { clock += ms; }, deadline: 10000 };
  return { page, call, options };
}

test("attaches files and waits for the upload to finish", async () => {
  const { page, call, options } = fakePage();
  await attachFiles(call, ["/tmp/shot.png"], options);
  assert.deepEqual(page.set, { objectId: "input-1", files: ["/tmp/shot.png"] });
  assert.equal(page.uploading, 0);
});

test("removes leftover attachments only when clearing drafts", async () => {
  const cleared = fakePage({ leftovers: ["old.png"] });
  await attachFiles(cleared.call, ["/tmp/shot.png"], { ...cleared.options, clearDraft: true });
  assert.deepEqual(cleared.page.names, ["shot.png"]);
});

test("fails without sending when the upload never finishes", async () => {
  const { call, options } = fakePage({ uploadPolls: Infinity });
  await assert.rejects(attachFiles(call, ["/tmp/shot.png"], options), /nothing was sent/);
});

test("fails when there is no file input", async () => {
  const { call, options } = fakePage({ input: false });
  await assert.rejects(attachFiles(call, ["/tmp/shot.png"], options), /unavailable; nothing was sent/);
});
