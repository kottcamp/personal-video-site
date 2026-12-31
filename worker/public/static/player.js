// Starts the player: Safari's own HLS on Apple browsers, hls.js everywhere else.
// Chrome also claims native HLS, but several players on one page can get stuck with it.
(function () {
  var v = document.getElementById('player');
  if (!v) return;
  var src = v.dataset.src;
  var hlsJs = window.Hls && Hls.isSupported();
  var native = v.canPlayType('application/vnd.apple.mpegurl');
  var apple = /^Apple/.test(navigator.vendor || '');
  if (native && (apple || !hlsJs)) {
    v.src = src;
  } else if (hlsJs) {
    // Fetch just the first piece up front (Chrome shows a spinner with nothing loaded),
    // and buffer properly once someone presses play.
    var hls = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 1, maxMaxBufferLength: 1 });
    hls.loadSource(src);
    hls.attachMedia(v);
    v.addEventListener('play', function () { hls.config.maxBufferLength = 30; hls.config.maxMaxBufferLength = 60; }, { once: true });
    hls.on(Hls.Events.ERROR, function (_, data) {
      if (data.fatal && data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
      else if (data.fatal && data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
    });
    window.hls = hls;
  } else {
    v.outerHTML = '<p class="error">This browser cannot play the video.</p>';
  }
})();
