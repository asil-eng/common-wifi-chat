# common

A small Wi-Fi mesh chat for people on the same local network. One device hosts the app and coordinates room membership and WebRTC setup. Browsers then open direct peer links and forward chat messages to their neighbors; the host does not receive chat text. No sign-up, STUN service, or internet connection is needed.

## Start the chat

Run `node server.mjs` on the device that will host the chat. The terminal prints a local address such as `http://192.168.1.24:4173`. Share that address with people on the same Wi-Fi and they can join from a browser.

Set `PORT` to use a different port, for example `PORT=8080 node server.mjs`.

Rooms are open to anyone connected to the host. Each browser keeps its latest 100 room messages in local storage and shares history with newly connected peers. Peers forward unseen messages for up to 12 hops, with duplicate suppression. The host handles room discovery and WebRTC signaling, but message text travels over peer-to-peer data channels. Existing peer links can keep chatting if the host goes away, though new peers cannot join or reconnect until it returns.

The host and peers must be on a Wi-Fi network that allows devices to connect directly. Guest-network isolation, some extenders, or enterprise Wi-Fi rules can block peer links. This is a small-room prototype: every pair of members tries to form a direct link, so connection count grows quickly as a room gets large. WebRTC encrypts each peer link, but a peer forwarding a message can read it; this is not end-to-end encrypted. Use a trusted Wi-Fi network and avoid sharing sensitive information.

## What’s included

- Open rooms, with a few starter channels and the option to join another room by name.
- WebRTC peer links, multi-hop forwarding, duplicate suppression, and per-browser history sync.
- Room presence, typing hints, and signaling reconnects.
- A responsive interface for desktop and mobile browsers.
- No third-party runtime packages.
