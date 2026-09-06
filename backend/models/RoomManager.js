const Room = require('./Room');

class RoomManager {
  constructor() {
    this.rooms = new Map(); // roomId -> Room
    this.socketToRoom = new Map(); // socketId -> roomId
  }

  /**
   * Get or create a room by ID
   * @param {string} roomId 
   * @returns {Room}
   */
  getOrCreateRoom(roomId) {
    const cleanId = roomId.trim().toUpperCase();
    if (!this.rooms.has(cleanId)) {
      this.rooms.set(cleanId, new Room(cleanId));
    }
    return this.rooms.get(cleanId);
  }

  /**
   * Get an existing room by ID
   * @param {string} roomId 
   * @returns {Room|null}
   */
  getRoom(roomId) {
    if (!roomId) return null;
    return this.rooms.get(roomId.trim().toUpperCase()) || null;
  }

  /**
   * Track which room a socket currently belongs to
   * @param {string} socketId 
   * @param {string} roomId 
   */
  trackSocketRoom(socketId, roomId) {
    this.socketToRoom.set(socketId, roomId.trim().toUpperCase());
  }

  /**
   * Untrack a socket
   * @param {string} socketId 
   */
  untrackSocket(socketId) {
    this.socketToRoom.delete(socketId);
  }

  /**
   * Find the room associated with a socket ID
   * @param {string} socketId 
   * @returns {Room|null}
   */
  findRoomBySocketId(socketId) {
    const roomId = this.socketToRoom.get(socketId);
    if (!roomId) return null;
    return this.getRoom(roomId);
  }

  /**
   * Delete room if it has no participants
   * @param {string} roomId 
   */
  cleanupRoomIfEmpty(roomId) {
    const room = this.getRoom(roomId);
    if (room && room.participants.size === 0) {
      this.rooms.delete(room.roomId);
    }
  }

  /**
   * Get count of active rooms
   * @returns {number}
   */
  getActiveRoomsCount() {
    return this.rooms.size;
  }
}

module.exports = new RoomManager();
