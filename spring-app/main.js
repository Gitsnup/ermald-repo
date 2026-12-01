// Ermald — a green .sapp store for Spring.
// Community repo: anyone can upload, anyone can download.

var DEFAULT_REPO = "https://stellarman.zo.space/api/ermald";
var DEFAULT_HOST = DEFAULT_REPO.replace("https://", "");
var PALE = "#eafbe7";
var GREEN = "#0e8a3a";

var CATALOG = [];
var SAVED = [];

function repo() {
  var r = storage.get("repo");
  return (typeof r === "string" && r.indexOf("https://") === 0) ? r : DEFAULT_REPO;
}

function setRepo(url) {
  url = (url || "").replace(/\s+/g, "").replace(/\/+$/, "");
  if (url.indexOf("https://") !== 0 || url.indexOf(".") < 8) return false;
  storage.set("repo", url);
  loadCatalog();
  return true;
}

function askRepo(done) {
  UIAlertView.show({
    title: "Ermald repo",
    message: "Where should Ermald look for packages? Any https address on "
           + "zo.space or zo.computer running the Ermald server works — "
           + "that's what Ermald's network permissions cover.",
    field: "https://…/api/ermald",
    buttons: ["Save"],
  }, function (index, text) {
    if (text && setRepo(text)) { if (done) done(true); return; }
    UIAlertView.show({ title: "Ermald", message: "Keeping " + repo() + ".", buttons: ["OK"] });
    if (done) done(false);
  });
}

function statusLine(app) {
  return (app.genre ? app.genre + " — " : "") + "v" + app.version + " (" + app.build + ")";
}

function shortDesc(app) {
  var d = (app.description || "").replace(/\s+/g, " ");
  return d.length > 90 ? d.slice(0, 87) + "…" : d;
}

function savedPath(app) { return "apps/" + app.id + ".sapp"; }

// All files.* calls are guarded: a missing folder throws in Spring, and a
// throw at startup kills the app before the first screen draws.
function listSaved() {
  try {
    if (!files.exists("apps/")) return [];
    return files.list("apps/").filter(function (n) { return n.slice(-5) === ".sapp"; });
  } catch (e) { return []; }
}

// ---------- Install ----------
//
// The repo's catalog says which packages carry an icon.png. Rows use a
// small copy (30 points); the detail screen the full-size one. Downloads
// queue one at a time; when one lands, a callback hands it to whatever
// was waiting and Spring redraws the rows that changed.
var ICON_STATE = {};
var ICON_ONLAND = {};
var iconQueue = [];
var iconBusy = false;

function iconKey(app, small) { return app.id + (small ? "-s" : ""); }
function iconPath(app, small) { return "icons/" + app.id + (small ? "-s" : "") + ".png"; }

function rowIcon(app) {
  if (!app.hasIcon) return null;
  try {
    if (files.exists(iconPath(app, true))) return "files/" + iconPath(app, true);
  } catch (e) {}
  queueIcon(app, true);
  return null;
}

function queueIcon(app, small) {
  var key = iconKey(app, small);
  if (ICON_STATE[key]) return;
  ICON_STATE[key] = true;
  iconQueue.push({ app: app, small: small, key: key });
  pumpIcons();
}

function pumpIcons() {
  if (iconBusy || !iconQueue.length) return;
  iconBusy = true;
  var job = iconQueue.shift();
  try { files.mkdir("icons/"); } catch (e) {}
  var landed = function (path, error) {
    iconBusy = false;
    if (!error) {
      var cb = ICON_ONLAND[job.key];
      if (cb) { delete ICON_ONLAND[job.key]; cb(); }
      rebuildInstall();
    }
    pumpIcons();
  };
  try {
    files.download(repo() + "/app/" + job.app.file + "?file=icon" + (job.small ? "&px=60" : ""),
      iconPath(job.app, job.small), landed);
  } catch (e) { iconBusy = false; pumpIcons(); }
}

var install = new UITableViewController({
  title: "Ermald",
  style: "grouped",
  rowHeight: 56,
  sections: [{ header: "Fetching the repo…", rows: [{ title: " ", selectable: false }] }],
  didSelect: function (s, r) {
    var app = CATALOG[r];
    if (app) pushDetail(installNav, app);
  },
});
install.rightButton = new UIBarButtonItem({ title: "Refresh", onTap: function () { loadCatalog(); } });

function offlineRow(why) {
  install.sections = [{ header: "Offline", footer: why,
    rows: [{ title: "Couldn't reach the repo", selectable: false }] }];
}

function rebuildInstall() {
  CATALOG.sort(function (a, b) {
    return (a.name || "").toLowerCase() < (b.name || "").toLowerCase() ? -1 : 1;
  });
  if (!CATALOG.length) {
    install.sections = [{ header: "Ermald", footer: "Repo is empty — be the first to upload.",
      rows: [{ title: "No packages", selectable: false }] }];
    return;
  }
  install.sections = [{
    header: "All packages (" + CATALOG.length + ")",
    footer: "Repo: " + repo().replace("https://", ""),
    rows: CATALOG.map(function (a) {
      var row = { title: a.name || a.file, detail: "v" + a.version, subtitle: shortDesc(a) };
      var icon = rowIcon(a);
      if (icon) row.image = icon;
      return row;
    }),
  }];
}

function loadCatalog() {
  ICON_STATE = {};
  iconQueue = [];
  install.sections = [{ header: "Fetching the repo…", rows: [{ title: " ", selectable: false }] }];
  fetch(repo() + "/catalog").then(function (r) {
    if (!r.ok) { offlineRow("The server said " + r.status + "."); return; }
    r.json().then(function (j) {
      CATALOG = (j && j.apps) || [];
      rebuildInstall();
    }, function () { offlineRow("The catalog wasn't valid JSON."); });
  }, function (e) { offlineRow(String(e)); });
}

// ---------- Detail ----------
//
// This screen lives inside the tab bar (and under the nav bar), so its frames
// are laid out for the 480-point content height (480 − 44 nav − 49 tab = 387)
// and stretch with autoresizingMask when tallScreen makes the screen taller.

function pushDetail(nav, app) {
  var iconFile = "";
  if (app.hasIcon) {
    try { if (files.exists(iconPath(app, false))) iconFile = "files/" + iconPath(app, false); } catch (e) {}
  }
  var icon = new UIImageView({ frame: [15, 12, 57, 57], image: iconFile });
  if (app.hasIcon && !iconFile) {
    ICON_ONLAND[iconKey(app, false)] = function () {
      icon.image = "files/" + iconPath(app, false);
    };
    queueIcon(app, false);
  }
  var name = new UILabel({
    frame: [85, 14, 220, 24], text: app.name || app.file, bold: true, size: 19,
  });
  var meta = new UILabel({
    frame: [85, 40, 220, 15], text: statusLine(app), size: 12, color: GREEN,
  });
  var desc = new UITextView({
    frame: [15, 80, 290, 176], text: app.description || "No description.",
    editable: false, size: 13, background: PALE,
    autoresizingMask: UIViewAutoresizing.FlexibleHeight,
  });
  var status = new UILabel({
    frame: [15, 266, 290, 15], size: 11, color: GREEN, align: "center", text: "",
    autoresizingMask: UIViewAutoresizing.FlexibleTopMargin,
  });
  var get = new UIButton({
    frame: [15, 286, 290, 37], title: "Get — opens Safari",
    autoresizingMask: UIViewAutoresizing.FlexibleTopMargin,
    onTap: function () {
      // UIApplication.openURL hands the .sapp's https link to Spring's
      // Safari (Spring asks first). Safari downloads the file; installing
      // happens from there, like opening an APK.
      UIApplication.openURL(repo() + "/app/" + app.file);
    },
  });
  var keep = new UIButton({
    frame: [15, 331, 290, 37], title: "Save in Ermald's folder",
    autoresizingMask: UIViewAutoresizing.FlexibleTopMargin,
    onTap: function () { keepLocally(app, keep, status); },
  });
  if (files.exists(savedPath(app))) {
    keep.title = "Saved — save again";
    status.text = "You have this one in Ermald's folder.";
  }
  var vc = new UIViewController({
    title: app.name || app.file, background: PALE,
    views: [icon, name, meta, desc, status, get, keep],
  });
  nav.push(vc);
}

function keepLocally(app, button, status) {
  button.enabled = false;
  status.text = "Downloading " + (app.name || app.file) + "…";
  files.download(repo() + "/app/" + app.file, savedPath(app), function (path, error) {
    button.enabled = true;
    if (error) {
      status.text = "Download failed.";
      UIAlertView.show({ title: "Download failed", message: String(error), buttons: ["OK"] });
      return;
    }
    button.title = "Saved — save again";
    status.text = "Saved in Ermald's folder.";
    UIAlertView.show({
      title: "Saved",
      message: "It's in Ermald's folder — the Library tab can upload or delete it. "
             + "To install, put the file in Spring's sapps-inbox.",
      buttons: ["OK"],
    });
    rebuildLibrary();
  });
}

// ---------- Library ----------

var library = new UITableViewController({
  title: "Library",
  style: "grouped",
  sections: [{ header: "Ermald Library", rows: [{ title: "Nothing yet", selectable: false }] }],
  didSelect: function (s, r) {
    var f = SAVED[r];
    if (f) askAbout(f);
  },
});

function importFromPhone() {
  files.import({ types: ["*/*"], multiple: true, to: "apps/" }, function (paths, error) {
    if (error) {
      UIAlertView.show({ title: "Import failed", message: String(error), buttons: ["OK"] });
      return;
    }
    if (!paths || !paths.length) return;   // the picker was closed
    var n = 0;
    paths.forEach(function (p) { if (p.slice(-5) === ".sapp") n += 1; });
    UIAlertView.show({
      title: "Library",
      message: n
        ? "Added " + n + " package" + (n === 1 ? "" : "s") + " to the library."
        : "Nothing added — only .sapp files show up here.",
      buttons: ["OK"],
    });
    rebuildLibrary();
  });
}

function rebuildLibrary() {
  SAVED = listSaved();
  if (!SAVED.length) {
    library.sections = [
      { rows: [{ title: "Import from the phone…", onSelect: importFromPhone }] },
      { header: "Ermald Library",
        rows: [{ title: "Nothing yet", selectable: false }] },
    ];
    return;
  }
  var rows = [];
  SAVED.forEach(function (n) {
    var kb = "";
    try {
      var st = files.stat("apps/" + n);
      if (st && !st.isFolder) kb = Math.ceil(st.size / 1024) + " KB";
    } catch (e) { kb = ""; }
    rows.push({ title: n, detail: kb });
  });
  library.sections = [
    { rows: [{ title: "Import from the phone…", onSelect: importFromPhone }] },
    {
      header: "In the library (" + SAVED.length + ")",
      footer: "Tap one to upload it to the repo or delete it.",
      rows: rows,
    },
  ];
}

function askAbout(name) {
  UIActionSheet.show({
    title: name,
    buttons: ["Upload to the repo"],
    destructive: "Delete",
    cancel: "Cancel",
  }, function (index, title) {
    // 0 = destructive, then buttons, then cancel
    if (index === 0) {
      try { files.remove("apps/" + name); } catch (e) {}
      rebuildLibrary();
    } else if (index === 1) {
      uploadOne(name);
    }
  });
}

// Spring's fetch only sends text, so packages travel as JSON with the
// package's bytes base64-encoded. The repo servers accept that (and a raw
// binary body too, for curl).
function uploadOne(name) {
  var data;
  try { data = files.readBase64("apps/" + name); }
  catch (e) { UIAlertView.show({ title: "Can't read that file", message: String(e), buttons: ["OK"] }); return; }
  fetch(repo() + "/upload?name=" + encodeURIComponent(name), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: name, data: data }),
  }).then(function (r) {
    r.json().then(function (j) {
      var ok = j && j.ok;
      UIAlertView.show({
        title: ok ? "Ermald" : "Upload failed",
        message: ok ? ("Uploaded as " + (j.stored || name) + ".")
                    : ("The repo said: " + ((j && j.error) || ("HTTP " + r.status))),
        buttons: ["OK"],
      });
      if (ok) loadCatalog();
    }, function () {});
  }, function (e) {
    UIAlertView.show({ title: "Upload failed", message: String(e), buttons: ["OK"] });
  });
}

// ---------- About ----------

function aboutSections() {
  // Grouped-table footers don't wrap on Spring, so every footer and detail
  // here is kept short enough for one line.
  return [
    { header: "Ermald",
      footer: "A community store for .sapp packages.",
      rows: [{ title: "Version", detail: "1.4 (6)", selectable: false }] },
    { header: "Careful",
      footer: "A .sapp is unchecked code from strangers.",
      rows: [{ title: "Install at your own risk", selectable: false }] },
    { header: "Getting packages",
      footer: "Install the download like an APK, or sapps-inbox.",
      rows: [
        { title: "Get", detail: "opens in Safari", selectable: false },
        { title: "Save", detail: "keeps a local copy", selectable: false },
      ] },
    { header: "Repo",
      footer: "https only, on zo.space and zo.computer.",
      rows: [
        { title: "Current repo", subtitle: repo(), selectable: false },
        { title: "Change repo…", onSelect: function () { askRepo(refreshAbout); } },
        { title: "Reset to the default repo", subtitle: DEFAULT_HOST,
          onSelect: function () { setRepo(DEFAULT_REPO); refreshAbout(); } },
      ] },
  ];
}

var about = new UITableViewController({
  title: "About",
  style: "grouped",
  sections: aboutSections(),
});

function refreshAbout() { about.sections = aboutSections(); }

// ---------- Run ----------

var installNav = new UINavigationController(install);
var libraryNav = new UINavigationController(library);
var aboutNav = new UINavigationController(about);
installNav.tabTitle = "Install";
installNav.tabIcon = "assets/tab_install.png";
libraryNav.tabTitle = "Library";
libraryNav.tabIcon = "assets/tab_library.png";
aboutNav.tabTitle = "About";
aboutNav.tabIcon = "assets/tab_info.png";

var tabs = new UITabBarController([installNav, libraryNav, aboutNav], { selectedIndex: 0 });

UIApplication.run(tabs);

if (!storage.get("repo")) storage.set("repo", DEFAULT_REPO);
loadCatalog();
rebuildLibrary();
