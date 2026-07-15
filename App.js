import React, { useEffect, useMemo, useRef, useState } from "react";
import { SafeAreaView, ScrollView, StatusBar, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";

const API_BASE = "http://localhost:4000";
const WS_BASE = "ws://localhost:4000/realtime";

const giftOptions = [
  { id: "rose", name: "Rose", coins: 20 },
  { id: "coffee", name: "Coffee", coins: 80 },
  { id: "crown", name: "Crown", coins: 400 }
];

export default function App() {
  const [role, setRole] = useState("viewer");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [verifyChannel, setVerifyChannel] = useState("email");
  const [verifyCode, setVerifyCode] = useState("");
  const [resetUsername, setResetUsername] = useState("");
  const [resetCode, setResetCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [token, setToken] = useState("");
  const [refreshToken, setRefreshToken] = useState("");
  const [currentUser, setCurrentUser] = useState(null);
  const [tab, setTab] = useState("home");
  const [streamTitle, setStreamTitle] = useState("Downtown IRL");
  const [activeStream, setActiveStream] = useState(null);
  const [viewerCoins, setViewerCoins] = useState(1200);
  const [wallet, setWallet] = useState({
    grossUSD: 0,
    platformFeeUSD: 0,
    netUSD: 0,
    pendingWithdrawalUSD: 0,
    availableUSD: 0
  });
  const [events, setEvents] = useState([]);
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [liveStreams, setLiveStreams] = useState([]);
  const [selectedLive, setSelectedLive] = useState(null);
  const socketRef = useRef(null);
  const isRefreshingRef = useRef(false);

  const canWithdraw = wallet.availableUSD > 0;

  const roleTabs = useMemo(() => {
    return role === "streamer" ? ["home", "go-live", "wallet"] : ["home", "watch", "wallet"];
  }, [role]);

  const refreshAccessToken = async () => {
    if (!refreshToken || isRefreshingRef.current) return false;
    isRefreshingRef.current = true;
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token || !data.refreshToken) {
        throw new Error(data.error || "refresh failed");
      }
      setToken(data.token);
      setRefreshToken(data.refreshToken);
      if (data.user) setCurrentUser(data.user);
      return { ok: true, token: data.token };
    } catch {
      setToken("");
      setRefreshToken("");
      setCurrentUser(null);
      return { ok: false, token: "" };
    } finally {
      isRefreshingRef.current = false;
    }
  };

  const authedFetch = async (path, options = {}, didRetry = false, tokenOverride = "") => {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    const authToken = tokenOverride || token;
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !didRetry && refreshToken) {
      const refreshed = await refreshAccessToken();
      if (refreshed.ok) {
        return authedFetch(path, options, true, refreshed.token);
      }
    }
    if (!res.ok) {
      throw new Error(data.error || `Request failed: ${res.status}`);
    }
    return data;
  };

  const addEvent = (text) => {
    const time = new Date().toLocaleTimeString();
    setEvents((prev) => [`${time} - ${text}`, ...prev].slice(0, 20));
  };

  const loadWallet = async () => {
    if (!token) return;
    try {
      const data = await authedFetch("/wallet");
      setWallet(data);
    } catch (e) {
      addEvent(`Wallet error: ${e.message}`);
    }
  };

  const loadLiveStreams = async () => {
    try {
      const items = await authedFetch("/streams/live");
      setLiveStreams(items);
      if (!selectedLive && items.length > 0) setSelectedLive(items[0]);
    } catch (e) {
      addEvent(`Live streams error: ${e.message}`);
    }
  };

  useEffect(() => {
    if (!token) return;
    loadWallet();
    loadLiveStreams();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    if (!token) return;
    const ws = new WebSocket(WS_BASE);
    socketRef.current = ws;
    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload.type) addEvent(`Realtime: ${payload.type}`);
        if (payload.type === "STREAM_STARTED" || payload.type === "STREAM_ENDED") {
          loadLiveStreams();
        }
      } catch {
        addEvent("Realtime parse error.");
      }
    };
    ws.onerror = () => addEvent("Realtime connection error.");
    return () => {
      ws.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const register = async () => {
    try {
      const data = await authedFetch("/auth/register", {
        method: "POST",
        body: JSON.stringify({ username, password, email, phone, role })
      });
      setToken(data.token);
      setRefreshToken(data.refreshToken || "");
      setCurrentUser(data.user);
      addEvent(`Registered as ${data.user.username}`);
      if (data.verification?.email?.delivered) addEvent("Email verification code sent.");
      if (data.verification?.phone?.delivered) addEvent("Phone verification code sent.");
      if (data.verification?.email?.code) addEvent(`Email verification code: ${data.verification.email.code}`);
      if (data.verification?.phone?.code) addEvent(`Phone verification code: ${data.verification.phone.code}`);
    } catch (e) {
      addEvent(`Register failed: ${e.message}`);
    }
  };

  const login = async () => {
    try {
      const data = await authedFetch("/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password })
      });
      setToken(data.token);
      setRefreshToken(data.refreshToken || "");
      setCurrentUser(data.user);
      setRole(data.user.role);
      addEvent(`Logged in as ${data.user.username}`);
    } catch (e) {
      addEvent(`Login failed: ${e.message}`);
    }
  };

  const logout = async () => {
    if (token) {
      try {
        await authedFetch("/auth/logout", { method: "POST" });
      } catch {
        // If logout request fails, still clear local session.
      }
    }
    setToken("");
    setRefreshToken("");
    setCurrentUser(null);
    setActiveStream(null);
    setLiveStreams([]);
    setSelectedLive(null);
    setWallet({
      grossUSD: 0,
      platformFeeUSD: 0,
      netUSD: 0,
      pendingWithdrawalUSD: 0,
      availableUSD: 0
    });
    addEvent("Logged out.");
  };

  const requestVerificationCode = async () => {
    if (!token) {
      addEvent("Login first.");
      return;
    }
    try {
      const data = await authedFetch("/auth/verification/request", {
        method: "POST",
        body: JSON.stringify({ channel: verifyChannel })
      });
      if (data.delivered) {
        addEvent(`${verifyChannel} verification code sent.`);
      } else if (data.code) {
        addEvent(`${verifyChannel} code: ${data.code}`);
      } else {
        addEvent(`${verifyChannel} code request fallback: ${data.reason || "unknown"}`);
      }
    } catch (e) {
      addEvent(`Verification request failed: ${e.message}`);
    }
  };

  const confirmVerificationCode = async () => {
    if (!token) {
      addEvent("Login first.");
      return;
    }
    if (!verifyCode.trim()) {
      addEvent("Enter verification code.");
      return;
    }
    try {
      await authedFetch("/auth/verification/confirm", {
        method: "POST",
        body: JSON.stringify({ channel: verifyChannel, code: verifyCode.trim() })
      });
      setVerifyCode("");
      addEvent(`${verifyChannel} verified.`);
      const me = await authedFetch("/me");
      setCurrentUser(me);
    } catch (e) {
      addEvent(`Verification failed: ${e.message}`);
    }
  };

  const requestPasswordReset = async () => {
    if (!resetUsername.trim()) {
      addEvent("Enter username for reset.");
      return;
    }
    try {
      const data = await authedFetch("/auth/password-reset/request", {
        method: "POST",
        body: JSON.stringify({ username: resetUsername.trim() })
      });
      if (data.delivered) {
        addEvent("Password reset code sent.");
      } else if (data.resetCode) {
        addEvent(`Password reset code: ${data.resetCode}`);
      } else {
        addEvent(`If account exists, reset request processed (${data.reason || "sent"}).`);
      }
    } catch (e) {
      addEvent(`Reset request failed: ${e.message}`);
    }
  };

  const confirmPasswordReset = async () => {
    if (!resetUsername.trim() || !resetCode.trim() || !newPassword) {
      addEvent("Enter username, reset code, and new password.");
      return;
    }
    try {
      await authedFetch("/auth/password-reset/confirm", {
        method: "POST",
        body: JSON.stringify({
          username: resetUsername.trim(),
          code: resetCode.trim(),
          newPassword
        })
      });
      setResetCode("");
      setNewPassword("");
      addEvent("Password reset successful. Login with new password.");
    } catch (e) {
      addEvent(`Reset confirm failed: ${e.message}`);
    }
  };

  const sendGift = (gift) => {
    if (!token) {
      addEvent("Login first.");
      return;
    }
    if (!selectedLive) {
      addEvent("Select a live stream first.");
      return;
    }
    if (viewerCoins < gift.coins) {
      addEvent("Not enough coins for gift.");
      return;
    }
    setViewerCoins((c) => c - gift.coins);
    authedFetch("/gifts/send", {
      method: "POST",
      body: JSON.stringify({
        streamId: selectedLive.id,
        receiverId: selectedLive.streamerId,
        coins: gift.coins
      })
    })
      .then(() => {
        addEvent(`Gift "${gift.name}" sent to ${selectedLive.streamerName}`);
        loadWallet();
      })
      .catch((e) => addEvent(`Gift failed: ${e.message}`));
  };

  const subscribeToStreamer = () => {
    if (!token) {
      addEvent("Login first.");
      return;
    }
    if (!selectedLive) {
      addEvent("Select a creator first.");
      return;
    }
    const subCoins = 700;
    if (viewerCoins < subCoins) {
      addEvent("Not enough coins for subscription.");
      return;
    }
    setViewerCoins((c) => c - subCoins);
    authedFetch("/subscriptions/create", {
      method: "POST",
      body: JSON.stringify({ creatorId: selectedLive.streamerId, usd: 7 })
    })
      .then(() => {
        addEvent(`Subscribed to ${selectedLive.streamerName}`);
        loadWallet();
      })
      .catch((e) => addEvent(`Subscription failed: ${e.message}`));
  };

  const requestWithdrawal = () => {
    if (!token) {
      addEvent("Login first.");
      return;
    }
    const amount = Number(withdrawAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      addEvent("Enter a valid withdrawal amount.");
      return;
    }
    if (amount > wallet.availableUSD) {
      addEvent("Withdrawal amount is above available balance.");
      return;
    }
    authedFetch("/wallet/withdraw", {
      method: "POST",
      body: JSON.stringify({ amountUSD: amount })
    })
      .then(() => {
        setWithdrawAmount("");
        addEvent(`Withdrawal requested: $${amount.toFixed(2)}`);
        loadWallet();
      })
      .catch((e) => addEvent(`Withdraw failed: ${e.message}`));
  };

  const toggleLive = () => {
    if (!token) {
      addEvent("Login first.");
      return;
    }
    if (!activeStream) {
      authedFetch("/streams/start", {
        method: "POST",
        body: JSON.stringify({ title: streamTitle })
      })
        .then((stream) => {
          setActiveStream(stream);
          addEvent(`Streamer started live: ${stream.title}`);
          loadLiveStreams();
        })
        .catch((e) => addEvent(`Start live failed: ${e.message}`));
      return;
    }

    authedFetch(`/streams/${activeStream.id}/end`, { method: "POST" })
      .then(() => {
        addEvent("Streamer ended live.");
        setActiveStream(null);
        loadLiveStreams();
      })
      .catch((e) => addEvent(`End live failed: ${e.message}`));
  };

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="light-content" />
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.title}>IRL Streaming App (Android + iOS)</Text>
        <Text style={styles.subtitle}>Connected to backend API + realtime events.</Text>

        <View style={styles.card}>
          <Text style={styles.label}>Select Account Mode</Text>
          <View style={styles.row}>
            <RoleButton label="Viewer" active={role === "viewer"} onPress={() => { setRole("viewer"); setTab("home"); }} />
            <RoleButton label="Streamer" active={role === "streamer"} onPress={() => { setRole("streamer"); setTab("home"); }} />
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.label}>Navigation</Text>
          <View style={styles.row}>
            {roleTabs.map((t) => (
              <TabButton key={t} label={t} active={tab === t} onPress={() => setTab(t)} />
            ))}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.h2}>Account</Text>
          <TextInput
            style={styles.input}
            value={username}
            onChangeText={setUsername}
            placeholder="Username"
            placeholderTextColor="#8ea0c8"
          />
          <TextInput
            style={styles.input}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            placeholder="Password"
            placeholderTextColor="#8ea0c8"
          />
          <TextInput
            style={styles.input}
            value={email}
            onChangeText={setEmail}
            placeholder="Email (optional)"
            placeholderTextColor="#8ea0c8"
          />
          <TextInput
            style={styles.input}
            value={phone}
            onChangeText={setPhone}
            placeholder="Phone (optional)"
            placeholderTextColor="#8ea0c8"
          />
          <View style={styles.row}>
            <ActionButton label="Register" onPress={register} kind="secondary" />
            <ActionButton label="Login" onPress={login} />
            <ActionButton label="Logout" onPress={logout} kind="secondary" />
          </View>
          <Text style={styles.muted}>
            {currentUser ? `Signed in as ${currentUser.username} (${currentUser.role})` : "Not signed in"}
          </Text>
          {currentUser && (
            <Text style={styles.muted}>
              Email verified: {currentUser.emailVerified ? "yes" : "no"} | Phone verified: {currentUser.phoneVerified ? "yes" : "no"}
            </Text>
          )}
          <View style={styles.row}>
            <RoleButton label="Verify Email" active={verifyChannel === "email"} onPress={() => setVerifyChannel("email")} />
            <RoleButton label="Verify Phone" active={verifyChannel === "phone"} onPress={() => setVerifyChannel("phone")} />
          </View>
          <TextInput
            style={styles.input}
            value={verifyCode}
            onChangeText={setVerifyCode}
            placeholder={`Enter ${verifyChannel} verification code`}
            placeholderTextColor="#8ea0c8"
          />
          <View style={styles.row}>
            <ActionButton label="Request Verification Code" onPress={requestVerificationCode} kind="secondary" />
            <ActionButton label="Confirm Verification" onPress={confirmVerificationCode} />
          </View>
          <TextInput
            style={styles.input}
            value={resetUsername}
            onChangeText={setResetUsername}
            placeholder="Reset username"
            placeholderTextColor="#8ea0c8"
          />
          <TextInput
            style={styles.input}
            value={resetCode}
            onChangeText={setResetCode}
            placeholder="Reset code"
            placeholderTextColor="#8ea0c8"
          />
          <TextInput
            style={styles.input}
            value={newPassword}
            onChangeText={setNewPassword}
            secureTextEntry
            placeholder="New password"
            placeholderTextColor="#8ea0c8"
          />
          <View style={styles.row}>
            <ActionButton label="Request Password Reset" onPress={requestPasswordReset} kind="secondary" />
            <ActionButton label="Confirm New Password" onPress={confirmPasswordReset} />
          </View>
        </View>

        {tab === "home" && (
          <View style={styles.card}>
            <Text style={styles.h2}>Platform Snapshot</Text>
            <StatLine label="Role" value={role} />
            <StatLine label="Viewer Coin Balance" value={`${viewerCoins} coins`} />
            <StatLine label="Streamer Net Earnings" value={`$${wallet.netUSD.toFixed(2)}`} />
            <StatLine label="Pending Withdrawals" value={`$${wallet.pendingWithdrawalUSD.toFixed(2)}`} />
          </View>
        )}

        {tab === "go-live" && role === "streamer" && (
          <View style={styles.card}>
            <Text style={styles.h2}>Go Live (Streamer)</Text>
            <Text style={styles.label}>Stream Title</Text>
            <TextInput
              style={styles.input}
              value={streamTitle}
              onChangeText={setStreamTitle}
              placeholder="Enter stream title"
              placeholderTextColor="#8ea0c8"
            />
            <View style={styles.row}>
              <ActionButton
                label={activeStream ? "End Live" : "Start Live"}
                onPress={toggleLive}
              />
              <ActionButton label="Refresh Wallet" onPress={loadWallet} kind="secondary" />
            </View>
            <Text style={styles.muted}>{activeStream ? "Live now" : "Currently offline"}</Text>
          </View>
        )}

        {tab === "watch" && role === "viewer" && (
          <View style={styles.card}>
            <Text style={styles.h2}>Watch & Support</Text>
            <ActionButton label="Refresh Live Streams" onPress={loadLiveStreams} kind="secondary" />
            {liveStreams.map((stream) => (
              <TouchableOpacity
                key={stream.id}
                style={[styles.streamItem, selectedLive?.id === stream.id && styles.streamItemActive]}
                onPress={() => setSelectedLive(stream)}
              >
                <Text style={styles.streamTitle}>{stream.name}</Text>
                <Text style={styles.muted}>{stream.streamerName} - LIVE</Text>
              </TouchableOpacity>
            ))}
            {liveStreams.length === 0 && <Text style={styles.muted}>No active live streams.</Text>}
            {selectedLive && <Text style={styles.label}>Send Gift to {selectedLive.streamerName}</Text>}
            <View style={styles.row}>
              {giftOptions.map((gift) => (
                <ActionButton key={gift.id} label={`${gift.name} (${gift.coins})`} onPress={() => sendGift(gift)} kind="secondary" />
              ))}
            </View>
            <ActionButton label="Subscribe Monthly (700 coins)" onPress={subscribeToStreamer} />
          </View>
        )}

        {tab === "wallet" && (
          <View style={styles.card}>
            <Text style={styles.h2}>Wallet & Payouts</Text>
            <StatLine label="Gross USD" value={`$${wallet.grossUSD.toFixed(2)}`} />
            <StatLine label="Platform Fee (20%)" value={`$${wallet.platformFeeUSD.toFixed(2)}`} />
            <StatLine label="Net USD" value={`$${wallet.netUSD.toFixed(2)}`} />
            <StatLine label="Available to Withdraw" value={`$${wallet.availableUSD.toFixed(2)}`} />
            <TextInput
              style={styles.input}
              value={withdrawAmount}
              onChangeText={setWithdrawAmount}
              keyboardType="numeric"
              placeholder="Withdrawal amount in USD"
              placeholderTextColor="#8ea0c8"
            />
            <ActionButton label="Refresh Wallet" onPress={loadWallet} kind="secondary" />
            <ActionButton label={canWithdraw ? "Request Withdrawal" : "No Balance Available"} onPress={requestWithdrawal} disabled={!canWithdraw} />
          </View>
        )}

        <View style={styles.card}>
          <Text style={styles.h2}>Activity Log</Text>
          {events.length === 0 ? <Text style={styles.muted}>No activity yet.</Text> : events.map((e, i) => <Text key={`${e}-${i}`} style={styles.log}>{e}</Text>)}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function RoleButton({ label, active, onPress }) {
  return (
    <TouchableOpacity onPress={onPress} style={[styles.pill, active && styles.pillActive]}>
      <Text style={[styles.pillText, active && styles.pillTextActive]}>{label}</Text>
    </TouchableOpacity>
  );
}

function TabButton({ label, active, onPress }) {
  return (
    <TouchableOpacity onPress={onPress} style={[styles.pill, active && styles.pillActive]}>
      <Text style={[styles.pillText, active && styles.pillTextActive]}>{label.toUpperCase()}</Text>
    </TouchableOpacity>
  );
}

function ActionButton({ label, onPress, kind = "primary", disabled = false }) {
  return (
    <TouchableOpacity
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.action,
        kind === "secondary" && styles.actionSecondary,
        disabled && styles.actionDisabled
      ]}
    >
      <Text style={styles.actionText}>{label}</Text>
    </TouchableOpacity>
  );
}

function StatLine({ label, value }) {
  return (
    <View style={styles.statLine}>
      <Text style={styles.muted}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#070b18" },
  container: { padding: 14, paddingBottom: 28, gap: 12 },
  title: { color: "#e7edff", fontSize: 24, fontWeight: "700" },
  subtitle: { color: "#9cadcf", marginTop: 4 },
  card: {
    backgroundColor: "#101830",
    borderColor: "#253457",
    borderWidth: 1,
    borderRadius: 14,
    padding: 12
  },
  h2: { color: "#e7edff", fontSize: 18, fontWeight: "700", marginBottom: 8 },
  label: { color: "#c4d1ef", marginBottom: 8, fontWeight: "600" },
  muted: { color: "#8ea0c8" },
  value: { color: "#ecf2ff", fontWeight: "700" },
  row: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  pill: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#2d406a",
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: "#0f1a33"
  },
  pillActive: { backgroundColor: "#22d3ee", borderColor: "#22d3ee" },
  pillText: { color: "#b6c5e9", fontWeight: "600" },
  pillTextActive: { color: "#071923" },
  action: {
    backgroundColor: "#34d399",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 6
  },
  actionSecondary: { backgroundColor: "#2a3b63" },
  actionDisabled: { backgroundColor: "#32405e", opacity: 0.55 },
  actionText: { color: "#f2f7ff", fontWeight: "700" },
  input: {
    borderWidth: 1,
    borderColor: "#2d406a",
    borderRadius: 10,
    backgroundColor: "#0d152b",
    color: "#eaf0ff",
    padding: 10,
    marginBottom: 8
  },
  streamItem: {
    borderColor: "#2b3f69",
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 8,
    backgroundColor: "#0e1831"
  },
  streamItemActive: {
    borderColor: "#22d3ee",
    backgroundColor: "#10243a"
  },
  streamTitle: { color: "#e9f0ff", fontWeight: "700", marginBottom: 4 },
  statLine: { flexDirection: "row", justifyContent: "space-between", marginBottom: 4 },
  log: { color: "#d7e2ff", marginBottom: 6 }
});
