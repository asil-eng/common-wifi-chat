const defaultRooms = [
  { id: 'commons', label: 'commons', description: 'A room for whoever’s around.' },
  { id: 'plans', label: 'plans', description: 'Make a little plan together.' },
  { id: 'good-music', label: 'good-music', description: 'Trade songs and sounds.' },
  { id: 'help-desk', label: 'help-desk', description: 'Questions, answers, and small saves.' },
];
const colors = [
  ['#e3ecd8', '#607b4d'], ['#e7e1f0', '#78668f'], ['#f3e4d5', '#9c7655'],
  ['#dce9eb', '#547b80'], ['#f0e1e0', '#9c6864'], ['#e8e8d9', '#7b8055'],
];
const el = (id) => document.getElementById(id);
const roomList = el('room-list');
const messageList = el('message-list');
const input = el('message-input');
const knownRooms = new Map(defaultRooms.map((room) => [room.id, room]));
let activeRoom = localStorage.getItem('common-room') || 'commons';
try {
  const savedRooms = JSON.parse(localStorage.getItem('common-rooms') || '[]');
  for (const id of savedRooms) {
    if (typeof id === 'string' && id !== 'commons' && !knownRooms.has(id)) knownRooms.set(id, { id, label: id, description: 'A room for whoever’s around.' });
  }
} catch { /* ignore an unreadable room list */ }
if (!knownRooms.has(activeRoom)) knownRooms.set(activeRoom, { id: activeRoom, label: activeRoom, description: 'A room for whoever’s around.' });
let displayName = localStorage.getItem('common-name') || `Guest ${Math.floor(10 + Math.random() * 90)}`;
let socket;
let reconnectTimer;
let reconnectDelay = 800;
let roomUsers = [];
let clientId = null;
let meshPeers = new Map();
let roomHistory = [];
let seenMessages = new Set();
let lastDate = '';
let typingTimer;
let lastTypingSent = 0;
const HISTORY_LIMIT = 100;
const MESSAGE_HOPS = 12;

function roomInfo(id) {
  return knownRooms.get(id) || { id, label: id, description: 'A room for whoever’s around.' };
}

function renderRooms() {
  const rooms = [...knownRooms.values()];
  roomList.replaceChildren(...rooms.map((room) => {
    const button = document.createElement('button');
    button.className = `room-link${room.id === activeRoom ? ' active' : ''}`;
    button.type = 'button';
    button.dataset.room = room.id;
    button.innerHTML = `<span class="room-hash">#</span><span class="room-name"></span>`;
    button.querySelector('.room-name').textContent = room.label;
    button.addEventListener('click', () => joinRoom(room.id));
    return button;
  }));
}

function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase() || '?';
}

function colorFor(name) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length];
}

function updateProfile() {
  el('profile-name').textContent = displayName;
  el('self-avatar').textContent = initials(displayName);
}

function updateRoomHeader() {
  const room = roomInfo(activeRoom);
  el('room-title').textContent = room.label;
  el('room-description').textContent = room.description;
  input.placeholder = `Message #${room.label}`;
  el('intro-title').innerHTML = `Good things<br />happen <em>nearby.</em>`;
  renderRooms();
}

function setNetworkState(state) {
  const title = el('network-title');
  const subtitle = el('network-subtitle');
  const dot = el('status-dot');
  dot.classList.remove('is-online', 'is-offline');
  if (state === 'online') {
    title.textContent = 'Local mesh ready';
    dot.classList.add('is-online');
  } else if (state === 'offline') {
    title.textContent = 'Reconnecting…';
    subtitle.textContent = 'Check the local network';
    dot.classList.add('is-offline');
  } else {
    title.textContent = 'Finding your network';
    subtitle.textContent = 'Local Wi-Fi';
  }
  updateMeshStatus();
}

function updateMeshStatus() {
  if (!globalThis.RTCPeerConnection) {
    el('network-subtitle').textContent = 'This browser does not support peer links';
    return;
  }
  const activeLinks = [...meshPeers.values()].filter((peer) => peer.channel?.readyState === 'open').length;
  if (socket?.readyState === WebSocket.OPEN) {
    el('network-subtitle').textContent = activeLinks
      ? `Wi-Fi · ${activeLinks} peer ${activeLinks === 1 ? 'link' : 'links'}`
      : 'Wi-Fi · waiting for peer links';
  } else if (activeLinks) {
    el('network-subtitle').textContent = `Signaling offline · ${activeLinks} active ${activeLinks === 1 ? 'link' : 'links'}`;
  }
}

function connect() {
  clearTimeout(reconnectTimer);
  if (!location.host) {
    setNetworkState('offline');
    el('network-subtitle').textContent = 'Open the Wi-Fi address from the host';
    updateComposer();
    return;
  }
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(`${protocol}//${location.host}/chat`);
  socket.addEventListener('open', () => {
    reconnectDelay = 800;
    setNetworkState('online');
    updatePresence();
    socket.send(JSON.stringify({ type: 'join', room: activeRoom, name: displayName }));
    updateComposer();
  });
  socket.addEventListener('message', (event) => {
    try { handleServerMessage(JSON.parse(event.data)); } catch { /* ignore malformed frames */ }
  });
  socket.addEventListener('close', () => {
    setNetworkState('offline');
    updatePresence();
    updateComposer();
    reconnectTimer = setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 1.7, 10000);
  });
  socket.addEventListener('error', () => socket.close());
}

function send(data) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
}

function sendSignal(to, signal) {
  send({ type: 'signal', to, signal });
}

function joinRoom(id) {
  const normalized = id.toLowerCase().trim().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  if (!normalized) return;
  const info = roomInfo(normalized);
  knownRooms.set(normalized, info);
  localStorage.setItem('common-rooms', JSON.stringify([...knownRooms.keys()].filter((room) => !defaultRooms.some((item) => item.id === room))));
  activeRoom = normalized;
  localStorage.setItem('common-room', normalized);
  closeMeshConnections();
  roomHistory = getRoomHistory(normalized);
  seenMessages = new Set(roomHistory.map((message) => message.id));
  messageList.replaceChildren();
  lastDate = '';
  el('room-intro').classList.toggle('hidden', roomHistory.length > 0);
  roomHistory.forEach(renderMessage);
  roomUsers = [];
  updateRoomHeader();
  updatePresence();
  el('room-modal').close();
  send({ type: 'join', room: activeRoom, name: displayName });
  el('app-shell').classList.remove('sidebar-open');
  input.focus();
}

function dateLabel(value) {
  const date = new Date(value);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return 'TODAY';
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'YESTERDAY';
  return date.toLocaleDateString(undefined, { month: 'long', day: 'numeric' }).toUpperCase();
}

function addDateDivider(timestamp) {
  const label = dateLabel(timestamp);
  if (label === lastDate) return;
  lastDate = label;
  const divider = document.createElement('div');
  divider.className = 'date-divider';
  divider.textContent = label;
  messageList.append(divider);
}

function renderMessage(message) {
  const timestamp = Number(message.time) || Date.now();
  addDateDivider(timestamp);
  const row = document.createElement('article');
  row.className = 'message';
  const avatar = document.createElement('span');
  avatar.className = 'message-avatar';
  avatar.textContent = initials(message.name);
  const [background, foreground] = colorFor(message.name);
  avatar.style.background = background;
  avatar.style.color = foreground;
  const body = document.createElement('div');
  body.className = 'message-body';
  const meta = document.createElement('div');
  meta.className = 'message-meta';
  const name = document.createElement('span');
  name.className = 'message-name';
  name.textContent = message.name;
  const time = document.createElement('time');
  time.className = 'message-time';
  time.dateTime = new Date(timestamp).toISOString();
  time.textContent = new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const text = document.createElement('p');
  text.className = 'message-text';
  text.textContent = message.text;
  meta.append(name, time);
  if (Number(message.hops) > 0) {
    const route = document.createElement('span');
    route.className = 'message-route';
    route.textContent = `↗ ${message.hops} ${message.hops === 1 ? 'hop' : 'hops'}`;
    meta.append(route);
  }
  body.append(meta, text);
  row.append(avatar, body);
  messageList.append(row);
  el('room-intro').classList.add('hidden');
  el('message-scroll').scrollTop = el('message-scroll').scrollHeight;
}

function renderSystem(text) {
  const line = document.createElement('div');
  line.className = 'system-message';
  line.textContent = text;
  messageList.append(line);
  el('room-intro').classList.add('hidden');
  el('message-scroll').scrollTop = el('message-scroll').scrollHeight;
}

function updatePresence() {
  const people = new Map(roomUsers.map((person) => [person.id, person]));
  if (clientId) people.set(clientId, { id: clientId, name: displayName });
  const members = [...people.values()];
  const count = socket?.readyState === WebSocket.OPEN || meshPeers.size ? Math.max(1, members.length) : 0;
  el('people-count').textContent = `${count} here`;
  const avatars = members.slice(0, 3).map(({ name }) => {
    const [bg, fg] = colorFor(name);
    return `<span class="mini-avatar" style="background:${bg};color:${fg}" title="${escapeAttribute(name)}">${escapeHtml(initials(name))}</span>`;
  }).join('');
  el('people-avatars').innerHTML = avatars;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function escapeAttribute(value) { return escapeHtml(value); }

function getRoomHistory(room) {
  try {
    const stored = JSON.parse(localStorage.getItem(`common-history:${room}`) || '[]');
    return Array.isArray(stored) ? stored.filter((message) => message && message.room === room && message.id).slice(-HISTORY_LIMIT) : [];
  } catch {
    return [];
  }
}

function saveRoomHistory() {
  roomHistory = roomHistory.slice(-HISTORY_LIMIT);
  if (seenMessages.size > 5000) {
    const recentIds = new Set(roomHistory.map((message) => message.id));
    seenMessages = new Set([...seenMessages].filter((id) => recentIds.has(id)).slice(-2000));
  }
  try { localStorage.setItem(`common-history:${activeRoom}`, JSON.stringify(roomHistory)); } catch { /* storage can be full or unavailable */ }
}

function createMessageId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function sendMeshPacket(packet, exceptPeer = null) {
  const encoded = JSON.stringify(packet);
  for (const peer of meshPeers.values()) {
    if (peer.id === exceptPeer || peer.channel?.readyState !== 'open') continue;
    try { peer.channel.send(encoded); } catch { /* the link may be closing */ }
  }
}

function receiveChatMessage(rawMessage, fromPeer, ttl, hops) {
  if (!rawMessage || rawMessage.room !== activeRoom || !rawMessage.id || seenMessages.has(rawMessage.id)) return;
  const message = {
    id: String(rawMessage.id).slice(0, 120),
    room: activeRoom,
    senderId: String(rawMessage.senderId || '').slice(0, 120),
    name: String(rawMessage.name || 'Guest').slice(0, 24),
    text: String(rawMessage.text || '').trim().slice(0, 1000),
    time: Number(rawMessage.time) || Date.now(),
    hops: Math.max(0, Number(hops) || 0),
  };
  if (!message.text) return;
  seenMessages.add(message.id);
  roomHistory.push(message);
  saveRoomHistory();
  renderMessage(message);
  if (ttl > 0) sendMeshPacket({ type: 'chat', message, ttl: ttl - 1, hops: message.hops + 1 }, fromPeer);
}

function sendHistoryToPeer(peer) {
  if (peer.channel?.readyState !== 'open') return;
  for (const message of roomHistory.slice(-HISTORY_LIMIT)) {
    try { peer.channel.send(JSON.stringify({ type: 'chat', message, ttl: MESSAGE_HOPS, hops: 1 })); } catch { break; }
  }
}

function attachDataChannel(peer, channel) {
  peer.channel = channel;
  channel.addEventListener('open', () => {
    updateMeshStatus();
    sendHistoryToPeer(peer);
  });
  channel.addEventListener('close', updateMeshStatus);
  channel.addEventListener('error', updateMeshStatus);
  channel.addEventListener('message', (event) => {
    let packet;
    try { packet = JSON.parse(event.data); } catch { return; }
    if (packet.type === 'chat') {
      receiveChatMessage(packet.message, peer.id, Number(packet.ttl) || 0, Number(packet.hops) || 1);
    } else if (packet.type === 'typing') {
      handleServerMessage({ type: 'typing', id: packet.id, name: packet.name });
    }
  });
}

function createPeerConnection(remote, initiate) {
  if (!globalThis.RTCPeerConnection) {
    el('network-subtitle').textContent = 'This browser does not support peer links';
    return null;
  }
  const pc = new RTCPeerConnection({ iceServers: [] });
  const peer = { id: remote.id, name: remote.name, pc, channel: null, pendingCandidates: [] };
  meshPeers.set(remote.id, peer);
  pc.onicecandidate = (event) => {
    if (event.candidate) sendSignal(peer.id, { candidate: event.candidate.toJSON() });
  };
  pc.ondatachannel = (event) => attachDataChannel(peer, event.channel);
  pc.onconnectionstatechange = () => {
    updateMeshStatus();
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') dropMeshPeer(peer.id);
  };
  if (initiate) {
    attachDataChannel(peer, pc.createDataChannel('common-mesh'));
    pc.createOffer()
      .then((offer) => pc.setLocalDescription(offer))
      .then(() => sendSignal(peer.id, { description: pc.localDescription }))
      .catch(() => dropMeshPeer(peer.id));
  }
  return peer;
}

function maybeInitiatePeer(remote) {
  if (!remote?.id || !clientId || remote.id === clientId || clientId.localeCompare(remote.id) >= 0) return;
  if (!meshPeers.has(remote.id)) createPeerConnection(remote, true);
}

function upsertRoomUser(person) {
  if (!person?.id) return;
  const index = roomUsers.findIndex((peer) => peer.id === person.id);
  if (index === -1) roomUsers.push(person);
  else roomUsers[index] = person;
}

function dropMeshPeer(id) {
  const peer = meshPeers.get(id);
  if (!peer) return;
  meshPeers.delete(id);
  peer.pc.onconnectionstatechange = null;
  try { peer.pc.close(); } catch { /* already closed */ }
  updateMeshStatus();
}

function closeMeshConnections() {
  const peers = [...meshPeers.values()];
  meshPeers.clear();
  for (const peer of peers) {
    peer.pc.onconnectionstatechange = null;
    try { peer.pc.close(); } catch { /* already closed */ }
  }
  updateMeshStatus();
}

async function handleSignal(message) {
  const remote = roomUsers.find((person) => person.id === message.from) || { id: message.from, name: 'Neighbor' };
  const peer = meshPeers.get(remote.id) || createPeerConnection(remote, false);
  if (!peer) return;
  const signal = message.signal || {};
  if (signal.description) {
    await peer.pc.setRemoteDescription(signal.description);
    while (peer.pendingCandidates.length) await peer.pc.addIceCandidate(peer.pendingCandidates.shift());
    if (signal.description.type === 'offer') {
      const answer = await peer.pc.createAnswer();
      await peer.pc.setLocalDescription(answer);
      sendSignal(peer.id, { description: peer.pc.localDescription });
    }
  }
  if (signal.candidate) {
    if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(signal.candidate);
    else peer.pendingCandidates.push(signal.candidate);
  }
}

function handleServerMessage(message) {
  if (message.type === 'welcome') {
    closeMeshConnections();
    clientId = message.id;
    roomUsers = [{ id: clientId, name: displayName }, ...(message.peers || [])];
    updatePresence();
    (message.peers || []).forEach((peer) => maybeInitiatePeer(peer));
    updateMeshStatus();
  } else if (message.type === 'presence') {
    roomUsers = message.users || [];
    updatePresence();
  } else if (message.type === 'peer-joined') {
    upsertRoomUser(message.peer);
    maybeInitiatePeer(message.peer);
    updatePresence();
    renderSystem(`${message.peer.name} joined the room.`);
  } else if (message.type === 'peer-left') {
    roomUsers = roomUsers.filter((peer) => peer.id !== message.peer.id);
    dropMeshPeer(message.peer.id);
    updatePresence();
    renderSystem(`${message.peer.name} left the room.`);
  } else if (message.type === 'signal') {
    handleSignal(message).catch(() => {});
  } else if (message.type === 'typing') {
    if (message.id === clientId) return;
    el('typing-copy').textContent = `${message.name} is typing`;
    el('typing-line').classList.remove('hidden');
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => el('typing-line').classList.add('hidden'), 1400);
  }
}

function updateComposer() {
  const text = input.value.trim();
  el('send-button').disabled = !text;
  el('char-count').textContent = input.value.length > 850 ? `${input.value.length}/1000` : '';
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 124)}px`;
}

function sendMessage() {
  const text = input.value.trim();
  if (!text) return;
  receiveChatMessage({
    id: createMessageId(), room: activeRoom, senderId: clientId || '',
    name: displayName, text, time: Date.now(), hops: 0,
  }, null, MESSAGE_HOPS, 0);
  input.value = '';
  updateComposer();
  input.focus();
}

el('send-button').addEventListener('click', sendMessage);
input.addEventListener('input', () => {
  updateComposer();
  if (input.value.trim() && clientId && Date.now() - lastTypingSent > 800) {
    lastTypingSent = Date.now();
    sendMeshPacket({ type: 'typing', id: clientId, name: displayName });
  }
});
input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});

function openRoomModal() {
  el('room-input').value = '';
  el('room-modal').showModal();
  setTimeout(() => el('room-input').focus(), 20);
}
el('add-room').addEventListener('click', openRoomModal);
el('join-room-link').addEventListener('click', openRoomModal);
el('room-form').addEventListener('submit', (event) => {
  event.preventDefault();
  joinRoom(el('room-input').value);
});
el('room-submit').addEventListener('click', (event) => {
  event.preventDefault();
  joinRoom(el('room-input').value);
});

el('profile-button').addEventListener('click', () => {
  el('name-input').value = displayName;
  el('profile-modal').showModal();
  setTimeout(() => el('name-input').select(), 20);
});
function saveProfile(event) {
  event.preventDefault();
  const nextName = el('name-input').value.trim().replace(/\s+/g, ' ').slice(0, 24);
  if (!nextName) return;
  displayName = nextName;
  localStorage.setItem('common-name', displayName);
  updateProfile();
  send({ type: 'join', room: activeRoom, name: displayName });
  el('profile-modal').close();
}
el('profile-form').addEventListener('submit', saveProfile);
el('profile-submit').addEventListener('click', saveProfile);
document.querySelectorAll('.modal-close').forEach((button) => button.addEventListener('click', () => button.closest('dialog').close()));

el('people-button').addEventListener('click', () => {
  const names = [...new Set(roomUsers.map((peer) => peer.name))];
  if (names.length) renderSystem(`${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} here.`);
  else renderSystem('You’re the first one here. Invite someone on this Wi-Fi.');
});
el('mobile-menu').addEventListener('click', () => el('app-shell').classList.add('sidebar-open'));
el('mobile-scrim').addEventListener('click', () => el('app-shell').classList.remove('sidebar-open'));

updateProfile();
updateRoomHeader();
roomHistory = getRoomHistory(activeRoom);
seenMessages = new Set(roomHistory.map((message) => message.id));
el('room-intro').classList.toggle('hidden', roomHistory.length > 0);
roomHistory.forEach(renderMessage);
updateComposer();
connect();
