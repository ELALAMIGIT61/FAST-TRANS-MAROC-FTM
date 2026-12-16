// /components/driver/DocumentFaces.tsx
// Fast Trans Maroc — lot 3, etape 3b
// Lignes des faces d'un document du registre : « Photo » / « Fichier » avant
// l'envoi, puis « ✅ Envoyé », « Voir » et « Remplacer ». Les faces facultatives
// (page 2 de l'assurance) sont indiquees comme telles. Utilise par « Mon
// vehicule » (Mes documents) et par l'etape 5 de l'inscription.

import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator, Linking } from 'react-native';
import { showMessage, confirmAction } from '../../utils/dialogs';
import {
  uploadDocumentFace, getDocumentFileLink, pickDocument, pickImageFromCamera,
  RegistryDocument, RegistryDocumentType, DOCUMENT_SIDES, OPTIONAL_SIDES, sideLabel,
} from '../../services/documentService';
import { COLORS } from '../../constants/theme';

const REPLACE_VALID_WARNING =
  "Ce document sera revérifié par l'administrateur. Vous serez indisponible " +
  "jusqu'à sa validation. Continuer ?";

type Props = {
  driverId:  string;
  type:      RegistryDocumentType;
  doc:       RegistryDocument | undefined;
  onChanged: () => void | Promise<void>;
  // Inscription : pas de confirmation (aucun document deja valide)
  confirmIfVerified?: boolean;
};

export async function openDocumentFile(file: string) {
  const link = await getDocumentFileLink(file);
  if (link.error || !link.url) {
    showMessage('Ouverture impossible', link.error ?? "Le document n'a pas pu être ouvert.");
    return;
  }
  Linking.openURL(link.url);
}

export default function DocumentFaces({ driverId, type, doc, onChanged, confirmIfVerified = true }: Props) {
  const [busy,     setBusy]     = useState<string | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);

  const sides    = DOCUMENT_SIDES[type] ?? ['unique'];
  const optional = OPTIONAL_SIDES[type] ?? [];

  async function send(side: string, fromCamera: boolean) {
    const picked = fromCamera ? await pickImageFromCamera() : await pickDocument();
    if (!picked) return;
    if (confirmIfVerified && doc?.status === 'verified') {
      const ok = await confirmAction('Confirmation', REPLACE_VALID_WARNING, { confirmLabel: 'Continuer' });
      if (!ok) return;
    }
    setChoosing(null);
    setBusy(side);
    const result = await uploadDocumentFace(driverId, type, side, picked.uri, picked.mimeType);
    setBusy(null);
    if (result.error) {
      showMessage('Envoi impossible', result.error);
      return;
    }
    await onChanged();
  }

  // Ancienne photo unique d'un document devenu recto / verso (carte grise)
  const oldPhoto = !sides.includes('unique') ? doc?.files.find(f => f.side === 'unique') : undefined;

  return (
    <View>
      {sides.map(side => {
        const file = doc?.files.find(f => f.side === side);
        const isOptional = optional.includes(side);
        return (
          <View key={side} style={styles.faceRow}>
            <Text style={styles.faceLabel}>{sideLabel(type, side)}</Text>
            <Text style={[styles.faceState, file ? styles.faceSent : styles.faceMissing]}>
              {file ? '✅ Envoyé' : isOptional ? 'Facultative' : 'Non envoyé'}
            </Text>
            {busy === side ? (
              <ActivityIndicator color={COLORS.primary} />
            ) : (
              <View style={styles.faceButtons}>
                {file ? (
                  <TouchableOpacity style={styles.viewBtn} onPress={() => openDocumentFile(file.file)}>
                    <Text style={styles.viewBtnText}>Voir</Text>
                  </TouchableOpacity>
                ) : null}
                {file && choosing !== side ? (
                  <TouchableOpacity style={styles.replaceBtn} onPress={() => setChoosing(side)} disabled={busy !== null}>
                    <Text style={styles.replaceBtnText}>Remplacer</Text>
                  </TouchableOpacity>
                ) : (
                  <>
                    <TouchableOpacity style={styles.primaryBtn} onPress={() => send(side, true)} disabled={busy !== null}>
                      <Text style={styles.primaryBtnText}>📷 Photo</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.primaryBtn} onPress={() => send(side, false)} disabled={busy !== null}>
                      <Text style={styles.primaryBtnText}>📁 Fichier</Text>
                    </TouchableOpacity>
                  </>
                )}
              </View>
            )}
          </View>
        );
      })}
      {oldPhoto ? (
        <View style={styles.faceRow}>
          <Text style={styles.faceLabel}>Ancienne photo</Text>
          <Text style={styles.faceState}> </Text>
          <TouchableOpacity style={styles.viewBtn} onPress={() => openDocumentFile(oldPhoto.file)}>
            <Text style={styles.viewBtnText}>Voir</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  faceRow:     { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', marginTop: 10, minHeight: 40, gap: 6 },
  faceLabel:   { width: 76, fontSize: 13, color: '#333' },
  faceState:   { flex: 1, minWidth: 70, fontSize: 13 },
  faceSent:    { color: '#28A745', fontWeight: '600' },
  faceMissing: { color: '#888' },
  faceButtons: { flexDirection: 'row', gap: 6 },
  viewBtn: {
    borderWidth: 1, borderColor: COLORS.primary, borderRadius: 8,
    paddingVertical: 7, paddingHorizontal: 12, alignSelf: 'flex-start',
  },
  viewBtnText:    { color: COLORS.primary, fontWeight: '600', fontSize: 13 },
  primaryBtn: {
    borderWidth: 1, borderColor: COLORS.primary, borderRadius: 8,
    paddingVertical: 7, paddingHorizontal: 10, backgroundColor: '#F0F4FF',
  },
  primaryBtnText: { color: COLORS.primary, fontWeight: '600', fontSize: 13 },
  replaceBtn: {
    borderWidth: 1, borderColor: '#DC3545', borderRadius: 8,
    paddingVertical: 7, paddingHorizontal: 12,
  },
  replaceBtnText: { color: '#DC3545', fontWeight: '600', fontSize: 13 },
});
