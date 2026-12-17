import React, { useCallback, useEffect, useState } from 'react';
import BackButton from '../../components/BackButton';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  RefreshControl,
  ActivityIndicator,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { COLORS } from '../../constants/theme';
import {
  getCurrentProfileId,
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  handleNotificationTap,
  deleteNotification,
  deleteAllNotifications,
} from '../../services/pushNotificationService';
import { confirmAction, showMessage } from '../../utils/dialogs';
import { NOTIF_ICONS } from '../../services/notificationTemplates';

// ─── Typage minimal notification ──────────────────────────────────────────────

interface NotifItem {
  id: string;
  profile_id: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  is_read: boolean;
  created_at: string;
}

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const min  = Math.floor(diff / 60000);
  if (min < 1)  return 'À l\'instant';
  if (min < 60) return `Il y a ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24)   return `Il y a ${h}h`;
  return `Il y a ${Math.floor(h / 24)}j`;
}

export default function NotificationCenterScreen() {
  const [profileId, setProfileId] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<NotifItem[]>([]);
  const [loading, setLoading]     = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [page, setPage]           = useState(0);
  const [hasMore, setHasMore]     = useState(false);
  const navigation = useNavigation<{ navigate: (screen: string, params?: Record<string, unknown>) => void }>();

  useEffect(() => {
    getCurrentProfileId().then((id) => {
      setProfileId(id);
      if (!id) setLoading(false);
    });
  }, []);

  const load = useCallback(async (p = 0, refresh = false) => {
    if (!profileId) return;
    if (refresh) setRefreshing(true);
    const result = await getNotifications(profileId, p);
    if (result.success) {
      const items = result.notifications as NotifItem[];
      setNotifications(prev => p === 0 ? items : [...prev, ...items]);
      setHasMore(result.hasMore ?? false);
      setPage(p);
    }
    setLoading(false);
    setRefreshing(false);
  }, [profileId]);

  useEffect(() => { if (profileId) load(0); }, [profileId, load]);

  const onRefresh = () => load(0, true);
  const onLoadMore = () => { if (hasMore && !loading) load(page + 1); };

  const onTap = async (item: NotifItem) => {
    if (!profileId) return;
    if (!item.is_read) {
      await markNotificationRead(item.id, profileId);
      setNotifications(prev =>
        prev.map(n => n.id === item.id ? { ...n, is_read: true } : n)
      );
    }
    await handleNotificationTap(
      { id: item.id, profile_id: item.profile_id, type: item.type, data: item.data },
      (screen, params) => navigation.navigate(screen, params)
    );
  };

  const onMarkAll = async () => {
    if (!profileId) return;
    await markAllNotificationsRead(profileId);
    setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
  };

  // A1 (F7) : suppression d'une notification ou de toutes, apres confirmation.
  const onDelete = async (item: NotifItem) => {
    if (!profileId) return;
    const ok = await confirmAction('Supprimer', 'Supprimer cette notification ?', {
      confirmLabel: 'Supprimer',
      destructive: true,
    });
    if (!ok) return;
    const result = await deleteNotification(item.id, profileId);
    if (result.error) {
      showMessage('Erreur', result.error);
      return;
    }
    setNotifications(prev => prev.filter(n => n.id !== item.id));
  };

  const onDeleteAll = async () => {
    if (!profileId || notifications.length === 0) return;
    const ok = await confirmAction('Tout supprimer', 'Supprimer toutes vos notifications ?', {
      confirmLabel: 'Tout supprimer',
      destructive: true,
    });
    if (!ok) return;
    const result = await deleteAllNotifications(profileId);
    if (result.error) {
      showMessage('Erreur', result.error);
      return;
    }
    setNotifications([]);
    setHasMore(false);
  };

  const renderItem = ({ item }: { item: NotifItem }) => (
    <TouchableOpacity
      style={[styles.card, !item.is_read && styles.cardUnread]}
      onPress={() => onTap(item)}
    >
      {!item.is_read && <View style={styles.dot} />}
      <Text style={styles.icon}>{NOTIF_ICONS[item.type] ?? '🔔'}</Text>
      <View style={styles.content}>
        <Text style={styles.title}>{item.title}</Text>
        {/* Lot 3, suite de l'etape 3c : texte complet (le rappel des photos etait coupe) */}
        <Text style={styles.body}>{item.body}</Text>
        <Text style={styles.time}>{timeAgo(item.created_at)}</Text>
      </View>
      <TouchableOpacity
        onPress={() => onDelete(item)}
        style={styles.deleteButton}
        accessibilityLabel="Supprimer la notification"
      >
        <Text style={styles.deleteIcon}>🗑</Text>
      </TouchableOpacity>
    </TouchableOpacity>
  );

  if (loading && notifications.length === 0) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={COLORS.primary ?? '#1A73E8'} size="large" />
      </View>
    );
  }

  if (!profileId) {
    return (
      <View style={styles.center}>
        <BackButton />
        <Text style={styles.emptyText}>Impossible de charger vos notifications.</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <BackButton />
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Notifications</Text>
        <View style={styles.headerActions}>
          <TouchableOpacity onPress={onMarkAll}>
            <Text style={styles.markAll}>Tout lire</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onDeleteAll}>
            <Text style={styles.deleteAll}>Tout supprimer</Text>
          </TouchableOpacity>
        </View>
      </View>

      <FlatList
        data={notifications}
        keyExtractor={item => item.id}
        renderItem={renderItem}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        onEndReached={onLoadMore}
        onEndReachedThreshold={0.3}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyIcon}>🔔</Text>
            <Text style={styles.emptyText}>Aucune notification</Text>
          </View>
        }
        ListFooterComponent={
          hasMore ? <ActivityIndicator style={{ margin: 16 }} color={COLORS.primary ?? '#1A73E8'} /> : null
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container:   { flex: 1, backgroundColor: '#F5F5F5' },
  center:      { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header:      {
    flexDirection:   'row',
    justifyContent:  'space-between',
    alignItems:      'center',
    padding:         16,
    backgroundColor: '#FFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E0E0E0',
  },
  headerTitle: { fontSize: 18, fontWeight: '700' },
  markAll:     { fontSize: 14, color: COLORS.primary ?? '#1A73E8', fontWeight: '600' },
  headerActions: { flexDirection: 'row', gap: 16 },
  deleteAll:   { fontSize: 14, color: '#DC3545', fontWeight: '600' },
  deleteButton: { paddingLeft: 8, paddingVertical: 2 },
  deleteIcon:  { fontSize: 18 },
  card: {
    flexDirection:   'row',
    backgroundColor: '#FFF',
    marginHorizontal: 12,
    marginVertical:  4,
    borderRadius:    10,
    padding:         12,
    alignItems:      'flex-start',
    gap:             10,
  },
  cardUnread:  { backgroundColor: '#EBF3FF' },
  dot: {
    width:           8,
    height:          8,
    borderRadius:    4,
    backgroundColor: COLORS.primary ?? '#1A73E8',
    marginTop:       6,
  },
  icon:        { fontSize: 22 },
  content:     { flex: 1 },
  title:       { fontSize: 14, fontWeight: '700', color: '#222', marginBottom: 2 },
  body:        { fontSize: 13, color: '#555', lineHeight: 18 },
  time:        { fontSize: 11, color: '#999', marginTop: 4 },
  empty:       { alignItems: 'center', marginTop: 80, gap: 12 },
  emptyIcon:   { fontSize: 48 },
  emptyText:   { fontSize: 16, color: '#888' },
});
