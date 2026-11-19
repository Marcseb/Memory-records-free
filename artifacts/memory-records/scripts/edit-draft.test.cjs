const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const items = new Map();
const storage = {
  async getItem(key) { return items.get(key) ?? null; },
  async setItem(key, value) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    items.set(key, value);
  },
  async removeItem(key) { items.delete(key); },
};
const source = fs.readFileSync(path.join(__dirname, "../utils/editDraft.ts"), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
}).outputText;
const moduleRef = { exports: {} };
vm.runInNewContext(js, {
  module: moduleRef, exports: moduleRef.exports,
  require(name) {
    if (name === "@react-native-async-storage/async-storage") return storage;
    throw new Error(`Unexpected dependency ${name}`);
  },
});
const { saveEditDraft, readEditDraft, clearEditDraft } = moduleRef.exports;
const draft = (recordId, note) => ({
  recordId, note, tags: ["family"], emotion: "neutral",
  yearInputActive: false, yearInputText: "",
});

test("newest keystroke survives late storage writes and can be restored", async () => {
  await Promise.all([
    saveEditDraft(draft("one", "first")),
    saveEditDraft(draft("one", "second")),
  ]);
  assert.equal((await readEditDraft()).note, "second");
});

test("save or cancel clears even a pending autosave", async () => {
  const write = saveEditDraft(draft("one", "unsaved"));
  await clearEditDraft("one");
  await write;
  assert.equal(await readEditDraft(), null);
});

test("clearing one record does not discard another record's draft", async () => {
  await saveEditDraft(draft("two", "other note"));
  await clearEditDraft("one");
  assert.equal((await readEditDraft()).recordId, "two");
  await clearEditDraft("two");
});

test("recovered notes can return to memories with or without navigation history", () => {
  const screen = fs.readFileSync(path.join(__dirname, "../app/record/[id].tsx"), "utf8");
  const handler = screen.match(/const handleGoBack = \(\) => \{([\s\S]*?)\n\s*\};/);
  assert.ok(handler);
  for (const hasHistory of [true, false]) {
    const calls = [];
    vm.runInNewContext(`(() => {${handler[1]}})()`, {
      router: {
        canGoBack: () => hasHistory,
        back: () => calls.push("back"),
        replace: (route) => calls.push(route),
      },
    });
    assert.deepEqual(calls, [hasHistory ? "back" : "/(tabs)"]);
  }
  assert.ok(screen.includes("onPress={isEditing ? handleCancelEdit : handleGoBack}"));
  const layout = fs.readFileSync(path.join(__dirname, "../app/_layout.tsx"), "utf8");
  assert.ok(layout.includes('router.push({ pathname: "/record/[id]", params: { id: draft.recordId } })'));
});

test("return-to-top control is centered between the two bottom tabs", () => {
  const screen = fs.readFileSync(path.join(__dirname, "../app/(tabs)/index.tsx"), "utf8");
  assert.match(screen, /backToTop:\s*\{[\s\S]*?left:\s*"50%"[\s\S]*?marginLeft:\s*-58/);
  assert.match(screen, /backToTop:\s*\{[\s\S]*?bottom:\s*insets\.bottom\s*\+\s*68/);
  assert.match(screen, /backToTop:\s*\{[\s\S]*?width:\s*116[\s\S]*?minHeight:\s*38/);
});
