const assert = require('assert');
const roomManager = require('./models/RoomManager');
const Room = require('./models/Room');
const Participant = require('./models/Participant');

console.log('--- Starting Watch Party Backend Tests ---');

// Test 1: Participant instantiation & default role
const p1 = new Participant('socket-1', 'Alice', 'participant');
assert.strictEqual(p1.id, 'socket-1');
assert.strictEqual(p1.username, 'Alice');
assert.strictEqual(p1.role, 'participant');
assert.strictEqual(p1.canControlPlayback(), false);
assert.strictEqual(p1.isHost(), false);
console.log('✔ Test 1: Participant class defaults passed');

// Test 2: Room Creation & Creator auto-assigned Host
const room = roomManager.getOrCreateRoom('TEST-ROOM-1');
assert.strictEqual(room.roomId, 'TEST-ROOM-1');

const hostUser = room.addParticipant('socket-host', 'Alice', true);
assert.strictEqual(hostUser.role, 'host');
assert.strictEqual(room.hostId, 'socket-host');
assert.strictEqual(room.canControlPlayback('socket-host'), true);
assert.strictEqual(room.canManageRoom('socket-host'), true);
console.log('✔ Test 2: Room creation and host assignment passed');

// Test 3: Second user joins as Participant (NOT moderator)
const joiner = room.addParticipant('socket-joiner', 'Bob', false);
assert.strictEqual(joiner.role, 'participant');
assert.strictEqual(room.canControlPlayback('socket-joiner'), false);
assert.strictEqual(room.canManageRoom('socket-joiner'), false);
console.log('✔ Test 3: Joiner defaults to participant with locked controls passed');

// Test 4: Host promotes Participant to Moderator
const promoteRes = room.assignRole('socket-host', 'socket-joiner', 'moderator');
assert.strictEqual(promoteRes.success, true);
assert.strictEqual(joiner.role, 'moderator');
assert.strictEqual(room.canControlPlayback('socket-joiner'), true);
assert.strictEqual(room.canManageRoom('socket-joiner'), false);
console.log('✔ Test 4: Host role promotion and moderator permissions passed');

// Test 5: Unauthorized role assignment rejected
const unauthorizedRes = room.assignRole('socket-joiner', 'socket-host', 'participant');
assert.strictEqual(unauthorizedRes.success, false);
console.log('✔ Test 5: Unauthorized role assignment rejection passed');

// Test 6: Playback synchronization & interpolated state
room.updatePlayback('play', 15);
const playingState = room.getCurrentState();
assert.strictEqual(playingState.playState, 'playing');
assert.ok(playingState.currentTime >= 15);

room.updatePlayback('pause', 30);
const pausedState = room.getCurrentState();
assert.strictEqual(pausedState.playState, 'paused');
assert.strictEqual(pausedState.currentTime, 30);

room.changeVideo('NEW_VIDEO_ID');
const changedState = room.getCurrentState();
assert.strictEqual(changedState.videoId, 'NEW_VIDEO_ID');
assert.strictEqual(changedState.currentTime, 0);
assert.strictEqual(changedState.playState, 'playing');
console.log('✔ Test 6: Playback controls and state sync passed');

// Test 7: Transfer Host
const transferRes = room.transferHost('socket-host', 'socket-joiner');
assert.strictEqual(transferRes.success, true);
assert.strictEqual(room.hostId, 'socket-joiner');
assert.strictEqual(joiner.role, 'host');
assert.strictEqual(hostUser.role, 'moderator');
console.log('✔ Test 7: Transfer Host capability passed');

// Test 8: Remove participant
const { removedParticipant } = room.removeParticipant('socket-host');
assert.strictEqual(removedParticipant.id, 'socket-host');
assert.strictEqual(room.participants.size, 1);
console.log('✔ Test 8: Remove participant passed');

// Test 9: Chat & Reactions
const chat = room.addChatMessage('socket-joiner', 'Bob', 'host', 'Hello everyone!');
assert.strictEqual(chat.message, 'Hello everyone!');
assert.strictEqual(room.chatMessages.length, 1);
console.log('✔ Test 9: In-room chat system passed');

console.log('\n🎉 ALL 9 BACKEND TESTS PASSED SUCCESSFULLY! 🎉');
process.exit(0);
