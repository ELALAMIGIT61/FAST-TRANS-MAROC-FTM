import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Switch,
  ActivityIndicator,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  BackHandler,
} from 'react-native';
import { showMessage, confirmAction } from '../../utils/dialogs';
import { COLORS, FONTS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { getClientCurrentLocation, reverseGeocode } from '../../services/locationService';
import { createMission, VehicleCategory } from '../../services/missionService';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import NotificationBell from '../../components/NotificationBell';
import { signOutAndUnregisterDevice as handleSignOut } from '../../services/pushSetup';
import DateTimeField, { formatMissionDateTime } from '../../components/DateTimeField';
import { useFocusEffect } from '@react-navigation/native';
import { supabase } from '../../lib/supabaseClient';
import CityPicker from '../../components/CityPicker';
import { findCity } from '../../constants/moroccoCities';
import { MAX_LOAD_KG, parseQuantity } from '../../utils/cargo';
import { VEHICLE_CATEGORIES, formatKg } from '../../constants/vehicleCategories';
import { usePendingNavigation } from '../../hooks/usePendingNavigation';
import { ensureGeocodingPermission, districtAt } from '../../services/geocodingService';
// Etape « Cartes et adresses » : carte de confirmation de l'epingle (maquette v4 du 03/12/2026)
import PinConfirmModal, { PinResult } from '../../components/PinConfirmModal';
import {
  GeoPoint,
  MapNotice,
  MapSettings,
  DEFAULT_MAP_SETTINGS,
  getMapSettings,
  findAddress,
  distanceM,
  currentPosition,
  prepareRoadDistance,
  ensureLocationPermission,
} from '../../services/mapsService';
import { getCommissionAmounts, DEFAULT_COMMISSION_AMOUNTS, cleanServerMessage } from '../../services/settingsService';
import { SavedAddress, listSavedAddresses, markSavedAddressUsed } from '../../services/savedAddressService';
import SavedAddressList from '../../components/SavedAddressList';

type RootStackParamList = {
  CreateMission: { clientProfileId: string };
  MissionTracking: { mission: Record<string, unknown> };
  Rating: { mission: Record<string, unknown> };
};

type Props = NativeStackScreenProps<RootStackParamList, 'CreateMission'>;

// Migration 093 : les 3 categories de VUL viennent du fichier commun ; charge utile
// indiquee au client a cote du nom (maquette v3).
const VEHICLE_OPTIONS: { key: VehicleCategory; label: string; commission: number; icon: string; description: string }[] =
  VEHICLE_CATEGORIES.map((c) => ({
    key: c.code, label: c.label, commission: c.defaultCommission, icon: c.icon, description: c.description,
  }));

export default function CreateMissionScreen({ route, navigation }: Props) {
  const { clientProfileId } = route.params;
  // A1 (migration 073) : montants de commission en vigueur, lus sur le serveur
  // (reglables par l'admin) ; valeurs de depart affichees en attendant.
  const [commissions, setCommissions] = useState(DEFAULT_COMMISSION_AMOUNTS);
  useEffect(() => {
    let active = true;
    getCommissionAmounts().then(({ amounts }) => {
      if (active && amounts && Object.keys(amounts).length > 0) setCommissions({ ...DEFAULT_COMMISSION_AMOUNTS, ...amounts });
    });
    return () => {
      active = false;
    };
  }, []);
  // A1 (correction 31) : ecran demande par une notification (offres, suivi, notation)
  usePendingNavigation(
    route.params as unknown as Record<string, unknown>,
    navigation as unknown as Parameters<typeof usePendingNavigation>[1]
  );

  // A1 (correction 20) : missions du client encore ouvertes (en attente, conclues
  // ou en cours), pour pouvoir y revenir apres une fermeture de l'application.
  const [openMissions, setOpenMissions] = useState<Record<string, unknown>[]>([]);

  useFocusEffect(
    useCallback(() => {
      if (!clientProfileId) return;
      let cancelled = false;
      (async () => {
        // A1 (migration 077) : bouton « Noter » seulement pendant le delai
        // pour noter (7 jours apres la fin de la mission, reglable)
        const { data: windowDays } = await supabase.rpc('rating_window_days');
        const days = Number(windowDays) > 0 ? Number(windowDays) : 7;
        const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
        const { data, error } = await supabase
          .from('missions')
          .select('*')
          .eq('client_id', clientProfileId)
          // A1 F8 : aussi les missions terminees pas encore notees (bouton « Noter »)
          .or(`status.in.(pending,accepted,in_progress),and(status.eq.completed,client_rating.is.null,completed_at.gte."${cutoff}")`)
          .order('created_at', { ascending: false })
          .limit(5);
        if (cancelled) return;
        if (error) {
          console.log('[FTM-DEBUG] Client - Open missions read failed', { error: error.message });
          return;
        }
        setOpenMissions((data as Record<string, unknown>[]) ?? []);
      })();
      return () => {
        cancelled = true;
      };
    }, [clientProfileId])
  );

  const missionStatusLabel = (status: unknown) =>
    status === 'completed'
      ? '🏁 Terminée'
      : status === 'in_progress'
        ? '🚚 En cours'
        : status === 'accepted'
          ? '✅ Chauffeur trouvé'
          : '⏳ Recherche de chauffeur';

  // A1 (correction 15) : pickupCoords n'est rempli que par « Ma position actuelle ».
  // Toute adresse tapee est situee a l'envoi a partir du texte (adresse + ville).
  const [pickupCoords, setPickupCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [pickupAddress, setPickupAddress] = useState('');
  const [pickupCity, setPickupCity] = useState('');
  const [dropoffAddress, setDropoffAddress] = useState('');
  const [dropoffCity, setDropoffCity] = useState('');
  // Lot 5 (C1) : repere facultatif du depart et de l'arrivee (200 caracteres au
  // plus) ; le serveur le range avec l'adresse exacte (migration 078).
  const [pickupLandmark, setPickupLandmark] = useState('');
  const [dropoffLandmark, setDropoffLandmark] = useState('');
  // Lot 5 (C3) : adresses enregistrees (« Mes adresses »). L'adresse choisie est
  // gardee tant que le client ne modifie ni l'adresse ni la ville ; son point
  // precis, s'il existe, remplace alors la localisation a partir du texte.
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [savedListFor, setSavedListFor] = useState<'pickup' | 'dropoff' | null>(null);
  const [pickupSaved, setPickupSaved] = useState<SavedAddress | null>(null);
  const [dropoffSaved, setDropoffSaved] = useState<SavedAddress | null>(null);
  const [scheduledPickupTime, setScheduledPickupTime] = useState<Date | null>(null);
  const [vehicleCategory, setVehicleCategory] = useState<VehicleCategory | null>(null);
  const [needsLoading, setNeedsLoading] = useState(false);
  const [description, setDescription] = useState('');
  const [negotiatedPrice, setNegotiatedPrice] = useState('');
  // A1 F6 : poids et volume, facultatifs pour toutes les categories (migration 093)
  const [cargoWeight, setCargoWeight] = useState('');
  const [cargoVolume, setCargoVolume] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  // Etape « Cartes et adresses » : chaque point est confirme sur la carte avant « Suivant ».
  // Un point confirme est efface des que l'adresse, la ville ou la source change.
  // Carte de confirmation v5 (04/12/2026) : le point garde aussi son adresse courte,
  // l'adresse complete de Google et le point de reference de l'adresse ecrite (null si
  // l'adresse ecrite n'a pas ete trouvee) pour la note orange.
  type PinState = {
    point: GeoPoint;
    district: string | null;
    formatted: string | null;
    addressShort: string | null;
    ref: GeoPoint | null;
    // Maquette v6 : adresse ecrite tiree du point (remplie ou remplacee) : la corriger
    // n'efface pas le point
    keepOnEdit: boolean;
  };
  // Maquette v6 (vue 15) : « Adresse remplie d'après le point. Vous pouvez la corriger. »
  const [pickupAuto, setPickupAuto] = useState(false);
  const [dropoffAuto, setDropoffAuto] = useState(false);
  const [mapSettings, setMapSettings] = useState<MapSettings>(DEFAULT_MAP_SETTINGS);
  const [pickupPin, setPickupPin] = useState<PinState | null>(null);
  const [dropoffPin, setDropoffPin] = useState<PinState | null>(null);
  // recherches du quartier deja faites pour l'adresse (« Nombre maxi de recherches adresses par epingle »)
  const [pickupRequery, setPickupRequery] = useState(0);
  const [dropoffRequery, setDropoffRequery] = useState(0);
  // « Ma position actuelle » aussi pour la livraison (decision 9.3)
  const [dropoffCoords, setDropoffCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [isLocatingDropoff, setIsLocatingDropoff] = useState(false);
  const [isSearching, setIsSearching] = useState<'pickup' | 'dropoff' | null>(null);
  const [mapFor, setMapFor] = useState<{
    which: 'pickup' | 'dropoff';
    initial: GeoPoint;
    district: string | null;
    formatted: string | null;
    ref: GeoPoint | null;
    wide: boolean;
    notice: MapNotice | null;
    // maquette v6 : carte ouverte sans adresse ecrite
    blank: boolean;
  } | null>(null);
  useEffect(() => {
    let active = true;
    getMapSettings().then((s) => {
      if (active) setMapSettings(s);
    });
    return () => {
      active = false;
    };
  }, []);
  const clearPin = useCallback((which: 'pickup' | 'dropoff') => {
    if (which === 'pickup') {
      setPickupPin(null);
      setPickupRequery(0);
      setPickupAuto(false);
    } else {
      setDropoffPin(null);
      setDropoffRequery(0);
      setDropoffAuto(false);
    }
  }, []);
  // Refonte du 25/11/2026 (fiche de travail validee le 24/11/2026) : la saisie
  // se fait en etapes sur ce meme ecran ; les informations restent en
  // memoire quand le client avance ou recule. L'envoi ne change pas.
  // Fiche du 08/12/2026 (maquette v4) : 4 etapes, l'ancienne etape « Trajet »
  // est separee en « Lieu de chargement » et « Lieu de livraison ».
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const scrollRef = useRef<ScrollView>(null);
  const goToStep = useCallback((next: 1 | 2 | 3 | 4) => {
    setStep(next);
    setSavedListFor(null);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, []);

  // Touche retour du telephone : etape precedente au lieu de quitter l'accueil.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (step > 1) {
          goToStep((step - 1) as 1 | 2 | 3);
          return true;
        }
        return false;
      });
      return () => sub.remove();
    }, [step, goToStep])
  );

  const loadSavedAddresses = useCallback(async () => {
    if (!clientProfileId) return;
    const { addresses } = await listSavedAddresses(clientProfileId);
    setSavedAddresses(addresses);
    // Adresse choisie puis renommee : nom a jour ; supprimee : plus utilisee
    setPickupSaved((cur) => (cur ? addresses.find((a) => a.id === cur.id) ?? null : null));
    setDropoffSaved((cur) => (cur ? addresses.find((a) => a.id === cur.id) ?? null : null));
  }, [clientProfileId]);

  useFocusEffect(
    useCallback(() => {
      loadSavedAddresses();
    }, [loadSavedAddresses])
  );

  const chooseSaved = (which: 'pickup' | 'dropoff', a: SavedAddress) => {
    const known = findCity(a.city);
    if (which === 'pickup') {
      setPickupAddress(a.address);
      setPickupCity(known ? known.name : a.city);
      setPickupLandmark(a.landmark ?? '');
      setPickupCoords(null);
      setPickupSaved(a);
      clearPin('pickup');
    } else {
      setDropoffAddress(a.address);
      setDropoffCity(known ? known.name : a.city);
      setDropoffLandmark(a.landmark ?? '');
      setDropoffCoords(null);
      setDropoffSaved(a);
      clearPin('dropoff');
    }
    setSavedListFor(null);
  };

  const locateClient = useCallback(async () => {
    setIsLocating(true);
    const result = await getClientCurrentLocation();
    if (result.success && result.latitude && result.longitude) {
      setPickupCoords({ lat: result.latitude, lng: result.longitude });
      setPickupSaved(null);
      clearPin('pickup');
      const geo = await reverseGeocode(result.latitude, result.longitude);
      setPickupAddress(geo.address);
      const known = findCity(geo.city);
      setPickupCity(known ? known.name : geo.city);
    } else {
      showMessage('Localisation', result.error ?? 'Erreur inconnue');
    }
    setIsLocating(false);
  }, [clearPin]);

  const locateDropoff = useCallback(async () => {
    setIsLocatingDropoff(true);
    const result = await getClientCurrentLocation();
    if (result.success && result.latitude && result.longitude) {
      setDropoffCoords({ lat: result.latitude, lng: result.longitude });
      setDropoffSaved(null);
      clearPin('dropoff');
      const geo = await reverseGeocode(result.latitude, result.longitude);
      setDropoffAddress(geo.address);
      const known = findCity(geo.city);
      setDropoffCity(known ? known.name : geo.city);
    } else {
      showMessage('Localisation', result.error ?? 'Erreur inconnue');
    }
    setIsLocatingDropoff(false);
  }, [clearPin]);

  // Session 3.4 : plus de localisation automatique a l'ouverture de la page.
  // Le client la demande lui-meme avec le bouton « Ma position actuelle ».

  const selectedVehicle = VEHICLE_OPTIONS.find((v) => v.key === vehicleCategory);
  // A1 (correction 15) : le GPS n'est plus obligatoire ; il faut une adresse et une ville.
  const canSubmit =
    !!pickupAddress.trim() && !!pickupCity && !!dropoffAddress.trim() && !!dropoffCity &&
    !!pickupPin && !!dropoffPin &&
    !!vehicleCategory && !!scheduledPickupTime && !isLoading;

  // Etape « Cartes et adresses » : ouvre la carte de confirmation pour une adresse.
  // Point de depart : point deja confirme, sinon position GPS, sinon point appris d'une
  // adresse enregistree, sinon recherche de l'adresse (telephone ou Google selon le
  // reglage de la ville), sinon centre de la ville (secours).
  const openMap = async (which: 'pickup' | 'dropoff') => {
    const isPickup = which === 'pickup';
    const address = (isPickup ? pickupAddress : dropoffAddress).trim();
    const city = isPickup ? pickupCity : dropoffCity;
    const label = isPickup ? 'Adresse de chargement' : 'Adresse de livraison';
    // Maquette v6 : l'adresse est facultative, la ville reste obligatoire
    if (!city) {
      showMessage(label, 'Choisissez la ville dans la liste.');
      return;
    }
    const pin = isPickup ? pickupPin : dropoffPin;
    if (pin) {
      setMapFor({
        which,
        initial: pin.point,
        district: pin.district,
        formatted: pin.formatted,
        ref: pin.ref,
        wide: false,
        notice: null,
        blank: false,
      });
      return;
    }
    const coords = isPickup ? pickupCoords : dropoffCoords;
    const saved = isPickup ? pickupSaved : dropoffSaved;
    const known = coords ?? (saved && saved.lat != null && saved.lng != null ? { lat: saved.lat, lng: saved.lng } : null);
    setIsSearching(which);
    try {
      // Autorisation de position demandée une seule fois, avant la carte (correction du 04/12/2026) ;
      // un refus n'empêche pas de continuer.
      await ensureLocationPermission();
      if (known) {
        // quartier par le telephone (gratuit), comme avant
        const district = (await ensureGeocodingPermission()) ? await districtAt(known) : null;
        setMapFor({
          which,
          initial: known,
          district,
          formatted: null,
          ref: known,
          wide: false,
          notice: coords ? null : { kind: 'learned' },
          blank: false,
        });
        return;
      }
      if (!address) {
        // Maquette v6 (vue 14) : sans adresse, la carte s'ouvre sur la position du telephone
        // si elle est dans la ville choisie (moins de 50 km), sinon sur le centre de la ville ;
        // aucun appel a Google
        const center = findCity(city);
        if (!center) {
          showMessage(label, 'Choisissez la ville dans la liste.');
          return;
        }
        const cityPoint = { lat: center.lat, lng: center.lng };
        const here = await currentPosition();
        const inCity = here !== null && distanceM(here, cityPoint) <= 50000;
        setMapFor({
          which,
          initial: inCity && here ? here : cityPoint,
          district: null,
          formatted: null,
          ref: null,
          wide: !inCity,
          notice: null,
          blank: true,
        });
        return;
      }
      const res = await findAddress(address, city);
      if (res.point) {
        setMapFor({
          which,
          initial: res.point,
          district: res.district,
          formatted: res.formatted,
          ref: res.point,
          wide: false,
          notice: res.notice,
          blank: false,
        });
        return;
      }
      const center = findCity(city);
      if (!center) {
        showMessage(label, `Choisissez la ville dans la liste pour situer l'adresse « ${address} ».`);
        return;
      }
      setMapFor({
        which,
        initial: { lat: center.lat, lng: center.lng },
        district: null,
        formatted: null,
        // adresse ecrite non trouvee : pas de point de reference (note orange, decision Q1)
        ref: null,
        wide: true,
        notice: res.notice ?? { kind: 'secours' },
        blank: false,
      });
    } finally {
      setIsSearching(null);
    }
  };

  const onPinConfirmed = (r: PinResult) => {
    if (!mapFor) return;
    const isPickup = mapFor.which === 'pickup';
    const written = (isPickup ? pickupAddress : dropoffAddress).trim();
    const previous = isPickup ? pickupPin : dropoffPin;
    // Maquette v6 (vues 15 et 16) : adresse vide remplie d'apres le point
    const fill = written
      ? null
      : r.addressShort ?? (r.district ? `Point placé sur la carte, ${r.district}` : 'Point placé sur la carte');
    const pin: PinState = {
      point: r.point,
      district: r.district,
      formatted: r.formatted,
      addressShort: r.addressShort,
      ref: fill ? r.point : mapFor.ref,
      keepOnEdit: fill ? true : previous?.keepOnEdit ?? false,
    };
    if (isPickup) {
      if (fill) {
        setPickupAddress(fill);
        setPickupAuto(true);
      }
      setPickupPin(pin);
      setPickupRequery(r.requeryUsed);
    } else {
      if (fill) {
        setDropoffAddress(fill);
        setDropoffAuto(true);
      }
      setDropoffPin(pin);
      setDropoffRequery(r.requeryUsed);
    }
    setMapFor(null);
  };

  // Maquette v5 (vue 9) : note orange si le point est loin de l'adresse ecrite (plus de
  // « pin_move_requery_m » metres) ou si l'adresse ecrite n'a pas ete trouvee (decision Q1)
  const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const needsAddressNote = (which: 'pickup' | 'dropoff'): boolean => {
    const pin = which === 'pickup' ? pickupPin : dropoffPin;
    const written = which === 'pickup' ? pickupAddress : dropoffAddress;
    if (!pin || !pin.addressShort || sameText(written, pin.addressShort)) return false;
    return !pin.ref || distanceM(pin.point, pin.ref) > mapSettings.pinMoveRequeryM;
  };

  // Maquette v5 (vues 10 et 11) : l'adresse du point remplace l'adresse ecrite, apres
  // confirmation ; le point reste confirme (pas d'effacement, contrairement a une saisie)
  const replaceAddress = async (which: 'pickup' | 'dropoff') => {
    const pin = which === 'pickup' ? pickupPin : dropoffPin;
    const written = (which === 'pickup' ? pickupAddress : dropoffAddress).trim();
    if (!pin || !pin.addressShort) return;
    const ok = await confirmAction(
      "Remplacer l'adresse écrite ?",
      `Remplacer « ${written} » par « ${pin.addressShort} » ?`,
      { confirmLabel: 'Confirmer', cancelLabel: 'Annuler' }
    );
    if (!ok) return;
    const updated: PinState = { ...pin, ref: pin.point, keepOnEdit: true };
    if (which === 'pickup') {
      setPickupAddress(pin.addressShort);
      setPickupCoords(null);
      setPickupSaved(null);
      setPickupPin(updated);
    } else {
      setDropoffAddress(pin.addressShort);
      setDropoffCoords(null);
      setDropoffSaved(null);
      setDropoffPin(updated);
    }
  };

  // « ✅ Point confirmé » ou « Point à confirmer sur la carte » sous chaque adresse
  const renderPinLine = (which: 'pickup' | 'dropoff') => {
    const pin = which === 'pickup' ? pickupPin : dropoffPin;
    if (pin) {
      return (
        <>
          <View style={styles.pinOk}>
            <Text style={[styles.pinOkText, styles.pinOkGrow]} numberOfLines={2}>
              {pin.addressShort ? `✅ Point confirmé : ${pin.addressShort}` : '✅ Point confirmé'}
            </Text>
            <TouchableOpacity onPress={() => openMap(which)} disabled={isSearching !== null}>
              <Text style={styles.pinLink}>Modifier le point</Text>
            </TouchableOpacity>
          </View>
          {needsAddressNote(which) && (
            <View style={styles.pinWarn}>
              <Text style={styles.pinWarnText}>⚠️ Votre adresse écrite ne correspond pas au point.</Text>
              <TouchableOpacity style={styles.pinWarnButton} onPress={() => replaceAddress(which)}>
                <Text style={styles.pinWarnButtonText}>L'adresse du point remplace l'adresse écrite</Text>
              </TouchableOpacity>
            </View>
          )}
        </>
      );
    }
    return (
      <TouchableOpacity style={styles.pinTodo} onPress={() => openMap(which)} disabled={isSearching !== null}>
        {isSearching === which ? (
          <ActivityIndicator color="#8A1C27" />
        ) : (
          <Text style={styles.pinTodoText}>
            📍 Point à confirmer sur la carte — <Text style={styles.pinTodoLink}>Confirmer le point</Text>
          </Text>
        )}
      </TouchableOpacity>
    );
  };

  // Controles a chaque « Suivant » (memes regles qu'a l'envoi). Le bouton reste
  // actif et un message nomme le champ manquant.
  // Maquette v6 : l'adresse peut etre remplie d'apres le point ; elle reste exigee a la fin
  const checkPickup = (): string | null => {
    if (!pickupCity) return 'Choisissez la ville de chargement dans la liste.';
    if (!pickupPin) return 'Confirmez le point de chargement sur la carte.';
    if (!pickupAddress.trim()) return "Indiquez l'adresse de chargement.";
    return null;
  };
  const checkDropoff = (): string | null => {
    if (!dropoffCity) return 'Choisissez la ville de livraison dans la liste.';
    if (!dropoffPin) return 'Confirmez le point de livraison sur la carte.';
    if (!dropoffAddress.trim()) return "Indiquez l'adresse de livraison.";
    return null;
  };
  const checkStep2 = (): { title: string; text: string } | null => {
    if (!scheduledPickupTime) return { title: 'Date et heure', text: "Choisissez la date et l'heure de prise en charge." };
    if (!vehicleCategory) return { title: 'Véhicule', text: 'Choisissez un véhicule.' };
    const weight = parseQuantity(cargoWeight);
    const volume = parseQuantity(cargoVolume);
    if ((weight !== null && !(weight > 0)) || (volume !== null && !(volume > 0))) {
      return { title: 'Chargement', text: 'Le poids et le volume doivent être des nombres positifs.' };
    }
    return null;
  };
  const handleNext = async () => {
    if (step === 1) {
      const msg = checkPickup();
      if (msg) {
        showMessage('Lieu de chargement', msg);
        return;
      }
      goToStep(2);
    } else if (step === 2) {
      const msg = checkDropoff();
      if (msg) {
        showMessage('Lieu de livraison', msg);
        return;
      }
      // Decision 9.3 : chargement et livraison trop proches, le client verifie
      if (pickupPin && dropoffPin && distanceM(pickupPin.point, dropoffPin.point) < mapSettings.minPickupDropoffM) {
        const goOn = await confirmAction(
          'Vérifiez vos adresses',
          `Le chargement et la livraison sont à moins de ${Math.round(mapSettings.minPickupDropoffM)} m l'un de l'autre. Est-ce bien voulu ?`,
          { confirmLabel: 'Continuer quand même', cancelLabel: 'Vérifier mes adresses' }
        );
        if (!goOn) return;
      }
      goToStep(3);
    } else if (step === 3) {
      const pb = checkStep2();
      if (pb) {
        showMessage(pb.title, pb.text);
        return;
      }
      goToStep(4);
    }
  };

  const handleSubmit = async () => {
    if (!canSubmit) return;
    // A1 F6 : controle du poids et du volume saisis
    const weight = parseQuantity(cargoWeight);
    const volume = parseQuantity(cargoVolume);
    if ((weight !== null && !(weight > 0)) || (volume !== null && !(volume > 0))) {
      showMessage('Chargement', 'Le poids et le volume doivent être des nombres positifs.');
      return;
    }
    setIsLoading(true);
    try {
      const maxLoad = vehicleCategory ? MAX_LOAD_KG[vehicleCategory] : undefined;
      if (weight !== null && maxLoad && weight > maxLoad) {
        const keep = await confirmAction(
          'Charge élevée',
          `⚠️ ${formatKg(weight)} dépasse la charge utile habituelle de la catégorie ` +
            `${selectedVehicle?.label ?? 'choisie'} (${formatKg(maxLoad)}). ` +
            'Voulez-vous choisir une autre catégorie ?',
          { confirmLabel: 'Continuer quand même', cancelLabel: 'Changer de catégorie' }
        );
        if (!keep) {
          goToStep(3); // « Changer de catégorie »
          return;
        }
      }
      // A1 (correction 23) : confirmation de la date et de l'heure avant l'envoi.
      const timeOk = await confirmAction(
        'Date et heure de prise en charge',
        `Prise en charge le ${formatMissionDateTime(scheduledPickupTime!)}. Confirmer ?`,
        { confirmLabel: 'Confirmer', cancelLabel: 'Modifier' }
      );
      if (!timeOk) {
        goToStep(3); // « Modifier » la date
        return;
      }
      // Etape « Cartes et adresses » : les deux points ont ete confirmes sur la carte (etapes 1 et 2).
      const pickup = pickupPin!;
      const dropoff = dropoffPin!;
      // Distance par la route rangee dans le carnet du serveur, reprise a la creation
      // de la mission (migration 086) ; sans reponse, vol d'oiseau.
      await prepareRoadDistance(pickup.point, dropoff.point);

      const result = await createMission(clientProfileId, {
        vehicle_category: vehicleCategory!,
        pickup_lat: pickup.point.lat,
        pickup_lng: pickup.point.lng,
        pickup_address: pickupAddress.trim(),
        pickup_city: pickupCity,
        dropoff_lat: dropoff.point.lat,
        dropoff_lng: dropoff.point.lng,
        dropoff_address: dropoffAddress.trim(),
        dropoff_city: dropoffCity,
        pickup_district: pickup.district,
        dropoff_district: dropoff.district,
        pickup_pin_confirmed: true,
        dropoff_pin_confirmed: true,
        pickup_landmark: pickupLandmark.trim() || undefined,
        dropoff_landmark: dropoffLandmark.trim() || undefined,
        description: description || undefined,
        needs_loading_help: needsLoading,
        negotiated_price: negotiatedPrice ? parseFloat(negotiatedPrice) : undefined,
        scheduled_pickup_time: scheduledPickupTime!.toISOString(),
        cargo_weight_kg: weight ?? undefined,
        cargo_volume_m3: volume ?? undefined,
      });

      if (result.error) {
        // Petites corrections du 24/11/2026 : sans le code technique du serveur
        showMessage('Erreur', cleanServerMessage(result.error));
      } else if (result.mission) {
        // Lot 5 (C3) : date de dernier usage des adresses enregistrees choisies
        [pickupSaved?.id, dropoffSaved?.id].forEach((id) => {
          if (id) markSavedAddressUsed(id);
        });
        // A1 : l'accueil reste sous le suivi (retour possible par le bouton
        // « Retour » et par la touche retour du telephone) ; auparavant le
        // suivi remplacait l'accueil et le client restait bloque.
        navigation.reset({
          index: 1,
          routes: [
            { name: route.name, params: route.params },
            { name: 'MissionTracking', params: { mission: result.mission as unknown as Record<string, unknown> } },
          ],
        } as never);
      }
    } finally {
      setIsLoading(false);
    }
  };
  // Lot 5 (C3) : texte sous une adresse enregistree choisie
  const savedHint = (a: SavedAddress) =>
    a.lat != null && a.lng != null
      ? `🏷 Adresse enregistrée${a.label ? ` « ${a.label} »` : ''} : son point précis sera proposé sur la carte.`
      : `🏷 Adresse enregistrée${a.label ? ` « ${a.label} »` : ''} : elle sera située à partir du texte.`;

  // Lot 5 (C3) : bouton « Mes adresses » et liste, sous le depart ou l'arrivee
  const renderSavedToggle = (which: 'pickup' | 'dropoff') => (
    <>
      <TouchableOpacity
        style={styles.gpsButton}
        onPress={() => setSavedListFor(savedListFor === which ? null : which)}
      >
        <Text style={styles.gpsButtonText}>
          📍 Mes adresses ({savedAddresses.length}) {savedListFor === which ? '▲' : '▼'}
        </Text>
      </TouchableOpacity>
      {savedListFor === which && (
        <SavedAddressList
          addresses={savedAddresses}
          onChoose={(a) => chooseSaved(which, a)}
          onChanged={loadSavedAddresses}
        />
      )}
    </>
  );

  const handleLogout = async () => {
    const ok = await confirmAction('Déconnexion', 'Voulez-vous vraiment vous déconnecter ?', {
      confirmLabel: 'Se déconnecter',
      destructive: true,
    });
    if (!ok) return;
    const result = await handleSignOut();
    if (result.error) showMessage('Erreur', result.error);
  };


  const STEP_TITLES = ['📍 Lieu de chargement', '🏁 Lieu de livraison', 'Date, véhicule et marchandise', 'Description, prix et récapitulatif'];
  // Recapitulatif de l'etape 4
  const recapWeight = parseQuantity(cargoWeight);
  const recapVolume = parseQuantity(cargoVolume);
  const recapVehicle = [
    selectedVehicle?.label,
    recapWeight ? `${recapWeight.toLocaleString('fr-FR')} kg` : null,
    recapVolume ? `${recapVolume.toLocaleString('fr-FR')} m³` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        ref={scrollRef}
        style={styles.container}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {/* Maquette v4 du 08/12/2026 : titre et cloche sur une ligne, a la meme place
            sur les 4 etapes ; « Se deconnecter » sur une ligne a part, au premier ecran
            seulement ; cette ligne garde sa hauteur (vide) aux autres etapes. */}
        <View style={styles.headerRow}>
          <Text style={styles.title} numberOfLines={1}>Nouvelle mission</Text>
          <NotificationBell />
        </View>
        <View style={styles.logoutRow}>
          {step === 1 && (
            <TouchableOpacity style={styles.logoutButton} onPress={handleLogout}>
              <Text style={styles.logoutButtonText}>🚪 Se déconnecter</Text>
            </TouchableOpacity>
          )}
        </View>
        <View style={styles.progressRow}>
          {[1, 2, 3, 4].map((n) => (
            <View key={n} style={[styles.progressSegment, n <= step && styles.progressSegmentActive]} />
          ))}
        </View>
        <View style={styles.stepTitleRow}>
          <Text style={styles.stepTitle}>{STEP_TITLES[step - 1]}</Text>
          <Text style={styles.stepCounter}>Étape {step} sur 4</Text>
        </View>

        {step === 1 && (
          <>
            {openMissions.length > 0 && (
              <View style={styles.openMissionsBox}>
                <Text style={styles.openMissionsTitle}>Mes missions en cours</Text>
                {openMissions.map((m) => (
                  <TouchableOpacity
                    key={String(m.id)}
                    style={styles.openMissionRow}
                    onPress={() =>
                      m.status === 'completed'
                        ? navigation.navigate('Rating', { mission: m })
                        : navigation.navigate('MissionTracking', { mission: m })
                    }
                  >
                    <Text style={styles.openMissionText}>
                      {missionStatusLabel(m.status)} — N° {String(m.mission_number ?? '')}
                    </Text>
                    <Text style={styles.openMissionLink}>
                      {m.status === 'completed' ? '⭐ Noter' : 'Suivre →'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
            {/* Lieu de chargement (adresse de depart) ; titre du bloc retire (maquette v4) */}
            <TouchableOpacity style={styles.gpsButton} onPress={locateClient} disabled={isLocating}>
              {isLocating ? (
                <ActivityIndicator color={COLORS.primary} />
              ) : (
                <Text style={styles.gpsButtonText}>🎯 Ma position actuelle</Text>
              )}
            </TouchableOpacity>
            <TextInput
              style={styles.input}
              value={pickupAddress}
              onChangeText={(text) => {
                // Adresse modifiee a la main : la position GPS n'est plus utilisee.
                setPickupAddress(text);
                setPickupCoords(null);
                setPickupSaved(null);
                setPickupAuto(false);
                // v6 : adresse tiree du point : la corriger n'efface pas le point
                if (!pickupPin?.keepOnEdit) clearPin('pickup');
              }}
              placeholder="Adresse de chargement (facultative)"
              placeholderTextColor={COLORS.textSecondary}
            />
            <CityPicker
              value={pickupCity}
              onChange={(city) => {
                setPickupCity(city);
                setPickupCoords(null);
                setPickupSaved(null);
                clearPin('pickup');
              }}
              placeholder="Ville de chargement"
            />
            <TextInput
              style={styles.input}
              value={pickupLandmark}
              onChangeText={setPickupLandmark}
              placeholder="Repère (optionnel) : ex. en face de la pharmacie, portail bleu"
              placeholderTextColor={COLORS.textSecondary}
              maxLength={200}
            />
            {/* Retouche du 25/11/2026 : message de la position ou de l'adresse
                enregistree mis en evidence ; l'aide de depart reste discrete */}
            <Text style={pickupCoords || pickupSaved ? styles.sourceHint : styles.pickupHint}>
              {pickupCoords
                ? '📍 Votre position actuelle sera utilisée comme adresse de chargement.'
                : pickupSaved
                  ? savedHint(pickupSaved)
                  : "Tapez l'adresse, ou placez directement le point sur la carte. La ville est obligatoire."}
            </Text>
            {pickupAuto && (
              <Text style={styles.autoHint}>Adresse remplie d'après le point. Vous pouvez la corriger.</Text>
            )}
            {renderPinLine('pickup')}
            {renderSavedToggle('pickup')}
          </>
        )}

        {step === 2 && (
          <>
            {/* Lieu de livraison (adresse d'arrivee) ; titre du bloc retire (maquette v4) */}
            <TouchableOpacity style={styles.gpsButton} onPress={locateDropoff} disabled={isLocatingDropoff}>
              {isLocatingDropoff ? (
                <ActivityIndicator color={COLORS.primary} />
              ) : (
                <Text style={styles.gpsButtonText}>🎯 Ma position actuelle</Text>
              )}
            </TouchableOpacity>
            <TextInput
              style={styles.input}
              value={dropoffAddress}
              onChangeText={(text) => {
                setDropoffAddress(text);
                setDropoffCoords(null);
                setDropoffSaved(null);
                setDropoffAuto(false);
                if (!dropoffPin?.keepOnEdit) clearPin('dropoff');
              }}
              placeholder="Adresse de livraison (facultative)"
              placeholderTextColor={COLORS.textSecondary}
            />
            <CityPicker
              value={dropoffCity}
              onChange={(city) => {
                setDropoffCity(city);
                setDropoffCoords(null);
                setDropoffSaved(null);
                clearPin('dropoff');
              }}
              placeholder="Ville de livraison"
            />
            <TextInput
              style={styles.input}
              value={dropoffLandmark}
              onChangeText={setDropoffLandmark}
              placeholder="Repère (optionnel) : ex. à côté de la mosquée, 2e étage"
              placeholderTextColor={COLORS.textSecondary}
              maxLength={200}
            />
            {dropoffCoords ? (
              <Text style={styles.sourceHint}>📍 Votre position actuelle sera utilisée comme adresse de livraison.</Text>
            ) : dropoffSaved ? (
              <Text style={styles.sourceHint}>{savedHint(dropoffSaved)}</Text>
            ) : (
              <Text style={styles.pickupHint}>Tapez l'adresse, ou placez directement le point sur la carte. La ville est obligatoire.</Text>
            )}
            {dropoffAuto && (
              <Text style={styles.autoHint}>Adresse remplie d'après le point. Vous pouvez la corriger.</Text>
            )}
            {renderPinLine('dropoff')}
            {renderSavedToggle('dropoff')}
          </>
        )}

        {step === 3 && (
          <>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Date et heure de prise en charge</Text>
              <DateTimeField
                label="Quand souhaitez-vous être pris en charge ?"
                value={scheduledPickupTime}
                onChange={setScheduledPickupTime}
                variant="mission"
              />
            </View>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Véhicule et marchandise</Text>
              <View style={styles.vehicleRow}>
                {VEHICLE_OPTIONS.map((v) => (
                  <TouchableOpacity
                    key={v.key}
                    style={[styles.vehicleCard, styles.vehicleCardLarge, vehicleCategory === v.key && styles.vehicleCardActive]}
                    onPress={() => setVehicleCategory(v.key)}
                  >
                    <Text style={styles.vehicleIcon}>{v.icon}</Text>
                    <View style={styles.vehicleBody}>
                      <Text style={[styles.vehicleLabel, vehicleCategory === v.key && styles.vehicleLabelActive]}>
                        {v.label}
                      </Text>
                      <View style={styles.vehicleLoadBadge}>
                        <Text style={styles.vehicleLoad}>jusqu'à {formatKg(MAX_LOAD_KG[v.key])}</Text>
                      </View>
                      <Text style={styles.vehicleDescription}>{v.description}</Text>
                    </View>
                    <Text style={[styles.vehicleCommission, vehicleCategory === v.key && styles.vehicleCommissionActive]}>
                      {commissions[v.key] ?? v.commission} DH
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TextInput
                style={[styles.input, styles.inputLarge]}
                value={cargoWeight}
                onChangeText={setCargoWeight}
                placeholder="Poids approximatif en kg (optionnel)"
                placeholderTextColor={COLORS.textSecondary}
                keyboardType="decimal-pad"
                maxLength={7}
              />
              <TextInput
                style={[styles.input, styles.inputLarge]}
                value={cargoVolume}
                onChangeText={setCargoVolume}
                placeholder="Volume approximatif en m³ (optionnel)"
                placeholderTextColor={COLORS.textSecondary}
                keyboardType="decimal-pad"
                maxLength={6}
              />
              <Text style={styles.cargoHelp}>
                Repères : 1 palette ≈ 1,5 m³ · 1 réfrigérateur ≈ 1 m³ · un studio ≈ 10 m³ · un 2 pièces ≈ 15 à 20 m³
              </Text>
            </View>
          </>
        )}

        {step === 4 && (
          <>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Description et prix</Text>
              <View style={styles.toggleRow}>
                <Text style={styles.toggleLabel}>💪 Manutention nécessaire</Text>
                <Switch
                  value={needsLoading}
                  onValueChange={setNeedsLoading}
                  trackColor={{ false: COLORS.border, true: COLORS.primary }}
                  thumbColor={needsLoading ? '#fff' : '#f4f3f4'}
                />
              </View>
              <TextInput
                style={[styles.input, styles.inputLarge, styles.textAreaLarge]}
                value={description}
                onChangeText={setDescription}
                // A1 (R-DESC, decision du porteur du 04/11/2026) : le texte oriente vers la marchandise
                placeholder="Décrivez la marchandise : nature, quantité, précautions de chargement… (optionnel)"
                placeholderTextColor={COLORS.textSecondary}
                multiline
                numberOfLines={3}
              />
              <TextInput
                style={[styles.input, styles.inputLarge]}
                value={negotiatedPrice}
                onChangeText={setNegotiatedPrice}
                placeholder="Prix proposé en DH (optionnel)"
                placeholderTextColor={COLORS.textSecondary}
                keyboardType="numeric"
              />
              {selectedVehicle && (
                <View style={[styles.summaryBox, styles.summaryBoxLarge]}>
                  <Text style={[styles.summaryText, styles.summaryTextLarge]}>
                    Commission : <Text style={styles.summaryHighlight}>{commissions[selectedVehicle.key] ?? selectedVehicle.commission} DH</Text>
                  </Text>
                </View>
              )}
            </View>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Récapitulatif</Text>
              <Text style={styles.recapLine}>
                <Text style={styles.recapLabel}>Chargement : </Text>
                {pickupAddress.trim()}, {pickupCity}
              </Text>
              <Text style={styles.recapLine}>
                <Text style={styles.recapLabel}>Livraison : </Text>
                {dropoffAddress.trim()}, {dropoffCity}
              </Text>
              <Text style={styles.recapLine}>
                <Text style={styles.recapLabel}>Date : </Text>
                {scheduledPickupTime ? formatMissionDateTime(scheduledPickupTime) : '—'}
              </Text>
              <Text style={styles.recapLine}>
                <Text style={styles.recapLabel}>Véhicule : </Text>
                {recapVehicle || '—'}
              </Text>
              {needsLoading && (
                <Text style={styles.recapLine}>
                  <Text style={styles.recapLabel}>Manutention : </Text>
                  oui
                </Text>
              )}
            </View>
          </>
        )}
      </ScrollView>

      {/* Boutons fixes en bas de l'ecran */}
      <View style={styles.footer}>
        {step > 1 && (
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => goToStep((step - 1) as 1 | 2 | 3)}
            disabled={isLoading}
          >
            <Text style={styles.backButtonText}>Retour</Text>
          </TouchableOpacity>
        )}
        {step < 4 ? (
          <TouchableOpacity style={styles.nextButton} onPress={handleNext}>
            <Text style={styles.submitButtonText}>Suivant</Text>
          </TouchableOpacity>
        ) : (
          <>
          <TouchableOpacity
            style={[styles.submitButton, styles.nextButton, !canSubmit && styles.submitButtonDisabled]}
            onPress={handleSubmit}
            disabled={!canSubmit}
          >
            {isLoading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.submitButtonText}>Trouver un chauffeur</Text>
            )}
          </TouchableOpacity>
          </>
        )}
      </View>
      {mapFor && (
        <PinConfirmModal
          visible
          which={mapFor.which}
          address={(mapFor.which === 'pickup' ? pickupAddress : dropoffAddress).trim()}
          city={mapFor.which === 'pickup' ? pickupCity : dropoffCity}
          initial={mapFor.initial}
          initialDistrict={mapFor.district}
          initialFormatted={mapFor.formatted}
          wideView={mapFor.wide}
          notice={mapFor.notice}
          settings={mapSettings}
          requeryUsed={mapFor.which === 'pickup' ? pickupRequery : dropoffRequery}
          onConfirm={onPinConfirmed}
          onCancel={() => setMapFor(null)}
        />
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: COLORS.background },
  container: { flex: 1 },
  content: { padding: SPACING.md, paddingBottom: 40 },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  // Ligne de « Se deconnecter » : hauteur fixe sur les 4 etapes (maquette v4)
  logoutRow: { height: 28, alignItems: 'flex-end', justifyContent: 'center', marginBottom: SPACING.sm },
  title: {
    fontSize: 24,
    fontWeight: '700',
    color: COLORS.text,
  },
  openMissionsBox: {
    backgroundColor: COLORS.surface,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    borderWidth: 1,
    borderColor: COLORS.primary,
  },
  openMissionsTitle: { fontSize: 15, fontWeight: '700', color: COLORS.primary, marginBottom: 6 },
  openMissionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
  },
  openMissionText: { fontSize: 14, color: COLORS.text, flexShrink: 1 },
  openMissionLink: { fontSize: 14, color: COLORS.primary, fontWeight: '600', marginLeft: 8 },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textSecondary,
    letterSpacing: 1,
    marginTop: SPACING.md,
    marginBottom: SPACING.sm,
  },
  gpsButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: SPACING.sm,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: COLORS.primary + '15',
    marginBottom: SPACING.sm,
    minHeight: 44,
  },
  gpsButtonText: { color: COLORS.primary, fontWeight: '600', fontSize: 15 },
  pickupHint: { color: COLORS.textSecondary, fontSize: 13, marginTop: -4, marginBottom: 8 },
  sourceHint: {
    backgroundColor: COLORS.primary + '10',
    borderRadius: BORDER_RADIUS.md,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: '600',
    marginTop: -4,
    marginBottom: 8,
    overflow: 'hidden',
  },
  input: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.sm,
    color: COLORS.text,
    fontSize: 15,
    marginBottom: SPACING.sm,
  },
  textArea: { minHeight: 80, textAlignVertical: 'top' },
  // Migration 093 (maquette v3) : liste de 3 lignes au lieu de 3 cartes cote a cote
  vehicleRow: { flexDirection: 'column', gap: SPACING.sm, marginBottom: SPACING.sm },
  vehicleCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: SPACING.sm,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 2,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
  },
  vehicleCardActive: {
    borderColor: COLORS.primary,
    backgroundColor: COLORS.primary + '10',
  },
  vehicleIcon: { fontSize: 26, width: 36, textAlign: 'center', marginRight: SPACING.sm },
  vehicleBody: { flex: 1, marginRight: SPACING.sm },
  vehicleLabel: { fontSize: 15, fontWeight: '700', color: COLORS.textSecondary },
  vehicleLabelActive: { color: COLORS.primary },
  vehicleCommission: { fontSize: 15, fontWeight: '700', color: COLORS.text },
  vehicleCommissionActive: { color: COLORS.primary },
  vehicleLoadBadge: {
    alignSelf: 'flex-start',
    marginTop: 4,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.cta,
    backgroundColor: '#FFF3CD',
  },
  vehicleLoad: { fontSize: 12, fontWeight: '700', color: '#7A4A00' },
  vehicleDescription: { fontSize: 12, color: COLORS.textSecondary, marginTop: 4, lineHeight: 16 },
  cargoHelp: { fontSize: 12, color: COLORS.textSecondary, marginTop: -4, marginBottom: 8 },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: SPACING.sm,
    paddingVertical: SPACING.xs,
  },
  toggleLabel: { fontSize: 15, color: COLORS.text, flex: 1 },
  summaryBox: {
    backgroundColor: COLORS.primary + '10',
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.sm,
    marginVertical: SPACING.sm,
    alignItems: 'center',
  },
  summaryText: { fontSize: 15, color: COLORS.text },
  summaryHighlight: { fontWeight: '700', color: COLORS.primary },
  submitButton: {
    backgroundColor: COLORS.primary,
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.md,
    alignItems: 'center',
    marginTop: SPACING.md,
    minHeight: 52,
    justifyContent: 'center',
  },
  submitButtonDisabled: { opacity: 0.5 },
  submitButtonText: { color: '#fff', fontSize: 17, fontWeight: '700' },
  // Refonte en 3 etapes (25/11/2026)
  progressRow: { flexDirection: 'row', gap: 6, marginBottom: SPACING.sm },
  progressSegment: { flex: 1, height: 6, borderRadius: 3, backgroundColor: COLORS.border },
  progressSegmentActive: { backgroundColor: COLORS.primary },
  stepTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginBottom: SPACING.md,
  },
  stepTitle: { fontSize: 18, fontWeight: '700', color: COLORS.primary, flexShrink: 1 },
  stepCounter: { fontSize: 13, color: COLORS.textSecondary, marginLeft: SPACING.sm },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: BORDER_RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.md,
    marginBottom: SPACING.lg,
  },
  cardTitle: { fontSize: 18, fontWeight: '700', color: COLORS.text, marginBottom: SPACING.md },
  inputLarge: { minHeight: 52, fontSize: 16, paddingHorizontal: SPACING.md },
  textAreaLarge: { minHeight: 120, textAlignVertical: 'top' },
  vehicleCardLarge: { paddingVertical: SPACING.md },
  summaryBoxLarge: { padding: SPACING.md },
  summaryTextLarge: { fontSize: 18 },
  recapLine: { fontSize: 15, color: COLORS.text, marginBottom: SPACING.sm, lineHeight: 21 },
  recapLabel: { fontWeight: '700' },
  footer: {
    flexDirection: 'row',
    gap: SPACING.sm,
    paddingHorizontal: SPACING.md,
    paddingTop: SPACING.sm,
    paddingBottom: SPACING.md,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  backButton: {
    flex: 1,
    minHeight: 52,
    borderRadius: BORDER_RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backButtonText: { color: COLORS.primary, fontSize: 17, fontWeight: '700' },
  nextButton: {
    flex: 2,
    backgroundColor: COLORS.primary,
    borderRadius: BORDER_RADIUS.lg,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 0,
  },
  // Etape « Cartes et adresses » : etat du point sous chaque adresse
  pinOk: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#E9F6EC',
    borderWidth: 1,
    borderColor: '#9BD3A8',
    borderRadius: BORDER_RADIUS.md,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
    marginBottom: SPACING.sm,
  },
  pinOkText: { color: '#1E6B30', fontSize: 14, fontWeight: '600' },
  pinOkGrow: { flex: 1, marginRight: SPACING.sm },
  autoHint: {
    color: COLORS.textSecondary,
    fontSize: 13,
    backgroundColor: '#F2F4F7',
    borderRadius: BORDER_RADIUS.md,
    paddingVertical: 6,
    paddingHorizontal: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  pinWarn: {
    backgroundColor: '#FFF4E0',
    borderWidth: 1,
    borderColor: '#F39C12',
    borderRadius: BORDER_RADIUS.md,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
    marginBottom: SPACING.sm,
  },
  pinWarnText: { color: '#7A4A00', fontSize: 14 },
  pinWarnButton: {
    marginTop: SPACING.sm,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#F39C12',
    borderRadius: BORDER_RADIUS.md,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACING.sm,
  },
  pinWarnButtonText: { color: '#7A4A00', fontSize: 14, fontWeight: '700', textAlign: 'center' },
  pinLink: { color: COLORS.primary, fontSize: 14, textDecorationLine: 'underline' },
  pinTodo: {
    backgroundColor: '#FDECEE',
    borderWidth: 1,
    borderColor: '#F1A7AF',
    borderRadius: BORDER_RADIUS.md,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
    marginBottom: SPACING.sm,
    minHeight: 44,
    justifyContent: 'center',
  },
  pinTodoText: { color: '#8A1C27', fontSize: 14 },
  pinTodoLink: { textDecorationLine: 'underline', fontWeight: '600' },
  logoutButton: {
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  logoutButtonText: {
    fontSize: 12,
    color: '#DC3545',
  },
});
