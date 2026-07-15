# IRL Streaming App (Android + iOS)

Cross-platform app with backend-connected IRL livestream monetization:

- Register/login with access + refresh tokens
- Secure passwords with bcrypt hashing
- Email/phone verification via one-time codes
- Password reset via one-time reset codes
- Stream start/end, viewer gift flow, subscriptions
- PostgreSQL wallet + ledger persistence
- Realtime events over WebSocket

## Run Mobile App

1. Open terminal in `irl-streaming-app`
2. Install dependencies:
   - `npm install`
3. Start Expo:
   - `npm run start`
4. Press:
   - `a` for Android
   - `i` for iOS (Mac required for iOS simulator)
   - or scan QR code with Expo Go

## Run Backend

1. Open terminal in `irl-streaming-app/backend`
2. Install dependencies:
   - `npm install`
3. Create PostgreSQL database:
   - example: `irl_streaming`
4. Copy env file:
   - copy `.env.example` to `.env`
5. Set `.env` values:
   - `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/irl_streaming`
   - `JWT_SECRET=...`
   - `JWT_REFRESH_SECRET=...`
   - `SENDGRID_API_KEY=...`
   - `SENDGRID_FROM_EMAIL=no-reply@yourdomain.com`
   - `TWILIO_ACCOUNT_SID=...`
   - `TWILIO_AUTH_TOKEN=...`
   - `TWILIO_FROM_PHONE=+1...`
6. Start API:
   - `npm run dev`

Health check:
- `GET http://localhost:4000/health`

## Backend Connection Note

`App.js` uses:
- `http://localhost:4000` for API
- `ws://localhost:4000/realtime` for realtime

If testing on a physical phone, replace `localhost` in `App.js` with your computer LAN IP (example `http://192.168.1.20:4000`).

## Verification and Reset (Dev)

Verification and password reset now use SendGrid (email) and Twilio (SMS) when configured.
If provider keys are missing or delivery fails, the API returns fallback code values for development and the app shows them in the activity log.
