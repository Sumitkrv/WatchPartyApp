class Participant {
  /**
   * @param {string} id - Socket ID
   * @param {string} username - Display name
   * @param {'host' | 'moderator' | 'participant'} role - User role
   */
  constructor(id, username, role = 'participant') {
    this.id = id;
    this.username = username || 'Anonymous';
    this.role = role;
    this.joinedAt = new Date();
  }

  isHost() {
    return this.role === 'host';
  }

  isModerator() {
    return this.role === 'moderator';
  }

  canControlPlayback() {
    return this.role === 'host' || this.role === 'moderator';
  }

  canManageParticipants() {
    return this.role === 'host';
  }

  setRole(newRole) {
    if (['host', 'moderator', 'participant'].includes(newRole)) {
      this.role = newRole;
      return true;
    }
    return false;
  }

  toJSON() {
    return {
      id: this.id,
      name: this.username,
      username: this.username,
      role: this.role,
      joinedAt: this.joinedAt
    };
  }
}

module.exports = Participant;
