-- mod_muc_auto_end_alone.lua
-- Ends a conference as soon as only one real participant is left in it,
-- provided the room has had at least two real participants (1:1 call: the other side hung up).
-- The caller waiting alone for the callee is not affected: the room never reached two participants yet.
-- System occupants (jicofo focus, jibri/jigasi) are not counted.
--
-- Enable: copy to ${CONFIG}/prosody/prosody-plugins-custom/, add "muc_auto_end_alone" to XMPP_MUC_MODULES.

local jid = require "util.jid";
local is_healthcheck_room = module:require "util".is_healthcheck_room;

local ignored_domains = module:get_option_set("auto_end_alone_ignored_domains", {
    "auth.meet.jitsi";   -- jicofo focus
    "hidden.meet.jitsi"; -- jibri recorder, jigasi transcriber
});
local reason = module:get_option_string("auto_end_alone_reason", "The other participant left the call");

local function is_real(occupant)
    return occupant ~= nil and not ignored_domains:contains(jid.host(occupant.bare_jid));
end

local function count_real(room, except_nick)
    local n = 0;
    for nick, occupant in room:each_occupant() do
        if nick ~= except_nick and is_real(occupant) then
            n = n + 1;
        end
    end
    return n;
end

module:hook("muc-occupant-joined", function(event)
    local room = event.room;
    if is_healthcheck_room(room.jid) then return; end
    local n = count_real(room, nil);
    if n > (room._auto_end_alone_max or 0) then
        room._auto_end_alone_max = n;
    end
end, -100);

module:hook("muc-occupant-left", function(event)
    local room, occupant = event.room, event.occupant;
    if room.destroying or is_healthcheck_room(room.jid) or not is_real(occupant) then return; end
    if (room._auto_end_alone_max or 0) < 2 then return; end

    local left = count_real(room, occupant.nick);
    if left <= 1 then
        module:log("info", "auto-end-alone: %s has %d participant(s) left, ending the conference", room.jid, left);
        -- defer out of the presence handler, then destroy as mod_end_conference does
        module:add_timer(0.1, function()
            if not room.destroying then
                room:destroy(nil, reason);
            end
        end);
    end
end, -100);

module:log("info", "auto-end-alone loaded");
