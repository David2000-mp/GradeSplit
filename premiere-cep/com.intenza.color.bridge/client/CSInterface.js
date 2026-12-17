/* Minimal standalone CSInterface wrapper for INTENZA Color CEP Extension */
function CSInterface() {}

CSInterface.prototype.evalScript = function (script, callback) {
  if (window.__adobe_cep__ && typeof window.__adobe_cep__.evalScript === 'function') {
    window.__adobe_cep__.evalScript(script, callback || function () {});
  } else if (callback) {
    callback('{"ok":false,"error":"CEP runtime no disponible"}');
  }
};
