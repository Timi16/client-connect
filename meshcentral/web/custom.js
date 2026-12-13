// MeshCentral loads this file on every page it serves. Only the desktop sharing page,
// which the dashboard shows in its viewer, should be changed.
if (/\/sharing$/.test(window.location.pathname)) {
  document.documentElement.classList.add('cc-viewer');

  // The viewer cancels mouse clicks on the screen, which can leave the keyboard with the
  // dashboard around it. Clicking the screen must always bring typing here.
  window.addEventListener('mousedown', function () { window.focus(); }, true);

  // Connect as soon as the page opens, so picking a machine in the dashboard is one click.
  // It deliberately does not reconnect by itself: the person at the remote computer can end
  // the session from the privacy bar, and that has to stick.
  window.addEventListener('load', function () {
    addUnlockButton();
    openChosenSession();
    if (typeof connectDesktop === 'function' && desktop == null) connectDesktop(null, 1);
  });

  // The dashboard (the cross-origin parent that embeds this viewer) can ask to hide the
  // OPERATOR'S OWN cursor over the remote screen. This only toggles a local CSS class in
  // the operator's browser: nothing is sent to the remote agent, and the remote computer's
  // cursor is untouched. Strict on both source and origin (see acceptCursorMessage in
  // app/src/lib/cursor.ts, which unit-tests this exact rule):
  //   - must be embedded, and the sender must be our embedding parent
  //   - origin must be a real http(s) origin (never an opaque "null" origin)
  //   - payload must be our own well-formed cursor message
  window.addEventListener('message', function (event) {
    if (window.parent === window || event.source !== window.parent) return;
    if (typeof event.origin !== 'string' || !/^https?:\/\/[^/]+$/.test(event.origin)) return;
    var msg = event.data;
    if (!msg || msg.source !== 'client-connect' || msg.type !== 'cursor' || typeof msg.hide !== 'boolean') return;
    document.documentElement.classList.toggle('cc-hide-cursor', msg.hide === true);
  });

  // Windows ignores clicks on its lock screen until it receives Ctrl+Alt+Del, which a browser
  // can never pass on from the keyboard. Give it its own button instead of a menu entry.
  function addUnlockButton() {
    var send = document.getElementById('DeskWD'), keys = document.getElementById('deskkeys');
    if (!send || !keys) return;
    var button = document.createElement('input');
    button.type = 'button';
    button.id = 'ccUnlock';
    button.value = 'Unlock (Ctrl+Alt+Del)';
    button.title = 'Use this when the computer is at the lock screen, then type its Windows password';
    button.onkeydown = button.onkeypress = function () { return false; };
    button.onclick = function () {
      var previous = keys.value;
      keys.value = '10';
      deskSendKeys();
      keys.value = previous;
      button.blur();
    };
    keys.parentNode.insertBefore(button, keys);
  }

  // The dashboard adds #tsid=N when somebody is signed in through Remote Desktop, and reopens the
  // viewer when that changes. Without it the viewer always shows the console, which on a hosted Windows server is an empty lock screen.
  function openChosenSession() {
    var chosen = /^#tsid=(\d+)$/.exec(window.location.hash);
    if (!chosen || typeof connectDesktop !== 'function') return;
    var connect = connectDesktop;
    connectDesktop = function (e, type, tsid, consent) {
      return connect(e, type, tsid == null ? Number(chosen[1]) : tsid, consent);
    };
  }
}
