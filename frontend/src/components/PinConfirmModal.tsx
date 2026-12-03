// /frontend/src/components/PinConfirmModal.tsx
// FTM, étape « Cartes et adresses » — carte de confirmation de l'épingle (maquette v4 validée le 03/12/2026).
//
// Fenêtre plein écran posée sur « Nouvelle mission » :
//   - l'épingle reste fixe au centre ; le client fait glisser la carte (aucun appel à Google) ;
//   - le quartier affiché vient de la recherche de l'adresse ; si l'épingle s'éloigne de plus
//     de « pin_move_requery_m » mètres, il est recherché à nouveau, au plus
//     « Nombre maxi de recherches adresses par épingle » fois pour cette adresse
//     (1 = une seule fois, au toucher de « Confirmer ce point ») ;
//   - « ◎ » recentre sur la position du téléphone (gratuit) ;
//   - messages : point appris, secours, client freiné (orange), client bloqué (rouge).
// Carte Google standard : pas de Map ID ni de Street View (facturés, décision du 03/12/2026).

import React, { useEffect, useRef, useState } from 'react';
import { Modal, View, Text, TouchableOpacity, ActivityIndicator, StyleSheet } from 'react-native';
import MapView, { PROVIDER_GOOGLE, Region } from 'react-native-maps';
import { COLORS, SPACING, BORDER_RADIUS } from '../constants/theme';
import {
  GeoPoint,
  MapNotice,
  MapSettings,
  distanceM,
  findDistrict,
  currentPosition,
  formatUntil,
} from '../services/mapsService';

export type PinResult = { point: GeoPoint; district: string | null; requeryUsed: number };

type Props = {
  visible: boolean;
  which: 'pickup' | 'dropoff';
  address: string;
  city: string;
  initial: GeoPoint;
  initialDistrict: string | null;
  // la carte s'ouvre de plus loin quand le point est le centre de la ville (secours)
  wideView: boolean;
  notice: MapNotice | null;
  settings: MapSettings;
  requeryUsed: number;
  onConfirm: (result: PinResult) => void;
  onCancel: () => void;
};

const NEAR = 0.006;
const WIDE = 0.06;

export default function PinConfirmModal(props: Props) {
  const { visible, which, address, city, initial, initialDistrict, wideView, settings, onConfirm, onCancel } = props;
  const mapRef = useRef<MapView>(null);
  const [center, setCenter] = useState<GeoPoint>(initial);
  // point où le quartier affiché a été établi, et ce quartier
  const [searchedAt, setSearchedAt] = useState<GeoPoint>(initial);
  const [district, setDistrict] = useState<string | null>(initialDistrict);
  const [used, setUsed] = useState(props.requeryUsed);
  const [notice, setNotice] = useState<MapNotice | null>(props.notice);
  const [busy, setBusy] = useState(false);

  // Nouvelle ouverture : on repart des valeurs données par l'écran
  useEffect(() => {
    if (!visible) return;
    setCenter(initial);
    setSearchedAt(initial);
    setDistrict(initialDistrict);
    setUsed(props.requeryUsed);
    setNotice(props.notice);
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const max = Math.max(0, Math.floor(settings.pinRequeryMax));
  const moved = distanceM(center, searchedAt) > settings.pinMoveRequeryM;

  // Recherche pendant le déplacement : seulement si le réglage vaut 2 ou 3 (la dernière est
  // gardée pour la confirmation)
  const onRegionChangeComplete = async (r: Region) => {
    const c = { lat: r.latitude, lng: r.longitude };
    setCenter(c);
    if (busy || max < 2 || used >= max - 1) return;
    if (distanceM(c, searchedAt) <= settings.pinMoveRequeryM) return;
    setBusy(true);
    const res = await findDistrict(c, city);
    setUsed((u) => u + 1);
    setSearchedAt(c);
    setDistrict(res.district);
    if (res.notice) setNotice(res.notice);
    setBusy(false);
  };

  const confirm = async () => {
    if (busy) return;
    let finalDistrict = district;
    let finalUsed = used;
    if (distanceM(center, searchedAt) > settings.pinMoveRequeryM) {
      if (used < max) {
        setBusy(true);
        const res = await findDistrict(center, city);
        finalUsed = used + 1;
        finalDistrict = res.district;
        setBusy(false);
      } else {
        // plus de recherche permise : le quartier de départ serait faux, la ville seule sera montrée
        finalDistrict = null;
      }
    }
    onConfirm({ point: center, district: finalDistrict, requeryUsed: finalUsed });
  };

  const recenter = async () => {
    const p = await currentPosition();
    if (!p) return;
    mapRef.current?.animateToRegion({ latitude: p.lat, longitude: p.lng, latitudeDelta: NEAR, longitudeDelta: NEAR }, 400);
  };

  const label = which === 'pickup' ? '📍 CHARGEMENT' : '🏁 LIVRAISON';
  const place = moved
    ? max === 0 || used >= max
      ? `Quartier non précisé, ${city}`
      : 'Quartier précisé à la confirmation'
    : district
      ? `${district}, ${city}`
      : city;

  const hint =
    notice?.kind === 'learned'
      ? 'Un seul toucher suffit.'
      : notice
        ? 'La carte est centrée sur la ville choisie.'
        : "Faites glisser la carte : l'épingle reste au centre.";

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel}>
      <View style={styles.root}>
        <MapView
          ref={mapRef}
          style={StyleSheet.absoluteFill}
          provider={PROVIDER_GOOGLE}
          initialRegion={{
            latitude: initial.lat,
            longitude: initial.lng,
            latitudeDelta: wideView ? WIDE : NEAR,
            longitudeDelta: wideView ? WIDE : NEAR,
          }}
          onRegionChangeComplete={onRegionChangeComplete}
          toolbarEnabled={false}
          showsMyLocationButton={false}
          showsIndoors={false}
          rotateEnabled={false}
          pitchEnabled={false}
        />

        <View style={styles.banner}>
          <Text style={styles.bannerLabel}>{label} — placez l'épingle sur le lieu exact</Text>
          <Text style={styles.bannerAddress} numberOfLines={2}>
            {address}, {city}
          </Text>
        </View>

        {notice && <NoticeBox notice={notice} />}

        {/* Épingle fixe au centre (ne gêne pas les gestes sur la carte) */}
        <View pointerEvents="none" style={styles.pinWrap}>
          <Text style={styles.pin}>📍</Text>
          <View style={styles.pinShadow} />
          <View style={styles.placeTag}>
            <Text style={styles.placeText}>{place}</Text>
          </View>
        </View>

        <TouchableOpacity style={styles.gps} onPress={recenter} accessibilityLabel="Recentrer sur ma position">
          <Text style={styles.gpsText}>◎</Text>
        </TouchableOpacity>

        <View style={styles.bottom}>
          <Text style={styles.hint}>{hint}</Text>
          <TouchableOpacity style={styles.okButton} onPress={confirm} disabled={busy}>
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.okText}>Confirmer ce point</Text>}
          </TouchableOpacity>
          <TouchableOpacity style={styles.backButton} onPress={onCancel} disabled={busy}>
            <Text style={styles.backText}>Retour</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

// Textes courts validés le 03/12/2026
function NoticeBox({ notice }: { notice: MapNotice }) {
  if (notice.kind === 'learned') {
    return (
      <View style={[styles.notice, styles.noticeBlue]}>
        <Text style={styles.noticeBlueText}>✅ Point utilisé lors de vos missions précédentes. Vous pouvez encore le déplacer.</Text>
      </View>
    );
  }
  if (notice.kind === 'secours') {
    return (
      <View style={[styles.notice, styles.noticeOrange]}>
        <Text style={styles.noticeOrangeText}>
          ⚠️ Adresse non trouvée sur la carte : déplacez la carte pour placer l'épingle sur le lieu exact.
        </Text>
      </View>
    );
  }
  if (notice.kind === 'throttled') {
    return (
      <View style={[styles.notice, styles.noticeOrange]}>
        <Text style={[styles.noticeOrangeText, styles.bold]}>
          ⚠️ Recherche d'adresse en pause jusqu'à {formatUntil(notice.until, false)}
        </Text>
        <Text style={styles.noticeOrangeText}>
          Trop de recherches en moins d'une heure. Placez l'épingle vous-même en déplaçant la carte.
        </Text>
        <Text style={styles.noticeOrangeText}>
          À éviter : relancer la même recherche. Vérifiez l'adresse et la ville avant de chercher.
        </Text>
      </View>
    );
  }
  return (
    <View style={[styles.notice, styles.noticeRed]}>
      <Text style={[styles.noticeRedText, styles.bold]}>
        ⛔ Recherche d'adresse suspendue jusqu'au {formatUntil(notice.until, true)}
      </Text>
      <Text style={styles.noticeRedText}>
        Trop de recherches répétées en 24 heures. Placez l'épingle vous-même en déplaçant la carte ; « Mes adresses » reste disponible.
      </Text>
      <Text style={styles.noticeRedText}>
        À éviter : relancer la même recherche. Vérifiez l'adresse et la ville avant de chercher.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#E8EAED' },
  banner: {
    position: 'absolute',
    top: SPACING.lg,
    left: SPACING.sm,
    right: SPACING.sm,
    backgroundColor: COLORS.surface,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.sm,
    elevation: 4,
  },
  bannerLabel: { color: COLORS.primary, fontWeight: '700', fontSize: 13 },
  bannerAddress: { color: COLORS.text, fontSize: 14, marginTop: 2 },
  notice: {
    position: 'absolute',
    top: SPACING.lg + 70,
    left: SPACING.sm,
    right: SPACING.sm,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.sm,
    borderWidth: 1,
  },
  noticeBlue: { backgroundColor: '#E7F0FB', borderColor: '#9CC0EA' },
  noticeBlueText: { color: '#0B3D75', fontSize: 13 },
  noticeOrange: { backgroundColor: '#FFF4E0', borderColor: '#F39C12' },
  noticeOrangeText: { color: '#7A4A00', fontSize: 13, marginBottom: 2 },
  noticeRed: { backgroundColor: '#FDECEE', borderColor: '#DC3545' },
  noticeRedText: { color: '#8A1C27', fontSize: 13, marginBottom: 2 },
  bold: { fontWeight: '700' },
  pinWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // la pointe de l'épingle est au centre exact de la carte
  pin: { fontSize: 40, marginBottom: 40 },
  pinShadow: {
    position: 'absolute',
    width: 12,
    height: 5,
    borderRadius: 6,
    backgroundColor: 'rgba(0,0,0,0.3)',
  },
  placeTag: {
    position: 'absolute',
    top: '50%',
    marginTop: 12,
    backgroundColor: 'rgba(26,26,46,0.85)',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  placeText: { color: '#fff', fontSize: 13 },
  gps: {
    position: 'absolute',
    right: SPACING.md,
    bottom: 190,
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: COLORS.surface,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
  },
  gpsText: { fontSize: 24, color: COLORS.primary },
  bottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: COLORS.surface,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: SPACING.md,
    elevation: 8,
  },
  hint: { textAlign: 'center', color: COLORS.textSecondary, fontSize: 13, marginBottom: SPACING.sm },
  okButton: {
    backgroundColor: COLORS.success,
    borderRadius: BORDER_RADIUS.md,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  okText: { color: '#fff', fontSize: 17, fontWeight: '700' },
  backButton: {
    marginTop: SPACING.sm,
    borderWidth: 1,
    borderColor: COLORS.primary,
    borderRadius: BORDER_RADIUS.md,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backText: { color: COLORS.primary, fontSize: 15, fontWeight: '700' },
});
