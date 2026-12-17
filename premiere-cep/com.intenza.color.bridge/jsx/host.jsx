/* INTENZA Color — Adobe Premiere Pro ExtendScript Host (CEP) */

function _intenzaEscape(s) {
  return String(s || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

function _intenzaFindTargetClip(seq) {
  if (!seq || !seq.videoTracks) return null;
  var playhead = 0;
  try {
    var pos = seq.getPlayerPosition();
    if (pos && typeof pos.seconds === 'number') playhead = pos.seconds;
  } catch (e) {}

  // 1. Prefer explicitly selected video clip on top-most track
  for (var t = seq.videoTracks.numTracks - 1; t >= 0; t--) {
    var tr = seq.videoTracks[t];
    if (!tr || !tr.clips) continue;
    for (var i = 0; i < tr.clips.numItems; i++) {
      var c = tr.clips[i];
      if (c && c.isSelected && c.isSelected()) {
        return { clip: c, trackIndex: t, clipIndex: i, playheadSec: playhead };
      }
    }
  }

  // 2. Fallback: top-most video clip directly under playhead
  for (var t2 = seq.videoTracks.numTracks - 1; t2 >= 0; t2--) {
    var tr2 = seq.videoTracks[t2];
    if (!tr2 || !tr2.clips) continue;
    for (var j = 0; j < tr2.clips.numItems; j++) {
      var c2 = tr2.clips[j];
      if (!c2 || !c2.start || !c2.end) continue;
      if (playhead >= c2.start.seconds && playhead <= c2.end.seconds) {
        return { clip: c2, trackIndex: t2, clipIndex: j, playheadSec: playhead };
      }
    }
  }
  return null;
}

function intenzaGetActiveClip() {
  try {
    if (!app || !app.project) {
      return '{"ok":false,"error":"Sin proyecto abierto"}';
    }
    var projName = app.project.name || '';
    var projPath = app.project.path || '';
    var seq = app.project.activeSequence;
    if (!seq) {
      return '{"ok":true,"projectName":"' + _intenzaEscape(projName) + '","projectPath":"' + _intenzaEscape(projPath) + '","sequenceName":"","clipName":"","clipFilePath":"","playheadSec":0}';
    }
    var seqName = seq.name || '';
    var found = _intenzaFindTargetClip(seq);
    if (!found || !found.clip) {
      var phOnly = 0;
      try { phOnly = seq.getPlayerPosition().seconds || 0; } catch (e) {}
      return '{"ok":true,"projectName":"' + _intenzaEscape(projName) + '","projectPath":"' + _intenzaEscape(projPath) + '","sequenceName":"' + _intenzaEscape(seqName) + '","clipName":"","clipFilePath":"","playheadSec":' + phOnly.toFixed(3) + '}';
    }
    var clip = found.clip;
    var clipName = clip.name || '';
    var mediaPath = '';
    try {
      if (clip.projectItem && clip.projectItem.getMediaPath) {
        mediaPath = clip.projectItem.getMediaPath() || '';
      }
    } catch (e) {}

    // Convert timeline playhead into source-media seconds (inPoint + offset inside clip)
    var sourceSec = 0;
    try {
      var inSec = clip.inPoint ? clip.inPoint.seconds : 0;
      var offsetSec = Math.max(0, found.playheadSec - (clip.start ? clip.start.seconds : 0));
      sourceSec = inSec + offsetSec;
    } catch (e) {
      sourceSec = found.playheadSec || 0;
    }

    return (
      '{"ok":true,' +
      '"projectName":"' + _intenzaEscape(projName) + '",' +
      '"projectPath":"' + _intenzaEscape(projPath) + '",' +
      '"sequenceName":"' + _intenzaEscape(seqName) + '",' +
      '"clipName":"' + _intenzaEscape(clipName) + '",' +
      '"clipFilePath":"' + _intenzaEscape(mediaPath) + '",' +
      '"playheadSec":' + sourceSec.toFixed(3) +
      '}'
    );
  } catch (err) {
    return '{"ok":false,"error":"' + _intenzaEscape(err.toString()) + '"}';
  }
}

function _intenzaFindLumetriComponent(clip) {
  if (!clip || !clip.components) return null;
  for (var i = 0; i < clip.components.numItems; i++) {
    var comp = clip.components[i];
    if (!comp) continue;
    var mn = String(comp.matchName || '');
    var dn = String(comp.displayName || '');
    if (mn.indexOf('Lumetri') >= 0 || dn.indexOf('Lumetri') >= 0) {
      return comp;
    }
  }
  return null;
}

function intenzaApplyLumetriLut(lutPath, lutSlot, intensityVal, slidersJson) {
  try {
    var seq = app && app.project ? app.project.activeSequence : null;
    if (!seq) return '{"ok":false,"error":"Abre una secuencia en Premiere Pro."}';
    var found = _intenzaFindTargetClip(seq);
    if (!found || !found.clip) return '{"ok":false,"error":"Selecciona un clip o sitúa el cabezal sobre un clip de video."}';

    var clip = found.clip;
    var lumetri = _intenzaFindLumetriComponent(clip);

    // If Lumetri Color isn't on the clip yet, add it automatically via QE DOM
    if (!lumetri) {
      try {
        app.enableQE();
        var qeSeq = qe.project.getActiveSequence();
        var qeTrack = qeSeq.getVideoTrackAt(found.trackIndex);
        // Match QE clip by name & start ticks
        var lumFx = qe.project.getVideoEffectByName('Lumetri Color') || qe.project.getVideoEffectByName('Color de Lumetri');
        if (lumFx && qeTrack) {
          for (var qi = 0; qi < qeTrack.numItems; qi++) {
            var qItem = qeTrack.getItemAt(qi);
            if (!qItem || qItem.type === 'Empty') continue;
            if (qItem.name === clip.name) {
              qItem.addVideoEffect(lumFx);
              break;
            }
          }
          lumetri = _intenzaFindLumetriComponent(clip);
        }
      } catch (qeErr) {}
    }

    if (!lumetri) {
      return '{"ok":false,"error":"Agrega el efecto Color de Lumetri al clip y pulsa de nuevo."}';
    }

    var sliders = null;
    if (slidersJson && String(slidersJson).length > 2) {
      try {
        sliders = eval('(' + String(slidersJson) + ')');
      } catch (parseErr) {
        sliders = null;
      }
    }

    var isTech = String(lutSlot || 'creative') === 'technical';
    var appliedProp = '';
    var intensityApplied = false;
    var slidersApplied = 0;

    for (var p = 0; p < lumetri.properties.numItems; p++) {
      var prop = lumetri.properties[p];
      if (!prop) continue;
      var dn = String(prop.displayName || '').toLowerCase();
      var mn = String(prop.matchName || '').toLowerCase();

      if (!appliedProp) {
        var matchCreative = !isTech && (dn === 'look' || dn === 'aspecto' || mn.indexOf('look') >= 0 || (mn.indexOf('creative') >= 0 && dn.indexOf('lut') >= 0));
        var matchTech = isTech && (dn.indexOf('input lut') >= 0 || dn.indexOf('lut de entrada') >= 0 || mn.indexOf('inputlut') >= 0);
        if (matchCreative || matchTech) {
          try {
            prop.setValue(String(lutPath), true);
            appliedProp = prop.displayName || 'LUT';
          } catch (setErr) {}
        }
      }

      if (!intensityApplied && typeof intensityVal === 'number' && !isTech) {
        if (dn === 'intensity' || dn === 'intensidad') {
          try {
            prop.setValue(Number(intensityVal), true);
            intensityApplied = true;
          } catch (intErr) {}
        }
      }

      // Optional editable Lumetri Basic Correction sliders (English & Spanish UI match)
      if (sliders) {
        try {
          if (typeof sliders.exposure === 'number' && (dn === 'exposure' || dn === 'exposición')) {
            prop.setValue(sliders.exposure, true); slidersApplied++;
          } else if (typeof sliders.contrast === 'number' && (dn === 'contrast' || dn === 'contraste')) {
            prop.setValue(sliders.contrast, true); slidersApplied++;
          } else if (typeof sliders.highlights === 'number' && (dn === 'highlights' || dn === 'resaltados' || dn === 'altas luces')) {
            prop.setValue(sliders.highlights, true); slidersApplied++;
          } else if (typeof sliders.shadows === 'number' && (dn === 'shadows' || dn === 'sombras')) {
            prop.setValue(sliders.shadows, true); slidersApplied++;
          } else if (typeof sliders.temperature === 'number' && (dn === 'temperature' || dn === 'temperatura')) {
            prop.setValue(sliders.temperature, true); slidersApplied++;
          } else if (typeof sliders.tint === 'number' && (dn === 'tint' || dn === 'matiz')) {
            prop.setValue(sliders.tint, true); slidersApplied++;
          } else if (typeof sliders.saturation === 'number' && (dn === 'saturation' || dn === 'saturación')) {
            prop.setValue(sliders.saturation, true); slidersApplied++;
          }
        } catch (slErr) {}
      }
    }

    if (!appliedProp && slidersApplied === 0) {
      return '{"ok":false,"error":"Lumetri está activo en el clip, pero Premiere bloqueó el parámetro Look por API. Pega (Ctrl+V) la ruta en Lumetri → Examinar."}';
    }

    return '{"ok":true,"clipName":"' + _intenzaEscape(clip.name) + '","property":"' + _intenzaEscape(appliedProp || 'Sliders') + '","slidersApplied":' + slidersApplied + '}';
  } catch (err) {
    return '{"ok":false,"error":"' + _intenzaEscape(err.toString()) + '"}';
  }
}
