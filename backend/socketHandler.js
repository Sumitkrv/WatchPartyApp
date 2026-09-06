const roomManager = require('./models/RoomManager');

function socketHandler(io) {
  io.on('connection', (socket) => {
    console.log(`[Socket] User connected: ${socket.id}`);

    // Helper to leave current room if socket is already in one
    const handleLeaveRoom = (roomId) => {
      const room = roomId ? roomManager.getRoom(roomId) : roomManager.findRoomBySocketId(socket.id);
      if (!room) return;

      const { removedParticipant, newHost } = room.removeParticipant(socket.id);
      socket.leave(room.roomId);
      roomManager.untrackSocket(socket.id);

      if (removedParticipant) {
        console.log(`[Socket] User ${removedParticipant.username} left room ${room.roomId}`);
        const participants = room.getParticipantsList();

        io.to(room.roomId).emit('user_left', {
          userId: socket.id,
          username: removedParticipant.username,
          participants
        });

        if (newHost) {
          io.to(room.roomId).emit('role_assigned', {
            userId: newHost.id,
            username: newHost.username,
            role: 'host',
            participants
          });
        }

        io.to(room.roomId).emit('participants', participants);
      }

      roomManager.cleanupRoomIfEmpty(room.roomId);
    };

    // 1. Join Room
    const onJoinRoom = ({ roomId, username, isCreator }) => {
      if (!roomId) {
        socket.emit('error_message', { message: 'Room ID is required.' });
        return;
      }

      const cleanRoomId = roomId.trim().toUpperCase();
      // Leave any existing room first
      handleLeaveRoom();

      socket.join(cleanRoomId);
      const room = roomManager.getOrCreateRoom(cleanRoomId);
      const participant = room.addParticipant(socket.id, username, Boolean(isCreator));
      roomManager.trackSocketRoom(socket.id, cleanRoomId);

      console.log(`[Socket] ${participant.username} (${participant.role}) joined ${cleanRoomId}`);

      const participants = room.getParticipantsList();
      const state = room.getCurrentState();

      // Send current playback state directly to the new joiner
      socket.emit('sync_state', state);

      // Broadcast new participant to the entire room
      io.to(cleanRoomId).emit('user_joined', {
        userId: socket.id,
        username: participant.username,
        role: participant.role,
        participants
      });

      // Backward compatible participants broadcast
      io.to(cleanRoomId).emit('participants', participants);
    };

    socket.on('join_room', onJoinRoom);
    socket.on('join-room', onJoinRoom);

    // 2. Leave Room
    const onLeaveRoom = ({ roomId } = {}) => {
      handleLeaveRoom(roomId);
    };
    socket.on('leave_room', onLeaveRoom);
    socket.on('leave-room', onLeaveRoom);

    // 3. Request Sync State (e.g. manual sync button or video recovery)
    socket.on('sync_state', ({ roomId } = {}) => {
      const room = roomId ? roomManager.getRoom(roomId) : roomManager.findRoomBySocketId(socket.id);
      if (room) {
        socket.emit('sync_state', room.getCurrentState());
      }
    });

    // 4. Playback Control: PLAY
    const onPlay = ({ roomId, time } = {}) => {
      const room = roomId ? roomManager.getRoom(roomId) : roomManager.findRoomBySocketId(socket.id);
      if (!room) return;

      // Permission check: Host or Moderator only
      if (!room.canControlPlayback(socket.id)) {
        socket.emit('error_message', { message: 'Only Host and Moderators can play/pause the video.' });
        return;
      }

      room.updatePlayback('play', time);
      io.to(room.roomId).emit('play', { time: room.currentTime });
    };
    socket.on('play', onPlay);

    // 5. Playback Control: PAUSE
    const onPause = ({ roomId, time } = {}) => {
      const room = roomId ? roomManager.getRoom(roomId) : roomManager.findRoomBySocketId(socket.id);
      if (!room) return;

      // Permission check: Host or Moderator only
      if (!room.canControlPlayback(socket.id)) {
        socket.emit('error_message', { message: 'Only Host and Moderators can play/pause the video.' });
        return;
      }

      room.updatePlayback('pause', time);
      io.to(room.roomId).emit('pause', { time: room.currentTime });
    };
    socket.on('pause', onPause);

    // 6. Playback Control: SEEK
    const onSeek = ({ roomId, time } = {}) => {
      const room = roomId ? roomManager.getRoom(roomId) : roomManager.findRoomBySocketId(socket.id);
      if (!room) return;

      // Permission check: Host or Moderator only
      if (!room.canControlPlayback(socket.id)) {
        socket.emit('error_message', { message: 'Only Host and Moderators can seek the video.' });
        return;
      }

      if (typeof time !== 'number') return;

      room.updatePlayback('seek', time);
      // Broadcast seek to everyone else in the room
      socket.to(room.roomId).emit('seek', { time });
    };
    socket.on('seek', onSeek);

    // 7. Playback Control: CHANGE VIDEO
    const onChangeVideo = ({ roomId, videoId } = {}) => {
      const room = roomId ? roomManager.getRoom(roomId) : roomManager.findRoomBySocketId(socket.id);
      if (!room) return;

      // Permission check: Host or Moderator only
      if (!room.canControlPlayback(socket.id)) {
        socket.emit('error_message', { message: 'Only Host and Moderators can change the video.' });
        return;
      }

      if (!videoId) return;

      room.changeVideo(videoId);
      io.to(room.roomId).emit('change_video', { videoId });
      io.to(room.roomId).emit('change-video', { videoId });
    };
    socket.on('change_video', onChangeVideo);
    socket.on('change-video', onChangeVideo);

    // 8. Host Capability: ASSIGN ROLE (promote/demote)
    socket.on('assign_role', ({ roomId, userId, role }) => {
      const room = roomId ? roomManager.getRoom(roomId) : roomManager.findRoomBySocketId(socket.id);
      if (!room) return;

      const result = room.assignRole(socket.id, userId, role);
      if (!result.success) {
        socket.emit('error_message', { message: result.message });
        return;
      }

      const participants = room.getParticipantsList();
      io.to(room.roomId).emit('role_assigned', {
        userId,
        username: result.target.username,
        role: result.target.role,
        participants
      });
      io.to(room.roomId).emit('participants', participants);
    });

    // 9. Host Capability: REMOVE PARTICIPANT (Kick)
    const onRemoveParticipant = ({ roomId, userId }) => {
      const room = roomId ? roomManager.getRoom(roomId) : roomManager.findRoomBySocketId(socket.id);
      if (!room) return;

      if (!room.canManageRoom(socket.id)) {
        socket.emit('error_message', { message: 'Only the Host can remove participants.' });
        return;
      }

      if (userId === socket.id) {
        socket.emit('error_message', { message: 'Cannot remove yourself. Leave room instead.' });
        return;
      }

      const targetSocket = io.sockets.sockets.get(userId);
      const { removedParticipant } = room.removeParticipant(userId);

      if (removedParticipant) {
        const participants = room.getParticipantsList();

        // Notify target user specifically that they were removed
        if (targetSocket) {
          targetSocket.leave(room.roomId);
          roomManager.untrackSocket(userId);
          targetSocket.emit('participant_removed', {
            userId,
            kicked: true,
            message: 'You have been removed from the room by the host.'
          });
        }

        // Broadcast to remaining participants
        io.to(room.roomId).emit('participant_removed', {
          userId,
          username: removedParticipant.username,
          participants
        });
        io.to(room.roomId).emit('participants', participants);
      }
    };
    socket.on('remove_participant', onRemoveParticipant);
    socket.on('remove-user', onRemoveParticipant);

    // 10. Host Capability: TRANSFER HOST
    socket.on('transfer_host', ({ roomId, userId }) => {
      const room = roomId ? roomManager.getRoom(roomId) : roomManager.findRoomBySocketId(socket.id);
      if (!room) return;

      const result = room.transferHost(socket.id, userId);
      if (!result.success) {
        socket.emit('error_message', { message: result.message });
        return;
      }

      const participants = room.getParticipantsList();
      io.to(room.roomId).emit('host_transferred', {
        previousHostId: socket.id,
        newHostId: userId,
        newHostName: result.newHost.username,
        participants
      });
      io.to(room.roomId).emit('participants', participants);
    });

    // 11. Bonus: LIVE TEXT CHAT
    socket.on('send_message', ({ roomId, message }) => {
      const room = roomId ? roomManager.getRoom(roomId) : roomManager.findRoomBySocketId(socket.id);
      if (!room) return;

      const participant = room.getParticipant(socket.id);
      if (!participant) return;

      const cleanMsg = (message || '').trim();
      if (!cleanMsg) return;

      const chatItem = room.addChatMessage(
        socket.id,
        participant.username,
        participant.role,
        cleanMsg
      );

      io.to(room.roomId).emit('new_message', chatItem);
    });

    // 12. Bonus: LIVE EMOJI REACTIONS
    socket.on('send_reaction', ({ roomId, emoji }) => {
      const room = roomId ? roomManager.getRoom(roomId) : roomManager.findRoomBySocketId(socket.id);
      if (!room) return;

      const participant = room.getParticipant(socket.id);
      const reactionItem = {
        id: `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        userId: socket.id,
        username: participant ? participant.username : 'Someone',
        emoji: emoji || '❤️',
        timestamp: Date.now()
      };

      io.to(room.roomId).emit('new_reaction', reactionItem);
    });

    // Disconnect handling
    socket.on('disconnect', () => {
      console.log(`[Socket] User disconnected: ${socket.id}`);
      handleLeaveRoom();
    });
  });
}

module.exports = socketHandler;