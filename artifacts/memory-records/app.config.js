const base = require("./app.json").expo;
module.exports = { expo: { ...base, extra: { ...(base.extra ?? {}), edition: "google-play-free", snapshotTestBuild: false } } };
