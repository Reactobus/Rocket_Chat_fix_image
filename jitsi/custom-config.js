// --- rc-local: Rocket.Chat calls (Rocket_Chat_fix_image/docs/jitsi-calls.md, jitsi/custom-config.js) ---
// Rocket.Chat's Jitsi app always opens the room with #config.prejoinConfig.enabled=false.
// Jitsi treats that URL override as "start without media" (disableInitialGUM): mic and camera stay
// off until the user presses the button, whatever config.startWithAudioMuted says.
// The prejoin page is turned off here instead, and the key is dropped from the address before
// the app reads it, so the call starts with the mic state Rocket.Chat asked for.
// The camera always starts off (owner's choice). It is set in the address: a config default loses to
// the browser's saved Jitsi settings, the address value does not.
config.prejoinConfig.enabled = false;
(function () {
    try {
        var h = window.location.hash;
        if (!h || !window.history || !window.history.replaceState) {
            return;
        }
        var params = h.substring(1).split('&');
        var kept = params.filter(function (p) {
            return p.indexOf('config.prejoinConfig') !== 0 && p.indexOf('config.startWithVideoMuted=') !== 0;
        });
        kept.push('config.startWithVideoMuted=true');
        if (kept.join('&') !== params.join('&')) {
            window.history.replaceState(window.history.state, '',
                window.location.pathname + window.location.search + '#' + kept.join('&'));
        }
    } catch (e) { /* leave the address as is */ }
})();
