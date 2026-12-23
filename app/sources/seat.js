'use strict';

// Older public snapshots omit solverSeat. An explicit foreign seat, view
// or turn always wins over any player-looking data in the rest of a packet.
function otherSeat(data) {
  return (data.view != null && data.view !== 'player') ||
    (data.solverSeat != null && data.solverSeat !== 'player') ||
    (data.currentActor != null && data.currentActor !== 'player') ||
    (data.type === 'event' && data.actor === 'femme');
}
module.exports = {otherSeat};
