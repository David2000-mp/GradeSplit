(function () {
  var BRIDGE_URL = 'http://127.0.0.1:47891';
  var cs = new CSInterface();
  var lastLutCmd = null;
  var activeClip = null;

  var connPill = document.getElementById('connPill');
  var connText = document.getElementById('connText');
  var clipNameEl = document.getElementById('clipName');
  var clipPathEl = document.getElementById('clipPath');
  var statusLog = document.getElementById('statusLog');
  var btnSendClip = document.getElementById('btnSendClip');
  var btnApplyLast = document.getElementById('btnApplyLast');

  function setLog(msg, isErr) {
    statusLog.textContent = msg;
    statusLog.className = isErr ? 'log err' : 'log';
  }

  function setConnected(ok) {
    connPill.className = ok ? 'pill ok' : 'pill';
    connText.textContent = ok ? 'Conectado' : 'Abre INTENZA Color';
  }

  function escapeJsStr(s) {
    return String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  }

  function applyLutCommand(cmd) {
    if (!cmd || !cmd.lutPath) return;
    lastLutCmd = cmd;
    var slidersArg = cmd.lumetriSliders ? JSON.stringify(cmd.lumetriSliders) : '';
    var expr =
      "intenzaApplyLumetriLut('" +
      escapeJsStr(cmd.lutPath) +
      "','" +
      escapeJsStr(cmd.slot || 'creative') +
      "'," +
      Number(cmd.intensity || 100) +
      ",'" +
      escapeJsStr(slidersArg) +
      "')";
    cs.evalScript(expr, function (raw) {
      try {
        var res = JSON.parse(raw || '{}');
        if (res.ok) {
          setLog('Look aplicado a "' + (res.clipName || 'clip') + '" (' + (res.property || 'Lumetri') + ').', false);
        } else {
          setLog(res.error || 'No se pudo aplicar en Lumetri.', true);
        }
      } catch (e) {
        setLog('Respuesta inesperada de Premiere al aplicar LUT.', true);
      }
    });
  }

  function pushStateToIntenza(forcePull) {
    cs.evalScript('intenzaGetActiveClip()', function (raw) {
      var parsed = null;
      try {
        parsed = JSON.parse(raw || '{}');
      } catch (e) {
        parsed = null;
      }
      if (parsed && parsed.ok) {
        activeClip = parsed;
        if (parsed.clipName) {
          clipNameEl.textContent = parsed.clipName + ' (' + Number(parsed.playheadSec || 0).toFixed(1) + 's)';
          clipPathEl.textContent = parsed.clipFilePath || parsed.sequenceName || '';
        } else {
          clipNameEl.textContent = parsed.sequenceName || 'Sin clip bajo el cabezal';
          clipPathEl.textContent = parsed.projectName || '';
        }
      }

      fetch(BRIDGE_URL + '/premiere/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: parsed ? parsed.projectName : null,
          projectPath: parsed ? parsed.projectPath : null,
          sequenceName: parsed ? parsed.sequenceName : null,
          clipName: parsed ? parsed.clipName : null,
          clipFilePath: parsed ? parsed.clipFilePath : null,
          playheadSec: parsed ? Number(parsed.playheadSec || 0) : 0,
          forcePull: Boolean(forcePull),
        }),
      })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          setConnected(true);
          if (forcePull && parsed && parsed.clipFilePath) {
            setLog('Clip enviado a INTENZA Color: ' + parsed.clipName, false);
          }
          if (data && data.command && data.command.type === 'apply_lut') {
            applyLutCommand(data.command);
          }
        })
        .catch(function () {
          setConnected(false);
        });
    });
  }

  btnSendClip.addEventListener('click', function () {
    pushStateToIntenza(true);
  });

  btnApplyLast.addEventListener('click', function () {
    if (!lastLutCmd) {
      setLog('Envía primero un look desde INTENZA Color.', true);
      return;
    }
    applyLutCommand(lastLutCmd);
  });

  // Live heartbeat + command receiver every 1.4s
  pushStateToIntenza(false);
  setInterval(function () {
    pushStateToIntenza(false);
  }, 1400);
})();
