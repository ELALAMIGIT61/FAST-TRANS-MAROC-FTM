// /components/client/DriverPhotos.tsx
// Fast Trans Maroc — lot 3, etape 3c (planche C validee le 17/12/2026)
// Photos du chauffeur montrees au client : selfie « Visage » et photo de cote
// (offres), photo avant (24 h avant le chargement). Le serveur ne donne le
// chemin d'une photo que si elle est validee et que le client y a droit
// (migration 101) ; le lien d'ouverture est temporaire (10 minutes).
// C3 : la photo s'agrandit quand on la touche.

import React, { useEffect, useState } from 'react';
import {
  View, Text, Image, TouchableOpacity, Modal, StyleSheet, ActivityIndicator,
  ImageStyle, StyleProp, ViewStyle,
} from 'react-native';
import { getDocumentFileLink } from '../../services/documentService';
import { COLORS } from '../../constants/theme';

/** Lien temporaire d'une photo (null tant qu'il n'est pas pret ou si l'ouverture echoue). */
export function useSignedPhoto(file: string | null | undefined): { url: string | null; loading: boolean } {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let active = true;
    setUrl(null);
    if (!file) return;
    setLoading(true);
    getDocumentFileLink(file).then(({ url: u }) => {
      if (!active) return;
      setUrl(u ?? null);
      setLoading(false);
    });
    return () => { active = false; };
  }, [file]);
  return { url, loading };
}

type PhotoProps = {
  file: string | null | undefined;
  style: StyleProp<ImageStyle>;
  boxStyle?: StyleProp<ViewStyle>;
  placeholder: string;          // icone ou texte si pas de photo
  placeholderSmall?: boolean;   // texte de remplacement en petit
  onPress?: (url: string) => void;
};

/** Photo touchable ; a defaut, un cadre avec une icone ou un court texte. */
export function DriverPhoto({ file, style, boxStyle, placeholder, placeholderSmall, onPress }: PhotoProps) {
  const { url, loading } = useSignedPhoto(file);
  if (url) {
    return (
      <TouchableOpacity onPress={() => onPress?.(url)} disabled={!onPress}>
        <Image source={{ uri: url }} style={style} resizeMode="cover" />
      </TouchableOpacity>
    );
  }
  return (
    <View style={[style as StyleProp<ViewStyle>, styles.placeholder, boxStyle]}>
      {loading ? <ActivityIndicator color={COLORS.primary} /> : (
        <Text style={placeholderSmall ? styles.placeholderText : styles.placeholderIcon}>{placeholder}</Text>
      )}
    </View>
  );
}

type ViewerProps = {
  url: string | null;
  title?: string;
  subtitle?: string;
  onClose: () => void;
};

/** Photo agrandie, avec « × Fermer » (C3). */
export function PhotoViewer({ url, title, subtitle, onClose }: ViewerProps) {
  return (
    <Modal visible={!!url} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.viewerBg}>
        <View style={styles.viewerBox}>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
            <Text style={styles.closeText}>× Fermer</Text>
          </TouchableOpacity>
          {title ? <Text style={styles.viewerTitle}>{title}</Text> : null}
          {subtitle ? <Text style={styles.viewerSub}>{subtitle}</Text> : null}
          {url ? <Image source={{ uri: url }} style={styles.viewerImage} resizeMode="contain" /> : null}
          <Text style={styles.viewerFoot}>Photo vérifiée par BiniBinak</Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  placeholder:     { backgroundColor: '#F1F3F5', borderWidth: 1, borderColor: '#CED4DA', borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center', padding: 4 },
  placeholderIcon: { fontSize: 26 },
  placeholderText: { fontSize: 10.5, color: '#666', textAlign: 'center' },
  viewerBg:   { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 16 },
  viewerBox:  { backgroundColor: '#fff', borderRadius: 14, padding: 16 },
  closeBtn:   { alignSelf: 'flex-end', paddingVertical: 4 },
  closeText:  { color: '#888', fontSize: 15 },
  viewerTitle:{ fontSize: 20, fontWeight: '700', color: '#1A1A2E' },
  viewerSub:  { fontSize: 13, color: '#555', marginTop: 2 },
  viewerImage:{ width: '100%', height: 340, borderRadius: 10, marginTop: 10, backgroundColor: '#F1F3F5' },
  viewerFoot: { fontSize: 12, color: '#666', textAlign: 'center', marginTop: 8 },
});
