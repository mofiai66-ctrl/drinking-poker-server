const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

// 儲存房間資料
const rooms = new Map();
// 儲存玩家資料
const players = new Map();

// 建立房間
function createRoom(roomId) {
  const room = {
    id: roomId,
    players: [],
    gameState: 'waiting', // waiting, playing, ended
    currentPlayerIndex: 0,
    deck: [],
    tableCards: [],
    roundCount: 0
  };
  rooms.set(roomId, room);
  return room;
}

// 創建牌組
function createDeck() {
  const suits = ['♠', '♥', '♦', '♣'];
  const ranks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]; // A=1, J=11, Q=12, K=13
  const deck = [];
  
  for (const suit of suits) {
    for (const rank of ranks) {
      deck.push({ suit, rank });
    }
  }
  // 加入鬼牌
  deck.push({ suit: 'JOKER', rank: 0, isJoker: true, color: 'red' });
  deck.push({ suit: 'JOKER', rank: 0, isJoker: true, color: 'black' });
  
  return shuffleDeck(deck);
}

// 洗牌
function shuffleDeck(deck) {
  const shuffled = [...deck];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

// 取得玩家數
function getPlayerCount(roomId) {
  const room = rooms.get(roomId);
  return room ? room.players.length : 0;
}

// 檢查房間是否存在的Middleware
io.use((socket, next) => {
  const roomId = socket.handshake.auth.roomId;
  if (roomId && rooms.has(roomId)) {
    next();
  } else {
    next(new Error('Invalid room'));
  }
});

io.on('connection', (socket) => {
  console.log('玩家連線:', socket.id);
  
  // 創建房間
  socket.on('createRoom', (data, callback) => {
    const { roomId, playerName, avatar } = data;
    
    if (rooms.has(roomId)) {
      callback({ success: false, error: '房間已存在' });
      return;
    }
    
    const room = createRoom(roomId);
    const player = {
      id: socket.id,
      name: playerName,
      avatar: avatar,
      score: 0,
      roundScore: 0
    };
    
    room.players.push(player);
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.playerId = socket.id;
    
    players.set(socket.id, { roomId, player });
    
    callback({ 
      success: true, 
      room: {
        id: room.id,
        players: room.players,
        gameState: room.gameState
      }
    });
  });
  
  // 加入房間
  socket.on('joinRoom', (data, callback) => {
    const { roomId, playerName, avatar } = data;
    const room = rooms.get(roomId);
    
    if (!room) {
      callback({ success: false, error: '房間不存在' });
      return;
    }
    
    if (room.players.length >= 10) {
      callback({ success: false, error: '房間已滿' });
      return;
    }
    
    if (room.gameState !== 'waiting') {
      callback({ success: false, error: '遊戲已經開始' });
      return;
    }
    
    const player = {
      id: socket.id,
      name: playerName,
      avatar: avatar,
      score: 0,
      roundScore: 0
    };
    
    room.players.push(player);
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.playerId = socket.id;
    
    players.set(socket.id, { roomId, player });
    
    // 通知房間內的所有玩家
    io.to(roomId).emit('playerJoined', {
      players: room.players
    });
    
    callback({ 
      success: true, 
      room: {
        id: room.id,
        players: room.players,
        gameState: room.gameState
      }
    });
  });
  
  // 離開房間
  socket.on('leaveRoom', () => {
    handleLeaveRoom(socket);
  });
  
  // 開始遊戲
  socket.on('startGame', (data, callback) => {
    const { roomId } = socket.data;
    const room = rooms.get(roomId);
    
    if (!room) {
      callback({ success: false, error: '房間不存在' });
      return;
    }
    
    if (room.players.length < 2) {
      callback({ success: false, error: '需要至少2位玩家' });
      return;
    }
    
    // 初始化遊戲
    room.gameState = 'playing';
    room.deck = createDeck();
    room.tableCards = [];
    room.roundCount = 0;
    room.currentPlayerIndex = 0;
    
    // 重置所有玩家分數
    for (const player of room.players) {
      player.score = 0;
      player.roundScore = 0;
    }
    
    // 發3張牌到桌面
    for (let i = 0; i < 3; i++) {
      room.tableCards.push(room.deck.pop());
    }
    
    io.to(roomId).emit('gameStarted', {
      tableCards: room.tableCards,
      currentPlayer: room.players[0],
      players: room.players
    });
    
    callback({ success: true });
  });
  
  // 翻牌
  socket.on('flipCard', (data, callback) => {
    const { roomId } = socket.data;
    const room = rooms.get(roomId);
    
    if (!room) {
      callback({ success: false, error: '房間不存在' });
      return;
    }
    
    if (room.deck.length === 0) {
      callback({ success: false, error: '牌堆已空' });
      return;
    }
    
    const flippedCard = room.deck.pop();
    
    io.to(roomId).emit('cardFlipped', {
      card: flippedCard,
      remainingCards: room.deck.length
    });
    
    callback({ success: true, card: flippedCard });
  });
  
  // 猜測結果
  socket.on('guessResult', (data, callback) => {
    const { roomId } = socket.data;
    const room = rooms.get(roomId);
    
    if (!room) {
      callback({ success: false, error: '房間不存在' });
      return;
    }
    
    const { isCorrect, drinks } = data;
    const player = room.players.find(p => p.id === socket.id);
    
    if (player) {
      player.score += drinks;
      player.roundScore += drinks;
    }
    
    // 廣播猜測結果
    io.to(roomId).emit('guessResultUpdate', {
      playerId: socket.id,
      isCorrect,
      drinks,
      players: room.players
    });
    
    callback({ success: true });
  });
  
  // 結束回合
  socket.on('endTurn', (data, callback) => {
    const { roomId } = socket.data;
    const room = rooms.get(roomId);
    
    if (!room) {
      callback({ success: false, error: '房間不存在' });
      return;
    }
    
    room.currentPlayerIndex = (room.currentPlayerIndex + 1) % room.players.length;
    
    io.to(roomId).emit('turnEnded', {
      nextPlayer: room.players[room.currentPlayerIndex],
      players: room.players
    });
    
    callback({ success: true });
  });
  
  // 連線斷開
  socket.on('disconnect', () => {
    console.log('玩家斷線:', socket.id);
    handleLeaveRoom(socket);
  });
  
  function handleLeaveRoom(socket) {
    const { roomId } = socket.data;
    if (!roomId) return;
    
    const room = rooms.get(roomId);
    if (!room) return;
    
    const playerIndex = room.players.findIndex(p => p.id === socket.id);
    if (playerIndex !== -1) {
      room.players.splice(playerIndex, 1);
    }
    
    players.delete(socket.id);
    
    if (room.players.length === 0) {
      // 刪除空房間
      rooms.delete(roomId);
    } else {
      // 通知其他玩家
      io.to(roomId).emit('playerLeft', {
        players: room.players,
        leftPlayerId: socket.id
      });
      
      // 如果是房主離開，更新房主
      // （這裡可以加更多邏輯）
    }
  }
});

// 簡易的健康檢查端點
app.get('/', (req, res) => {
  res.json({ status: 'ok', rooms: rooms.size });
});

app.get('/room/:roomId', (req, res) => {
  const room = rooms.get(req.params.roomId);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  res.json({
    id: room.id,
    players: room.players.map(p => ({ name: p.name, avatar: p.avatar })),
    gameState: room.gameState,
    playerCount: room.players.length
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`喝酒撲克伺服器 running on port ${PORT}`);
});