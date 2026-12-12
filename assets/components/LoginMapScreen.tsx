import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, FlatList, TouchableOpacity, ActivityIndicator, Alert, Animated, PanResponder, StyleSheet } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import MapView, { Marker, Circle } from "react-native-maps";
import * as Location from "expo-location";
import { Ionicons } from "@expo/vector-icons";
import axios from "axios";
import API from "../../config/api";

type Login = {
  id: number;
  created_at: string;
  ip_address: string;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
};

const BLUE = "#3498DB";
const PERIODS = [
  { label: "7 giorni", days: 7 },
  { label: "30 giorni", days: 30 },
  { label: "Tutto", days: 0 },
];
const PADDING = { top: 70, right: 50, bottom: 50, left: 50 };

// Raggruppa gli accessi vicini (celle di circa 100 m)
const placeKey = (l: Login) =>
  l.latitude === null || l.longitude === null ? null : `${l.latitude.toFixed(3)},${l.longitude.toFixed(3)}`;

const formatDate = (iso: string) =>
  new Date(iso).toLocaleString("it-IT", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

const heatColor = (ratio: number, alpha: number) =>
  `rgba(${ratio > 0.66 ? "231,76,60" : ratio > 0.33 ? "243,156,18" : "46,204,113"},${alpha})`;

const LoginMapScreen = () => {
  const [logins, setLogins] = useState<Login[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [days, setDays] = useState(0);
  const [heatmap, setHeatmap] = useState(false);
  const [satellite, setSatellite] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [ready, setReady] = useState(false);
  const map = useRef<MapView>(null);
  const HANDLE = 44;
  const [boxHeight, setBoxHeight] = useState(0);
  const [level, setLevel] = useState(1); // 0 chiuso, 1 metà, 2 quasi tutto schermo
  const height = useRef(new Animated.Value(0)).current;
  const sheet = useRef({ snaps: [HANDLE, HANDLE, HANDLE], level: 1, current: 0, start: 0 }).current;

  const snapTo = (next: number) => {
    sheet.level = next;
    setLevel(next);
    Animated.spring(height, { toValue: sheet.snaps[next], useNativeDriver: false, bounciness: 4 }).start();
  };

  useEffect(() => {
    const id = height.addListener(({ value }) => (sheet.current = value));
    return () => height.removeListener(id);
  }, []);

  useEffect(() => {
    if (!boxHeight) return;
    sheet.snaps = [HANDLE, boxHeight * 0.55, boxHeight * 0.88];
    height.setValue(sheet.snaps[sheet.level]);
  }, [boxHeight]);

  // Il pannello segue il dito e al rilascio si aggancia alla posizione più vicina
  const drag = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dy) > 6 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        height.stopAnimation();
        sheet.start = sheet.current;
      },
      onPanResponderMove: (_, g) => {
        height.setValue(Math.min(sheet.snaps[2], Math.max(HANDLE, sheet.start - g.dy)));
      },
      onPanResponderRelease: (_, g) => {
        if (Math.abs(g.dy) < 6) return snapTo(sheet.level === 0 ? 1 : 0);
        const target = sheet.start - g.dy - g.vy * 180; // tiene conto della velocità del gesto
        const distances = sheet.snaps.map((snap) => Math.abs(snap - target));
        snapTo(distances.indexOf(Math.min(...distances)));
      },
    })
  ).current;

  const request = async (method: "get" | "delete") => {
    const token = await AsyncStorage.getItem("authToken");
    return axios.request({ method, url: `${API.BASE_URL}/api/v1/logins`, headers: { "x-access-token": token } });
  };

  const load = useCallback(async () => {
    try {
      setLogins((await request("get")).data);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const visible = useMemo(
    () => logins.filter((l) => !days || Date.now() - new Date(l.created_at).getTime() <= days * 86400000),
    [logins, days]
  );
  const located = useMemo(() => visible.filter((l) => placeKey(l)), [visible]);

  const places = useMemo(() => {
    const groups: Record<string, { key: string; latitude: number; longitude: number; count: number }> = {};
    located.forEach((l) => {
      const key = placeKey(l)!;
      groups[key] = groups[key] || { key, latitude: l.latitude!, longitude: l.longitude!, count: 0 };
      groups[key].count++;
    });
    return Object.values(groups).sort((a, b) => b.count - a.count);
  }, [located]);
  const maxCount = places[0]?.count || 1;

  // Nomi delle località, per i 20 luoghi più frequenti
  useEffect(() => {
    let active = true;
    (async () => {
      for (const p of places.slice(0, 20)) {
        if (names[p.key]) continue;
        try {
          const [a] = await Location.reverseGeocodeAsync(p);
          const name = a && [a.street, a.city, a.isoCountryCode].filter(Boolean).join(", ");
          if (!active) return;
          if (name) setNames((n) => ({ ...n, [p.key]: name }));
        } catch {
          return;
        }
      }
    })();
    return () => { active = false; };
  }, [places]);

  const fitAll = useCallback(() => {
    if (!places.length) return;
    if (places.length === 1) {
      map.current?.animateToRegion({ ...places[0], latitudeDelta: 0.02, longitudeDelta: 0.02 });
    } else {
      map.current?.fitToCoordinates(places, { edgePadding: PADDING, animated: true });
    }
  }, [places]);

  useEffect(() => { if (ready) fitAll(); }, [ready, fitAll]);

  const focus = (l: Login) => {
    setSelected(l.id);
    if (placeKey(l)) {
      map.current?.animateToRegion({ latitude: l.latitude!, longitude: l.longitude!, latitudeDelta: 0.005, longitudeDelta: 0.005 });
    }
  };

  const confirmDelete = () =>
    Alert.alert("Cancella cronologia", "Eliminare tutti gli accessi salvati?", [
      { text: "Annulla", style: "cancel" },
      {
        text: "Elimina",
        style: "destructive",
        onPress: async () => {
          try {
            await request("delete");
            setLogins([]);
          } catch {
            Alert.alert("Errore", "Cancellazione non riuscita");
          }
        },
      },
    ]);

  if (loading) return <ActivityIndicator size="large" color={BLUE} style={styles.fill} />;
  if (error)
    return (
      <TouchableOpacity style={styles.center} onPress={load}>
        <Text style={styles.muted}>Impossibile caricare gli accessi. Tocca per riprovare.</Text>
      </TouchableOpacity>
    );

  const stats = [
    { label: "Accessi", value: visible.length },
    { label: "Luoghi", value: places.length },
    { label: "Indirizzi IP", value: new Set(visible.map((l) => l.ip_address)).size },
  ];

  const tool = (icon: keyof typeof Ionicons.glyphMap, onPress: () => void, active = false) => (
    <TouchableOpacity style={[styles.tool, active && styles.active]} onPress={onPress}>
      <Ionicons name={icon} size={22} color={active ? "#fff" : BLUE} />
    </TouchableOpacity>
  );

  return (
    <View style={styles.fill} onLayout={(e) => setBoxHeight(e.nativeEvent.layout.height)}>
      <View style={styles.fill}>
        <MapView
          ref={map}
          style={styles.fill}
          // tiene i punti inquadrati nella parte di mappa non coperta dal pannello
          mapPadding={{ top: 0, left: 0, right: 0, bottom: level === 0 ? HANDLE : boxHeight * 0.55 }}
          mapType={satellite ? "hybrid" : "standard"}
          onMapReady={() => setReady(true)}
        >
          {heatmap
            ? places.map((p) =>
                [320, 200, 90].map((radius, i) => (
                  <Circle
                    key={`${p.key}-${radius}`}
                    center={p}
                    radius={radius}
                    strokeWidth={0}
                    fillColor={heatColor(p.count / maxCount, 0.18 + i * 0.12)}
                  />
                ))
              )
            : located.map((l) => (
                <Marker
                  key={`${l.id}-${l.id === selected}`}
                  coordinate={{ latitude: l.latitude!, longitude: l.longitude! }}
                  pinColor={l.id === selected ? "orange" : l.id === located[0].id ? "green" : "red"}
                  title={formatDate(l.created_at)}
                  description={names[placeKey(l)!] || `IP ${l.ip_address}`}
                  onPress={() => setSelected(l.id)}
                />
              ))}
        </MapView>
        <View style={styles.tools}>
          {tool("flame", () => setHeatmap(!heatmap), heatmap)}
          {tool("layers", () => setSatellite(!satellite), satellite)}
          {tool("scan", fitAll)}
        </View>
        {heatmap && <Text style={styles.legend}>🟢 rari   🟠 frequenti   🔴 abituali</Text>}
      </View>

      <Animated.View style={[styles.sheet, { height }]}>
      <View {...drag.panHandlers}>
      <View style={styles.handle}>
        <View style={styles.grip} />
      </View>

      <View style={styles.row}>
        {PERIODS.map((p) => (
          <TouchableOpacity key={p.days} style={[styles.chip, days === p.days && styles.active]} onPress={() => setDays(p.days)}>
            <Text style={days === p.days ? styles.activeText : styles.chipText}>{p.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <View style={styles.row}>
        {stats.map((s) => (
          <View key={s.label} style={styles.stat}>
            <Text style={styles.statValue}>{s.value}</Text>
            <Text style={styles.muted}>{s.label}</Text>
          </View>
        ))}
      </View>
      </View>

      <FlatList
        style={styles.fill}
        data={visible}
        keyExtractor={(l) => String(l.id)}
        extraData={[selected, names]}
        ListEmptyComponent={<Text style={[styles.muted, styles.empty]}>Nessun accesso nel periodo</Text>}
        ListFooterComponent={
          logins.length ? (
            <TouchableOpacity onPress={confirmDelete}>
              <Text style={styles.delete}>Cancella tutta la cronologia</Text>
            </TouchableOpacity>
          ) : undefined
        }
        renderItem={({ item }) => {
          const key = placeKey(item);
          return (
            <TouchableOpacity style={[styles.card, item.id === selected && styles.selected]} onPress={() => focus(item)}>
              <Ionicons name={key ? "location" : "location-outline"} size={24} color={key ? BLUE : "#95A5A6"} />
              <View style={styles.info}>
                <Text style={styles.title}>
                  {key ? names[key] || `${item.latitude!.toFixed(5)}, ${item.longitude!.toFixed(5)}` : "Posizione non disponibile"}
                </Text>
                <Text style={styles.muted}>{formatDate(item.created_at)}</Text>
                <Text style={styles.muted}>
                  IP {item.ip_address}
                  {item.accuracy ? `  ·  precisione ±${Math.round(item.accuracy)} m` : ""}
                </Text>
              </View>
            </TouchableOpacity>
          );
        }}
      />
      </Animated.View>
    </View>
  );
};

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0, overflow: "hidden", backgroundColor: "#F4F6F7", borderTopLeftRadius: 22, borderTopRightRadius: 22, elevation: 12, shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: -3 } },
  handle: { height: 44, alignItems: "center", justifyContent: "center" },
  grip: { width: 44, height: 5, borderRadius: 3, backgroundColor: "#BDC3C7" },
  tools: { position: "absolute", top: 12, right: 12, gap: 8 },
  tool: { backgroundColor: "#fff", padding: 10, borderRadius: 12, elevation: 4, shadowOpacity: 0.15, shadowRadius: 4, shadowOffset: { width: 0, height: 2 } },
  legend: { position: "absolute", top: 12, left: 12, backgroundColor: "#fff", color: "#2C3E50", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, overflow: "hidden", fontSize: 12 },
  row: { flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingTop: 10 },
  chip: { flex: 1, alignItems: "center", paddingVertical: 7, borderRadius: 18, borderWidth: 1, borderColor: BLUE },
  chipText: { color: BLUE, fontWeight: "600" },
  active: { backgroundColor: BLUE },
  activeText: { color: "#fff", fontWeight: "600" },
  stat: { flex: 1, alignItems: "center", backgroundColor: "#fff", borderRadius: 12, padding: 8, marginBottom: 8 },
  statValue: { fontSize: 20, fontWeight: "700", color: "#2C3E50" },
  card: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: "#fff", marginHorizontal: 12, marginBottom: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: "transparent" },
  selected: { borderColor: BLUE },
  info: { flex: 1 },
  title: { fontWeight: "600", color: "#2C3E50", marginBottom: 2 },
  muted: { color: "#7F8C8D", fontSize: 12, textAlign: "left" },
  empty: { textAlign: "center", marginTop: 20 },
  delete: { color: "#E74C3C", textAlign: "center", padding: 16 },
});

export default LoginMapScreen;