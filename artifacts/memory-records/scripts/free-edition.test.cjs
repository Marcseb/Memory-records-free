const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const repo = path.resolve(root, "../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const removed = [
  "components/UnlockModal.tsx", "context/UnlockContext.tsx",
  "components/VoiceMemoRecorder.tsx", "components/VoiceMemoPlayer.tsx",
  "hooks/useInterview.ts", "hooks/useHistoricalEvents.ts", "hooks/useObsidian.ts",
  "utils/obsidianParser.ts", "constants/api.ts",
];
test("the app identity is fixed to the core production edition", () => {
  const old = process.env.APP_VARIANT;
  try {
    process.env.APP_VARIANT = "snapshot-test";
    const { expo } = require("../app.config.js");
    assert.equal(expo.android.package, "app.memoryrecords.free");
    assert.equal(expo.scheme, "memory-records-free");
    assert.equal(expo.extra.edition, "google-play-free");
    assert.equal(expo.extra.snapshotTestBuild, false);
  } finally {
    if (old === undefined) delete process.env.APP_VARIANT;
    else process.env.APP_VARIANT = old;
  }
});
test("excluded modules are absent, rather than merely disabled", () => {
  for (const p of removed) assert.equal(fs.existsSync(path.join(root, p)), false, p);
  assert.equal(fs.existsSync(path.join(repo, "artifacts/api-server")), false);
});
test("screens have no imports or controls for excluded modules", () => {
  for (const p of ["app/_layout.tsx", "app/new-record.tsx", "app/record/[id].tsx", "app/(tabs)/settings.tsx"]) {
    assert.doesNotMatch(read(p), /PRO_FEATURES_ENABLED|useUnlock|UnlockModal|VoiceMemo|useInterview|useHistoricalEvents|useObsidian|obsidianParser|\/api\/unlock/);
  }
});
test("JSON import validates records and accepts the core backup format", async () => {
  const sf = ts.createSourceFile("settings.tsx", read("app/(tabs)/settings.tsx"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  function visit(n) {
    if (ts.isVariableDeclaration(n) && n.name.getText(sf) === "processImportText") declaration = n;
    ts.forEachChild(n, visit);
  }
  visit(sf);
  assert.ok(declaration);
  const code = ts.transpileModule("const " + declaration.getText(sf), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  let imported;
  const fn = new Function("importRecords", "Platform", "Haptics", code + "; return processImportText;")(
    async (records, tags) => { imported = { records, tags }; }, { OS: "web" }, {});
  await assert.rejects(fn("not JSON"));
  await assert.rejects(fn('{"records": []}'), /No valid records/);
  assert.equal(await fn(JSON.stringify({ records: [{ id: "one", note: "A memory" }, null], tags: ["family", 2] })), 1);
  assert.equal(imported.records[0].note, "A memory");
  assert.deepEqual(imported.tags, ["family"]);
});
test("Help and documentation describe only available features", () => {
  assert.equal(read("app/help.tsx").trim(), 'export { default } from "@/components/CoreHelp";');
  for (const p of ["../../README.md", "README.md", "components/CoreHelp.tsx"]) {
    const text = read(p);
    assert.match(text, /portfolio-showcase-marcsebastienb\.replit\.app/);
    assert.match(text, /does not use cookies/);
    assert.doesNotMatch(text, /\b(?:premium|obsidian|paypal|voice memos?|AI interviewer|historical events)\b/i);
  }
  assert.match(read("components/CoreHelp.tsx"), /github\.com\/Marcseb\/Memory-records-free/);
  assert.match(read("components/CoreHelp.tsx"), /blob\/main\/PRIVACY_POLICY\.md/);
  assert.ok(fs.existsSync(path.join(repo, "PRIVACY_POLICY.md")));
});
test("the version card reads app configuration instead of a fixed release string", () => {
  assert.match(read("app/(tabs)/settings.tsx"), /Constants\.expoConfig\?\.version/);
  assert.doesNotMatch(read("app/(tabs)/settings.tsx"), />v1\.0</);
});
test("the recording dependency and native plugin are absent", () => {
  const pkg = JSON.parse(read("package.json"));
  const config = JSON.parse(read("app.json")).expo;
  assert.equal(pkg.dependencies["expo-audio"], undefined);
  assert.ok(!config.plugins.some((p) => (Array.isArray(p) ? p[0] : p) === "expo-audio"));
  assert.ok(config.android.blockedPermissions.includes("android.permission.RECORD_AUDIO"));
});

test("saving an edit preserves attachments and clears the draft only after a successful save", async () => {
  const vm = require("node:vm");
  const sf = ts.createSourceFile("detail.tsx", read("app/record/[id].tsx"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  function visit(n) {
    if (ts.isVariableDeclaration(n) && n.name.getText(sf) === "handleSaveEdit") declaration = n;
    ts.forEachChild(n, visit);
  }
  visit(sf);
  assert.ok(declaration);
  const code = ts.transpileModule("const " + declaration.getText(sf), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  for (const fail of [false, true]) {
    const calls = [];
    const scope = {
      record: { id: "one", note: "Original", tags: ["family"], imageUri: "photo.jpg", audioUri: "legacy.m4a" },
      editedNote: "Updated", editedYear: undefined, editedTags: ["family"], editedEmotion: "neutral",
      Platform: { OS: "web" }, Haptics: {}, Alert: { alert() {} },
      draftRef: { current: { recordId: "one" } },
      async updateRecord(id, updates) {
        calls.push("save");
        assert.equal(id, "one");
        assert.equal(updates.note, "Updated");
        for (const key of ["imageUri", "videoUri", "audioUri"]) assert.equal(key in updates, false);
        if (fail) throw new Error("Storage unavailable");
      },
      async clearEditDraft() { calls.push("clear"); },
      setIsEditing() {}, setEditedNote() {}, setEditedTags() {},
    };
    const fn = vm.runInNewContext(code + "; handleSaveEdit;", scope);
    if (fail) {
      await assert.rejects(fn(), /Storage unavailable/);
      assert.deepEqual(calls, ["save"]);
      assert.ok(scope.draftRef.current);
    } else {
      await fn();
      assert.deepEqual(calls, ["save", "clear"]);
      assert.equal(scope.draftRef.current, null);
    }
  }
});
