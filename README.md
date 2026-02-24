# VoiceDesk – Plug-and-Play Voice AI Receptionist

Web-based real-time voice receptionist widget:

- Browser mic (Web Speech API Speech-to-Text)
- Server intent handling + autonomous actions (book/check availability/save messages)
- SQLite storage (appointments + conversation logs)
- Text-to-speech replies (SpeechSynthesis)

## Run locally

Prereqs: Node.js 18+ recommended.

```bash
npm install
npm run dev
```

Open `http://localhost:5173`.

## API

- `POST /api/chat`

Request:

```json
{ "message": "I want to book tomorrow at 5 pm", "locale": "en-US", "sessionId": "optional" }
```

Response:

```json
{ "reply": "Your appointment is confirmed for 2026-02-24 at 17:00.", "locale": "en-US", "intent": "book" }
```

- `GET /api/appointments` (simple admin/debug list)

## Files

- `server.js`: Express server + intent logic
- `db.js`: SQLite helpers + schema init
- `public/index.html`: Demo page with the widget
- `public/widget.js`: Widget logic (STT → backend → TTS)
- `public/widget.css`: Widget + demo styling

