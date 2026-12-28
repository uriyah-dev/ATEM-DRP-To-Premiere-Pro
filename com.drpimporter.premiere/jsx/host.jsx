// Premiere Pro ExtendScript host for DRP Importer (ES3 compatible)

function _drpEscapeJson(str) {
    if (str === null || str === undefined) return "";
    return String(str)
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"')
        .replace(/\r/g, "\\r")
        .replace(/\n/g, "\\n")
        .replace(/\t/g, "\\t");
}

function _drpGetSequenceIdsMap() {
    var map = {};
    if (!app.project || !app.project.sequences) return map;
    var count = app.project.sequences.numSequences;
    for (var i = 0; i < count; i++) {
        try {
            var seq = app.project.sequences[i];
            if (seq && seq.sequenceID) {
                map[seq.sequenceID] = true;
            }
        } catch (e) {}
    }
    return map;
}

function _drpFindNewSequence(beforeMap, expectedName) {
    if (!app.project || !app.project.sequences) return null;
    var count = app.project.sequences.numSequences;
    var fallback = null;
    for (var i = count - 1; i >= 0; i--) {
        try {
            var seq = app.project.sequences[i];
            if (!seq || !seq.sequenceID) continue;
            if (!beforeMap[seq.sequenceID]) {
                if (expectedName && seq.name === expectedName) {
                    return seq;
                }
                if (!fallback) {
                    fallback = seq;
                }
            }
        } catch (e) {}
    }
    return fallback;
}

function DRP_getSequenceIds() {
    if (!app.project) {
        return '{"ok":false,"error":"No project is open in Premiere Pro. Open a project and try again."}';
    }
    var ids = [];
    if (app.project.sequences) {
        var count = app.project.sequences.numSequences;
        for (var i = 0; i < count; i++) {
            try {
                var seq = app.project.sequences[i];
                if (seq && seq.sequenceID) {
                    ids.push('"' + _drpEscapeJson(seq.sequenceID) + '"');
                }
            } catch (e) {}
        }
    }
    var projPath = "";
    try {
        if (app.project.path) projPath = String(app.project.path);
    } catch (e) {}
    return '{"ok":true,"projectPath":"' + _drpEscapeJson(projPath) + '","ids":[' + ids.join(",") + ']}';
}

function DRP_importXmlAndOpen(xmlPath, expectedName, shouldOpen) {
    try {
        if (!app.project) {
            return '{"ok":false,"error":"No project is open in Premiere Pro. Open a project and try again."}';
        }

        var beforeMap = _drpGetSequenceIdsMap();
        var targetBin = app.project.rootItem;

        var imported = app.project.importFiles([xmlPath], true, targetBin, false);
        if (!imported) {
            return '{"ok":false,"error":"Premiere Pro failed to import the XML file."}';
        }

        var newSeq = _drpFindNewSequence(beforeMap, expectedName);
        var opened = false;
        var seqName = "";
        var seqId = "";

        if (newSeq) {
            seqName = newSeq.name || "";
            seqId = newSeq.sequenceID || "";
            if (shouldOpen) {
                try {
                    app.project.openSequence(newSeq.sequenceID);
                    opened = true;
                } catch (openErr) {
                    opened = false;
                }
            }
        }

        return (
            '{"ok":true,' +
            '"opened":' + (opened ? "true" : "false") + ',' +
            '"sequenceName":"' + _drpEscapeJson(seqName) + '",' +
            '"sequenceId":"' + _drpEscapeJson(seqId) + '"}'
        );
    } catch (err) {
        return '{"ok":false,"error":"' + _drpEscapeJson(err && err.message ? err.message : String(err)) + '"}';
    }
}

function DRP_tryOpenNewSequence(beforeIdsPipe, expectedName) {
    try {
        if (!app.project || !app.project.sequences) {
            return '{"ok":false,"opened":false}';
        }
        var beforeMap = {};
        if (beforeIdsPipe) {
            var parts = beforeIdsPipe.split("|");
            for (var i = 0; i < parts.length; i++) {
                if (parts[i]) beforeMap[parts[i]] = true;
            }
        }
        var newSeq = _drpFindNewSequence(beforeMap, expectedName);
        if (!newSeq) {
            return '{"ok":true,"opened":false}';
        }
        app.project.openSequence(newSeq.sequenceID);
        return (
            '{"ok":true,"opened":true,' +
            '"sequenceName":"' + _drpEscapeJson(newSeq.name || "") + '",' +
            '"sequenceId":"' + _drpEscapeJson(newSeq.sequenceID || "") + '"}'
        );
    } catch (err) {
        return '{"ok":false,"opened":false,"error":"' + _drpEscapeJson(String(err)) + '"}';
    }
}
