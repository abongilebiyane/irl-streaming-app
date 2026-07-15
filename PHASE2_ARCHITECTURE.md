# Phase 2 Production Architecture (IRL Streaming)

This document defines a practical architecture to turn the MVP into a real monetized platform for Android and iOS.

## 1) Core Services

- **Mobile App (React Native / Expo)**
  - Streamer onboarding, go-live, watch, gifting, subscriptions, wallet, payouts.
- **API Service (Node.js + Express)**
  - Auth, user profiles, stream sessions, wallet ledger, gifts, subscriptions, payouts.
- **Realtime Service (WebSocket)**
  - Live events: viewers, chat, gifts, moderation actions, stream status.
- **Worker Service**
  - Async jobs: payout batching, fraud checks, subscription renewals, notifications.
- **PostgreSQL**
  - Durable transactional data (users, balances, ledger, stream metadata).
- **Redis**
  - Presence, rate limiting, stream counters, short-lived tokens.
- **Object Storage (S3-compatible)**
  - Thumbnails, clips, moderation artifacts.

## 2) Payments and Revenue

- **Coins purchase**
  - Android: Google Play Billing
  - iOS: Apple In-App Purchases
- **Platform fee**
  - Deducted per transaction before creator net revenue.
- **Creator payouts**
  - Stripe Connect or local payout rails depending country.
- **Ledger-first accounting**
  - Every monetary event is append-only in `wallet_ledger`.

## 3) Streaming Stack

- Use a managed low-latency provider:
  - Agora, LiveKit Cloud, Mux Live, or AWS IVS.
- Stream session lifecycle:
  1. Streamer requests `POST /streams/start`
  2. Backend issues provider token and ingest details
  3. Viewer joins with viewer token
  4. End stream -> finalize analytics and earnings

## 4) Security and Compliance

- JWT access + refresh tokens
- Device binding and suspicious login checks
- KYC for creators before payouts
- AML and withdrawal risk checks
- Content moderation pipeline (user reports + ML-assisted flags)

## 5) Minimum Data Model

- `users(id, role, email, phone, kyc_status, created_at)`
- `streams(id, streamer_id, title, status, started_at, ended_at)`
- `wallet_accounts(id, user_id, currency, available_balance, pending_balance)`
- `wallet_ledger(id, user_id, type, amount, metadata, created_at)`
- `gifts(id, stream_id, sender_id, receiver_id, coins, created_at)`
- `subscriptions(id, subscriber_id, creator_id, status, renews_at)`
- `payout_requests(id, user_id, amount, status, created_at)`

## 6) API Surface (Initial)

- `POST /auth/register`
- `POST /auth/login`
- `GET /me`
- `POST /streams/start`
- `POST /streams/:id/end`
- `POST /gifts/send`
- `POST /subscriptions/create`
- `GET /wallet`
- `POST /wallet/withdraw`

## 7) Rollout Plan

1. **Foundation**
   - Auth, profiles, stream creation, viewer join.
2. **Monetization**
   - Coins purchase, gift flow, subscriptions, ledger integrity checks.
3. **Payouts + Compliance**
   - KYC, payout requests, risk scoring, admin review queue.
4. **Scale**
   - Sharding strategy, CDN, observability dashboards, incident playbooks.
