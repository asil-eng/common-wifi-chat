import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join } from 'node:path';
import { createHash as hash, randomUUID } from 'node:crypto';

const PORT = Number(process.env.PORT) || 4173;
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = new URL('.', import.meta.url).pathname;
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const rooms = new Map();

function safeRoom(value) {
  return String(value || 'commons').toLowerCase().trim().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'commons';
}
function safeName(value) {
  return String(value || 'Guest').replace(/[<>\r\n]/g, '').trim().replace(/\s+/g, ' ').slice(0, 24) || 'Guest';
}
function sendFrame(peer, value) {
  if (peer.socket.destroyed) return;
  const body = Buffer.from(JSON.stringify(value));
  let header;
  if (body.length < 126) {
    header = Buffer.from([0x81, body.length]);
  } else if (body.length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  peer.socket.write(Buffer.concat([header, body]));
}
function sendRoom(room, value, except = null) {
  for (const peer of rooms.get(room) || []) if (peer !== except) sendFrame(peer, value);
}
function roomSet(room) {
  if (!rooms.has(room)) rooms.set(room, new Set());
  return rooms.get(room);
}
function announcePresence(room) {
  const users = [...(rooms.get(room) || [])].map((peer) => ({ id: peer.id, name: peer.name }));
  sendRoom(room, { type: 'presence', users });
}
function leaveRoom(peer, quiet = false) {
  if (!peer.room) return;
  const oldRoom = peer.room;
  const members = rooms.get(oldRoom);
  members?.delete(peer);
  if (members?.size === 0) rooms.delete(oldRoom);
  peer.room = null;
  if (!quiet) sendRoom(oldRoom, { type: 'peer-left', peer: { id: peer.id, name: peer.name } });
  announcePresence(oldRoom);
}
function joinRoom(peer, roomName, displayName) {
  const room = safeRoom(roomName);
  const name = safeName(displayName);
  if (peer.room === room && peer.name === name) return;
  if (peer.room) leaveRoom(peer);
  peer.name = name;
  peer.room = room;
  roomSet(room).add(peer);
  const others = [...roomSet(room)].filter((member) => member !== peer).map((member) => ({ id: member.id, name: member.name }));
  sendFrame(peer, { type: 'welcome', id: peer.id, room, peers: others });
  sendRoom(room, { type: 'peer-joined', peer: { id: peer.id, name: peer.name } }, peer);
  announcePresence(room);
}
function handlePayload(peer, payload) {
  let data;
  try { data = JSON.parse(payload.toString('utf8')); } catch { return; }
  if (data.type === 'join') {
    joinRoom(peer, data.room, data.name);
  } else if (data.type === 'signal' && peer.room && data.to && data.signal) {
    const target = [...(rooms.get(peer.room) || [])].find((member) => member.id === data.to);
    if (target) sendFrame(target, { type: 'signal', from: peer.id, signal: data.signal });
  }
}
function parseFrames(peer, chunk) {
  peer.buffer = Buffer.concat([peer.buffer, chunk]);
  while (peer.buffer.length >= 2) {
    const first = peer.buffer[0];
    const second = peer.buffer[1];
    const opcode = first & 0x0f;
    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (peer.buffer.length < 4) return;
      length = peer.buffer.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (peer.buffer.length < 10) return;
      const large = peer.buffer.readBigUInt64BE(2);
      if (large > 65536n) return peer.socket.destroy();
      length = Number(large);
      offset = 10;
    }
    const masked = Boolean(second & 0x80);
    const maskOffset = offset;
    if (masked) offset += 4;
    if (peer.buffer.length < offset + length) return;
    let payload = peer.buffer.subarray(offset, offset + length);
    if (masked) {
      const mask = peer.buffer.subarray(maskOffset, maskOffset + 4);
      payload = Buffer.from(payload);
      for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index % 4];
    }
    peer.buffer = peer.buffer.subarray(offset + length);
    if (opcode === 0x8) {
      peer.socket.end();
      return;
    }
    if (opcode === 0x9) {
      peer.socket.write(Buffer.from([0x8a, 0x00]));
      continue;
    }
    if (opcode === 0x1) handlePayload(peer, payload);
  }
}

const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!['index.html', 'styles.css', 'app.js'].includes(file)) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
    return;
  }
  try {
    const body = await readFile(join(ROOT, file));
    response.writeHead(200, { 'content-type': MIME[extname(file)], 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    response.end(body);
  } catch {
    response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end('Could not read app files');
  }
});

server.on('upgrade', (request, socket) => {
  if (new URL(request.url, 'http://localhost').pathname !== '/chat' || !request.headers['sec-websocket-key']) {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    return;
  }
  const accept = createHash(request.headers['sec-websocket-key']);
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const peer = { id: randomUUID(), socket, buffer: Buffer.alloc(0), room: null, name: 'Guest' };
  socket.on('data', (chunk) => parseFrames(peer, chunk));
  socket.on('close', () => leaveRoom(peer));
  socket.on('error', () => leaveRoom(peer));
});

function createHash(key) {
  return hash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
}

server.listen(PORT, HOST, () => {
  console.log(`common is ready on port ${PORT}`);
  console.log(`On this device: http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') {
    for (const interfaces of Object.values(networkInterfaces())) {
      for (const address of interfaces || []) {
        if (address.family === 'IPv4' && !address.internal) console.log(`On your Wi-Fi: http://${address.address}:${PORT}`);
      }
    }
  }
});
