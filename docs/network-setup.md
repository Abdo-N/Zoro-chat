# Phone testing on a shared hotspot

## 1. Put the devices on the same network

- Turn on a phone's mobile hotspot.
- Connect the laptop and every test phone to that hotspot's Wi-Fi.
- Do not use a guest network that blocks devices from reaching one another.

## 2. Find the laptop's hotspot IP address

- Windows: run `ipconfig` in Command Prompt or PowerShell and find the IPv4 address under the Wi-Fi adapter connected to the hotspot.
- Linux: run `ip -4 addr` and find the `inet` address on the Wi-Fi interface connected to the hotspot.
- Use the laptop's private LAN address (for example, `192.168.x.x`), not `127.0.0.1`, a Docker address, or a VPN address.
- Recheck this address whenever the laptop reconnects; it can change.

## 3. Start the app in development mode

From the repository root, run:

```bash
npm run dev
```

This starts the API/Socket.IO server on port `3000` and Vite on port `5173`. Vite is configured to listen on all network interfaces for phone testing; its `/api` requests are proxied to the server on the laptop.

On the laptop, confirm the server reports port `3000` and Vite reports port `5173`. Open the Vite URL locally first. If the startup fails, fix that before testing from phones.

To collect REST-overhead measurements, run `node loadtest/overhead.js` from a second computer connected to the same hotspot. Set `BASE_URL` to the server laptop's LAN address and provide test-account credentials and the recipient ID as environment variables. Running the script on the server laptop itself does not measure traffic across the hotspot.

## 4. Allow local network access

- If the laptop firewall asks, allow Node.js or inbound TCP traffic on ports `3000` and `5173` for the private/hotspot network only.
- Do not disable the firewall globally or expose these ports on a public network.
- Check that the hotspot permits clients to communicate with each other.

## 5. Open the client on each phone

Replace `<laptop-ip>` with the laptop's Wi-Fi hotspot IP address:

```text
http://<laptop-ip>:5173
```

For example, if the laptop's hotspot IP is `192.168.43.20`, open `http://192.168.43.20:5173`. Keep the server running while using the client. The browser connects to the API through Vite's proxy and connects to Socket.IO on port `3000`.

## Demo-port note

The team plan targets a single phone URL on port `3000` for the built app. In the current code, the server exposes the API and Socket.IO on port `3000`, but its `/` route still returns a placeholder instead of serving `client/dist`. Until static client serving is added to the server, use the development URL on port `5173`; do not expect `http://<laptop-ip>:3000` to load the React app.

## Quick checks

- On the laptop, open `http://localhost:5173`.
- On a phone, open `http://<laptop-ip>:5173`.
- If the phone cannot load the page, verify both devices are on the same hotspot, the IP is current, ports `5173` and `3000` are allowed on the private network, and the hotspot does not isolate clients.
- If the page loads but login or chat fails, check that the server is running and inspect its terminal for errors.
