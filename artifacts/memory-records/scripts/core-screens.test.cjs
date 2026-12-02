const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

// Execute the actual screen functions and event handlers. Native device adapters
// are mocked; these tests do not claim to verify a signed APK on Android.
function screenHarness(screen, { record, asset } = {}) {
  const slots = [];
  const saved = [];
  const updates = [];
  const alerts = [];
  const pickerCalls = [];
  let cursor = 0;
  let backs = 0;
  const element = (type, props, ...children) => ({
    type, props: { ...props, children },
  });
  const React = {
    createElement: element,
    Fragment: "Fragment",
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (next) => {
        slots[index] = typeof next === "function" ? next(slots[index]) : next;
      }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useEffect() {},
  };
  const native = Object.fromEntries([
    "View", "Text", "TextInput", "Pressable", "ScrollView", "Modal", "ActivityIndicator",
  ].map((name) => [name, name]));
  Object.assign(native, {
    Platform: { OS: "android" },
    StyleSheet: { create: (value) => value },
    Alert: { alert: (...args) => alerts.push(args) },
    Keyboard: { dismiss() {} },
    AppState: { addEventListener: () => ({ remove() {} }) },
  });
  const modules = {
    react: React,
    "react-native": native,
    "@expo/vector-icons": { Feather: "Feather", Ionicons: "Ionicons" },
    "expo-image": { Image: "Image" },
    "expo-router": {
      router: { back: () => backs++, canGoBack: () => true, replace() {}, push() {} },
      useLocalSearchParams: () => record ? { id: record.id } : {},
    },
    "expo-haptics": {
      selectionAsync: async () => {},
      notificationAsync: async () => {},
      NotificationFeedbackType: { Success: "Success" },
    },
    "expo-image-picker": {
      requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
      launchImageLibraryAsync: async (options) => {
        pickerCalls.push(options);
        return asset ? { canceled: false, assets: [asset] } : { canceled: true };
      },
    },
    "expo-location": {},
    "expo-sharing": {},
    "expo-file-system/legacy": {},
    "expo-video-thumbnails": { getThumbnailAsync: async () => ({ uri: "cache/thumb.jpg" }) },
    "react-native-view-shot": "ViewShot",
    "react-native-safe-area-context": {
      useSafeAreaInsets: () => ({ top: 24, bottom: 24, left: 0, right: 0 }),
    },
    "react-native-keyboard-controller": { KeyboardAwareScrollView: "KeyboardAwareScrollView" },
    "@react-native-async-storage/async-storage": {
      async getItem() { return null; }, async setItem() {}, async removeItem() {},
    },
    "@/context/RecordsContext": {
      useRecords: () => ({
        records: record ? [record] : [],
        knownTags: ["family"],
        addTag() {},
        async addRecord(value) { saved.push(value); },
        async updateRecord(id, value) { updates.push({ id, ...value }); },
        async deleteRecord() {},
      }),
    },
    "@/context/SettingsContext": { useSettings: () => ({ settings: { voiceLanguage: "en-US" } }) },
    "@/hooks/useColors": {
      useColors: () => ({ background: "#fff", foreground: "#111", primary: "#123456", accent: "#654321", radius: 14 }),
    },
    "@/utils/storage": {
      copyImageToAppStorage: async () => "owned/photo.jpg",
      copyVideoToAppStorage: async () => "owned/video.mp4",
      copyThumbnailToAppStorage: async () => "owned/thumb.jpg",
      async deleteAppVideo() {},
    },
    "@/utils/exif-gps": {
      readGpsFromGalleryAsset: async () => undefined,
      readGpsFromJpeg: async () => undefined,
      readGpsFromOriginalFile: async () => undefined,
    },
    "@/utils/editDraft": {
      async clearEditDraft() {}, async saveEditDraft() {}, readEditDraft: async () => null,
    },
    "@/constants/emotions": { getEmotion: () => ({ label: "Neutral", color: "#888" }) },
    "@/components/EmotionPicker": { EmotionPicker: "EmotionPicker" },
    "@/components/VideoPlayerModal": { VideoPlayerModal: "VideoPlayerModal" },
    "@/components/PhotoViewerModal": { PhotoViewerModal: "PhotoViewerModal" },
    "@/components/ShareCard": { ShareCard: "ShareCard", SHARE_CARD_HEIGHT: 800, SHARE_CARD_WIDTH: 600 },
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "app", screen), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React, esModuleInterop: true,
    },
  }).outputText;
  const moduleRef = { exports: {} };
  vm.runInNewContext(js, {
    exports: moduleRef.exports, module: moduleRef, console,
    setTimeout() {},
    require(name) {
      assert.ok(Object.hasOwn(modules, name), `Unexpected dependency: ${name}`);
      return modules[name];
    },
  });
  let tree;
  const render = () => {
    cursor = 0;
    tree = moduleRef.exports.default();
    return tree;
  };
  const nodes = () => {
    const found = [];
    function walk(value) {
      if (Array.isArray(value)) return value.forEach(walk);
      if (!value || typeof value !== "object") return;
      if (value.type === "Modal" && !value.props.visible) return;
      found.push(value);
      walk(value.props?.children);
    }
    walk(tree);
    return found;
  };
  function text(value) {
    if (Array.isArray(value)) return value.map(text).join("");
    if (!value || typeof value === "boolean") return "";
    return typeof value === "object" ? text(value.props?.children) : String(value);
  }
  const button = (label) => {
    const node = nodes().find((n) => n.type === "Pressable" && text(n) === label);
    assert.ok(node, `Missing button: ${label}`);
    return node;
  };
  const input = () => {
    const node = nodes().find((n) => n.type === "TextInput" && n.props.multiline);
    assert.ok(node, "Missing visible note editor");
    return node;
  };
  render();
  return { render, nodes, text: () => text(tree), button, input, saved, updates, alerts, pickerCalls, backs: () => backs };
}

test("new-memory screen displays Photo, Video, and Note choices before editing", () => {
  const ui = screenHarness("new-record.tsx");
  for (const label of ["PhotoPick from gallery\n+ add a note", "VideoPick a clip\n+ add a note", "NoteText or voice\nwithout media"]) {
    assert.equal(typeof ui.button(label).props.onPress, "function");
  }
  assert.ok(!ui.nodes().some((n) => n.type === "TextInput"));
});

test("Note opens the editor and saves the entered text", async () => {
  const ui = screenHarness("new-record.tsx");
  await ui.button("NoteText or voice\nwithout media").props.onPress();
  ui.render();
  ui.input().props.onChangeText("A new memory");
  ui.render();
  await ui.button("Save").props.onPress();
  assert.equal(ui.saved.length, 1);
  assert.equal(ui.saved[0].note, "A new memory");
  assert.equal(ui.saved[0].imageUri, undefined);
  assert.equal(ui.saved[0].videoUri, undefined);
  assert.equal(ui.backs(), 1);
});

for (const media of ["Photo", "Video"]) {
  test(`${media} selection opens the editor and preserves its attachment on Save`, async () => {
    const ui = screenHarness("new-record.tsx", {
      asset: { uri: "cache/picked", fileName: media === "Photo" ? "photo.jpg" : "video.mp4" },
    });
    const label = media === "Photo" ? "PhotoPick from gallery\n+ add a note" : "VideoPick a clip\n+ add a note";
    await ui.button(label).props.onPress();
    ui.render();
    assert.equal(ui.pickerCalls[0].mediaTypes[0], media === "Photo" ? "images" : "videos");
    ui.input().props.onChangeText("With media");
    ui.render();
    await ui.button("Save").props.onPress();
    assert.equal(ui.saved[0].note, "With media");
    assert.equal(ui.saved[0][media === "Photo" ? "imageUri" : "videoUri"], media === "Photo" ? "owned/photo.jpg" : "owned/video.mp4");
  });

  test(`cancelled ${media} selection keeps the three choices visible`, async () => {
    const ui = screenHarness("new-record.tsx");
    await ui.button(media === "Photo" ? "PhotoPick from gallery\n+ add a note" : "VideoPick a clip\n+ add a note").props.onPress();
    ui.render();
    ui.button("NoteText or voice\nwithout media");
    assert.equal(ui.saved.length, 0);
  });
}

test("an empty note is rejected without saving", async () => {
  const ui = screenHarness("new-record.tsx");
  ui.button("NoteText or voice\nwithout media").props.onPress();
  ui.render();
  await ui.button("Save").props.onPress();
  assert.equal(ui.saved.length, 0);
  assert.equal(ui.alerts.at(-1)[0], "No Note");
});

test("saved notes show their text and open a working edit form", async () => {
  const ui = screenHarness("record/[id].tsx", {
    record: { id: "one", note: "Original memory", date: "2026-11-19", tags: [], createdAt: 1 },
  });
  assert.match(ui.text(), /Original memory/);
  ui.button("Edit").props.onPress();
  ui.render();
  assert.equal(ui.input().props.value, "Original memory");
  ui.input().props.onChangeText("Edited memory");
  ui.render();
  // The screen has both a header and inline Save button.
  await ui.button("Save").props.onPress();
  assert.equal(ui.updates[0].id, "one");
  assert.equal(ui.updates[0].note, "Edited memory");
});
