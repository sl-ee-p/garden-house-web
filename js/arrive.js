/* Techs Garden House — configurator: the visitor may be coming through the door of the
   3D model on the home page (js/signature.js). Then this page starts in the same plain
   light that covered the last one. Not deferred: it has to run before the first paint. */
(function () {
  'use strict';
  try {
    var note = JSON.parse(sessionStorage.getItem('gh-arrive'));
    sessionStorage.removeItem('gh-arrive');
    if (!note || Date.now() - note.at > 60000) return;
    window.GH_ARRIVE = note;
    document.documentElement.classList.add('arriving');
    // the 3D viewer is the longest wait behind the light: start on it before the page is read
    import('./viewer3d.js?v=6').catch(function () { /* js/main.js deals with it */ });
  } catch (e) { /* no storage: the page opens as usual */ }
})();
