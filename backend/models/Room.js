const Participant = require('./Participant');

class Room {
  /**
   * @param {string} roomId - Unique room identifier
   */
  constructor(roomId) {
    this.roomId = roomId;
    this.hostId = null;
    this.participants = new Map(); // socketId -> Participant
    this.videoId = 'dQw4w9WgXcQ'; // Default starting video
    this.playState = 'paused'; // 'playing' | 'paused'
    this.currentTime = 0; // playback timestamp in seconds
    this.lastUpdatedTime = Date.now(); // timestamp of last update
    this.chatMessages = [];
  }

  /**
   * Add a new participant to the room
   * @param {string} socketId 
   * @param {string} username 
   * @param {boolean} isCreator 
   * @returns {Participant}
   */
  addParticipant(socketId, username, isCreator = false) {
    // If user already in room, update/return
    if (this.participants.has(socketId)) {
      return this.participants.get(socketId);
    }

    // Role assignment:
    // If there is no host yet, or explicitly marked creator, role is host.
    // All other joiners default to participant.
    let role = 'participant';
    if (!this.hostId || this.participants.size === 0 || isCreator) {
      role = 'host';
      this.hostId = socketId;
    }

    const participant = new Participant(socketId, username, role);
    this.participants.set(socketId, participant);
    return participant;
  }

  /**
   * Remove a participant from the room
   * @param {string} socketId 
   * @returns {{ removedParticipant: Participant|null, newHost: Participant|null }}
   */
  removeParticipant(socketId) {
    const removedParticipant = this.participants.get(socketId) || null;
    if (!removedParticipant) {
      return { removedParticipant: null, newHost: null };
    }

    this.participants.delete(socketId);
    let newHost = null;

    // If the host left and there are still users, assign a new host
    if (this.hostId === socketId && this.participants.size > 0) {
      // Prioritize moderator if one exists, else first participant
      const users = Array.from(this.participants.values());
      const eligibleMod = users.find(u => u.isModerator());
      newHost = eligibleMod || users[0];
      newHost.setRole('host');
      this.hostId = newHost.id;
    } else if (this.participants.size === 0) {
      this.hostId = null;
    }

    return { removedParticipant, newHost };
  }

  /**
   * Get a participant by socket ID
   * @param {string} socketId 
   * @returns {Participant|null}
   */
  getParticipant(socketId) {
    return this.participants.get(socketId) || null;
  }

  /**
   * List all participants as plain objects
   * @returns {Array<object>}
   */
  getParticipantsList() {
    return Array.from(this.participants.values()).map(p => p.toJSON());
  }

  /**
   * Check if user can control playback (Host or Moderator)
   * @param {string} socketId 
   * @returns {boolean}
   */
  canControlPlayback(socketId) {
    const participant = this.getParticipant(socketId);
    return Boolean(participant && participant.canControlPlayback());
  }

  /**
   * Check if user can manage roles and participants (Host only)
   * @param {string} socketId 
   * @returns {boolean}
   */
  canManageRoom(socketId) {
    const participant = this.getParticipant(socketId);
    return Boolean(participant && participant.isHost());
  }

  /**
   * Assign a new role to a participant (Host only)
   * @param {string} callerId 
   * @param {string} targetId 
   * @param {'moderator' | 'participant'} newRole 
   * @returns {{ success: boolean, message?: string, target?: Participant }}
   */
  assignRole(callerId, targetId, newRole) {
    if (!this.canManageRoom(callerId)) {
      return { success: false, message: 'Only the Host can assign roles.' };
    }

    const target = this.getParticipant(targetId);
    if (!target) {
      return { success: false, message: 'Participant not found.' };
    }

    if (target.isHost()) {
      return { success: false, message: 'Cannot reassign role of the Host. Use transfer host instead.' };
    }

    if (!['moderator', 'participant'].includes(newRole)) {
      return { success: false, message: 'Invalid role specified.' };
    }

    target.setRole(newRole);
    return { success: true, target };
  }

  /**
   * Transfer host role to another participant (Host only)
   * @param {string} callerId 
   * @param {string} targetId 
   * @returns {{ success: boolean, message?: string, previousHost?: Participant, newHost?: Participant }}
   */
  transferHost(callerId, targetId) {
    if (!this.canManageRoom(callerId)) {
      return { success: false, message: 'Only the Host can transfer host status.' };
    }

    const currentHost = this.getParticipant(callerId);
    const newHost = this.getParticipant(targetId);

    if (!newHost) {
      return { success: false, message: 'Target participant not found.' };
    }

    if (callerId === targetId) {
      return { success: false, message: 'User is already the Host.' };
    }

    currentHost.setRole('moderator');
    newHost.setRole('host');
    this.hostId = newHost.id;

    return { success: true, previousHost: currentHost, newHost };
  }

  /**
   * Update video playback state
   * @param {'play' | 'pause' | 'seek'} action 
   * @param {number} time 
   */
  updatePlayback(action, time = null) {
    if (typeof time === 'number' && !isNaN(time) && time >= 0) {
      this.currentTime = time;
    }

    if (action === 'play') {
      this.playState = 'playing';
      this.lastUpdatedTime = Date.now();
    } else if (action === 'pause') {
      // When pausing, calculate final elapsed time before freezing
      if (this.playState === 'playing' && time === null) {
        const elapsed = (Date.now() - this.lastUpdatedTime) / 1000;
        this.currentTime += elapsed;
      }
      this.playState = 'paused';
      this.lastUpdatedTime = Date.now();
    } else if (action === 'seek') {
      this.lastUpdatedTime = Date.now();
    }
  }

  /**
   * Change current video
   * @param {string} videoId 
   */
  changeVideo(videoId) {
    this.videoId = videoId;
    this.currentTime = 0;
    this.playState = 'playing';
    this.lastUpdatedTime = Date.now();
  }

  /**
   * Return synchronized state calculated to present moment
   * @returns {object}
   */
  getCurrentState() {
    let syncedTime = this.currentTime;
    if (this.playState === 'playing') {
      const elapsed = (Date.now() - this.lastUpdatedTime) / 1000;
      syncedTime = this.currentTime + Math.max(0, elapsed);
    }

    return {
      roomId: this.roomId,
      videoId: this.videoId,
      playState: this.playState,
      currentTime: Math.round(syncedTime * 100) / 100,
      hostId: this.hostId
    };
  }

  /**
   * Add a chat message
   * @param {string} userId 
   * @param {string} username 
   * @param {string} role 
   * @param {string} message 
   * @returns {object}
   */
  addChatMessage(userId, username, role, message) {
    const chatItem = {
      id: `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      userId,
      username,
      role,
      message,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    this.chatMessages.push(chatItem);
    if (this.chatMessages.length > 100) {
      this.chatMessages.shift();
    }
    return chatItem;
  }
}

module.exports = Room;
