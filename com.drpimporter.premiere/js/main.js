(function () {
  "use strict";

  var req = window.require || (window.cep_node && window.cep_node.require);
  var dropzone = document.getElementById("dropzone");
  var fileInput = document.getElementById("fileInput");
  var pickerView = document.getElementById("pickerView");
  var pickerTitle = document.getElementById("pickerTitle");
  var pickerList = document.getElementById("pickerList");
  var pickerAll = document.getElementById("pickerAll");
  var pickerCancel = document.getElementById("pickerCancel");
  var statusBox = document.getElementById("statusBox");

  var pendingDrpPath = null;
  var pendingTimelines = [];

  function setStatus(type, message) {
    if (!message) {
      statusBox.classList.add("hidden");
      statusBox.textContent = "";
      return;
    }
    statusBox.className = "status " + (type || "");
    statusBox.textContent = message;
    statusBox.classList.remove("hidden");
  }

  function setBusy(busy) {
    dropzone.classList.toggle("busy", busy);
    pickerView.classList.toggle("busy", busy);
  }

  function showDropzone() {
    pendingDrpPath = null;
    pendingTimelines = [];
    pickerView.classList.add("hidden");
    dropzone.classList.remove("hidden");
  }

  if (!req) {
    setStatus("err", "Node.js is not available in the panel. Make sure the extension was installed correctly.");
    return;
  }

  var fs = req("fs");
  var path = req("path");
  var os = req("os");

  var extDir;
  if (window.__adobe_cep__) {
    extDir = decodeURIComponent(
      window.__adobe_cep__.getSystemPath("extension").replace(/^file:\/\//, "")
    );
    if (process.platform === "win32" && /^\/[A-Za-z]:/.test(extDir)) {
      extDir = extDir.slice(1);
    }
  } else {
    extDir = path.resolve(__dirname || ".");
  }

  var converter = req(path.join(extDir, "js", "drp_converter.js"));

  function evalScript(script) {
    return new Promise(function (resolve, reject) {
      if (!window.__adobe_cep__) {
        reject(new Error("The panel is not running inside Adobe Premiere Pro."));
        return;
      }
      window.__adobe_cep__.evalScript(script, function (res) {
        if (res === "EvalScript error.") {
          reject(new Error("ExtendScript error in Premiere Pro."));
          return;
        }
        resolve(res);
      });
    });
  }

  function ensureHostLoaded() {
    var jsxPath = path.join(extDir, "jsx", "host.jsx");
    return evalScript(
      'typeof DRP_importXmlAndOpen === "function" ? "ok" : $.evalFile(' +
        JSON.stringify(jsxPath) +
        ")"
    );
  }

  function resolveDrpFromPath(inputPath) {
    if (!inputPath || !fs.existsSync(inputPath)) {
      throw new Error("The file was not found on disk.");
    }
    var stat = fs.statSync(inputPath);
    if (stat.isDirectory()) {
      var entries = fs.readdirSync(inputPath);
      var drps = entries.filter(function (name) {
        return /\.drp$/i.test(name) && !name.startsWith("._");
      });
      if (drps.length === 0) {
        throw new Error("No .drp file was found in the dropped folder.");
      }
      return path.join(inputPath, drps[0]);
    }
    if (!/\.drp$/i.test(inputPath)) {
      throw new Error("Please drop a .drp file or a folder containing a .drp file.");
    }
    return inputPath;
  }

  function formatDuration(sec) {
    var total = Math.max(0, Math.round(sec));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var pad = function (n) {
      return n < 10 ? "0" + n : String(n);
    };
    return h > 0 ? h + ":" + pad(m) + ":" + pad(s) : m + ":" + pad(s);
  }

  function delay(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  async function importSingleTimeline(drpPath, sessionIndex, shouldOpen) {
    await ensureHostLoaded();

    var beforeIdsRes = JSON.parse(await evalScript("DRP_getSequenceIds()"));
    if (!beforeIdsRes.ok) {
      throw new Error(beforeIdsRes.error || "No project is open in Premiere Pro. Open a project and try again.");
    }
    var beforeIdsPipe = (beforeIdsRes.ids || []).join("|");
    var extraSearchDirs = [];
    if (beforeIdsRes.projectPath) {
      extraSearchDirs.push(path.dirname(beforeIdsRes.projectPath));
    }

    var result = converter.convertDrpToPremiereXml(drpPath, {
      sessionIndex: sessionIndex,
      extraSearchDirs: extraSearchDirs,
    });
    var stats = result.stats;

    var tmpDir = path.join(os.tmpdir(), "drp-importer-xml");
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    var safeTmp = stats.projectName.replace(/[\\/:*?"<>|]/g, "_");
    var xmlPath = path.join(
      tmpDir,
      safeTmp + "_" + sessionIndex + "_" + Date.now() + ".xml"
    );
    fs.writeFileSync(xmlPath, result.xml, "utf8");

    var importCall =
      "DRP_importXmlAndOpen(" +
      JSON.stringify(xmlPath) +
      ", " +
      JSON.stringify(stats.projectName) +
      ", " +
      (shouldOpen ? "true" : "false") +
      ")";

    var importRes = JSON.parse(await evalScript(importCall));
    if (!importRes.ok) {
      throw new Error(importRes.error || "Import into Premiere Pro failed.");
    }

    var opened = Boolean(importRes.opened);
    var seqName = importRes.sequenceName || stats.projectName;

    if (shouldOpen && !opened) {
      for (var attempt = 0; attempt < 4 && !opened; attempt++) {
        await delay(300);
        var retryCall =
          "DRP_tryOpenNewSequence(" +
          JSON.stringify(beforeIdsPipe) +
          ", " +
          JSON.stringify(stats.projectName) +
          ")";
        var retryRes = JSON.parse(await evalScript(retryCall));
        if (retryRes.opened) {
          opened = true;
          if (retryRes.sequenceName) seqName = retryRes.sequenceName;
        }
      }
    }

    return { stats: stats, seqName: seqName, opened: opened };
  }

  function showTimelinePicker(drpPath, timelines) {
    pendingDrpPath = drpPath;
    pendingTimelines = timelines;

    pickerTitle.textContent =
      "Found " + timelines.length + " timelines - which one do you want to import?";
    pickerList.innerHTML = "";

    timelines.forEach(function (tl) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "timeline-item";

      var top = document.createElement("div");
      top.className = "timeline-item-top";

      var nameEl = document.createElement("span");
      nameEl.className = "timeline-item-name";
      nameEl.textContent = "Timeline " + (tl.index + 1);

      var badgeEl = document.createElement("span");
      badgeEl.className = "timeline-item-badge";
      badgeEl.textContent = tl.takeTag
        ? "Files " + tl.takeTag
        : formatDuration(tl.durationSeconds);

      top.appendChild(nameEl);
      top.appendChild(badgeEl);

      var meta = document.createElement("div");
      meta.className = "timeline-item-meta";
      meta.textContent =
        tl.startTc +
        "  |  " +
        formatDuration(tl.durationSeconds) +
        "  |  " +
        tl.width +
        "x" +
        tl.height +
        " " +
        tl.fps +
        "p";

      btn.appendChild(top);
      btn.appendChild(meta);

      btn.addEventListener("click", function () {
        handlePickOne(tl.index);
      });

      pickerList.appendChild(btn);
    });

    dropzone.classList.add("hidden");
    pickerView.classList.remove("hidden");
    setStatus("", "");
  }

  async function handlePickOne(sessionIndex) {
    if (!pendingDrpPath) return;
    var drpPath = pendingDrpPath;
    setBusy(true);
    setStatus("", "Importing timeline " + (sessionIndex + 1) + "...");

    try {
      var res = await importSingleTimeline(drpPath, sessionIndex, true);
      showDropzone();
      if (res.stats.missingFiles.length > 0) {
        setStatus("warn", "Timeline opened (some video files are missing - relink is required).");
      } else {
        setStatus("", "");
      }
    } catch (err) {
      setStatus("err", err && err.message ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePickAll() {
    if (!pendingDrpPath || pendingTimelines.length === 0) return;
    var drpPath = pendingDrpPath;
    var count = pendingTimelines.length;
    setBusy(true);

    try {
      var anyMissing = false;
      for (var i = 0; i < count; i++) {
        setStatus("", "Importing timeline " + (i + 1) + " of " + count + "...");
        var res = await importSingleTimeline(drpPath, i, true);
        if (res.stats.missingFiles.length > 0) anyMissing = true;
      }
      showDropzone();
      if (anyMissing) {
        setStatus("warn", "Some video files are missing - relink is required.");
      } else {
        setStatus("", "");
      }
    } catch (err) {
      setStatus("err", err && err.message ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function processDroppedPath(rawPath) {
    setBusy(true);
    setStatus("", "Reading DRP file...");

    try {
      var drpPath = resolveDrpFromPath(rawPath);
      var timelines = converter.inspectDrpTimelines(drpPath);

      if (timelines.length > 1) {
        setBusy(false);
        showTimelinePicker(drpPath, timelines);
        return;
      }

      setStatus("", "Importing timeline...");
      var res = await importSingleTimeline(drpPath, 0, true);
      if (res.stats.missingFiles.length > 0) {
        setStatus("warn", "Timeline opened (some video files are missing - relink is required).");
      } else {
        setStatus("", "");
      }
    } catch (err) {
      setStatus("err", err && err.message ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  pickerCancel.addEventListener("click", function () {
    showDropzone();
    setStatus("", "");
  });

  pickerAll.addEventListener("click", handlePickAll);

  // Prevent Chromium from navigating away on file drop anywhere in the panel
  ["dragenter", "dragover", "dragleave", "drop"].forEach(function (evName) {
    window.addEventListener(evName, function (e) {
      e.preventDefault();
      e.stopPropagation();
    });
  });

  dropzone.addEventListener("dragenter", function () {
    dropzone.classList.add("dragover");
  });

  dropzone.addEventListener("dragover", function (e) {
    e.dataTransfer.dropEffect = "copy";
    dropzone.classList.add("dragover");
  });

  dropzone.addEventListener("dragleave", function (e) {
    if (!dropzone.contains(e.relatedTarget)) {
      dropzone.classList.remove("dragover");
    }
  });

  dropzone.addEventListener("drop", function (e) {
    dropzone.classList.remove("dragover");
    var files = e.dataTransfer && e.dataTransfer.files;
    if (!files || files.length === 0) {
      setStatus("err", "No file was received from the drop.");
      return;
    }
    var filePath = files[0].path;
    if (!filePath) {
      setStatus("err", "Could not read the file path. Click the area to choose a file.");
      return;
    }
    processDroppedPath(filePath);
  });

  function openFilePicker() {
    if (window.cep && window.cep.fs && window.cep.fs.showOpenDialogEx) {
      var res = window.cep.fs.showOpenDialogEx(
        false,
        false,
        "Choose a DRP file",
        "",
        ["drp"],
        "ATEM DRP File",
        false
      );
      if (res && res.err === 0 && res.data && res.data.length > 0) {
        processDroppedPath(res.data[0]);
      }
      return;
    }
    fileInput.value = "";
    fileInput.click();
  }

  dropzone.addEventListener("click", openFilePicker);
  dropzone.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openFilePicker();
    }
  });

  fileInput.addEventListener("change", function () {
    if (fileInput.files && fileInput.files.length > 0 && fileInput.files[0].path) {
      processDroppedPath(fileInput.files[0].path);
    }
  });
})();
