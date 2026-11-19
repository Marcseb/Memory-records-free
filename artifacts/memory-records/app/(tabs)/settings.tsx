import { Feather } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { StorageAccessFramework } from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import * as Haptics from "expo-haptics";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import Constants from "expo-constants";
import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, DeviceEventEmitter, Keyboard, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { router, useFocusEffect } from "expo-router";
import { useAuth } from "@/context/AuthContext";
import { MemoryRecord, useRecords } from "@/context/RecordsContext";
import { VoiceLanguage, VOICE_LANGUAGES, useSettings } from "@/context/SettingsContext";
import { AppLockSettings } from "@/components/AppLock";
import { useColors } from "@/hooks/useColors";
import { getVideoStorageSize, formatBytes } from "@/utils/storage";
import { recoverPreviousExpoData, scanPreviousExpoData, type ExpoRecoveryCandidate } from "@/utils/expoDataRecovery";
import { createCompleteBackup, discardCompleteRestore, inspectCompleteBackup, restoreCompleteBackup, type CompleteBackupInspection, type CompleteBackupProgress } from "@/utils/completeBackup";
import { createLocalSnapshot, deleteLocalSnapshot, discardLocalSnapshotRestore, getSnapshotStatus, isLocalSnapshotOperationActive, listLocalSnapshots, resetSnapshotTestHistory, SNAPSHOT_CHANGE_LOGIC_VERSION, stageLocalSnapshotRestore, type SnapshotProgress, type SnapshotStatus, type SnapshotSummary } from "@/utils/localSnapshots";
import { getCompleteBackupReminderStatus, markCompleteBackupSuccessful, requireCompleteBackupAfterRestore, snoozeCompleteBackupReminder, type CompleteBackupReminderStatus } from "@/utils/completeBackupReminder";
async function withSnapshotWakeLock<T>(operation: () => Promise<T>): Promise<T> {
    const tag = "memory-records-manual-snapshot";
    let active = false;
    try {
        await activateKeepAwakeAsync(tag).then(() => { active = true; }).catch(() => { });
        return await operation();
    }
    finally {
        if (active)
            await deactivateKeepAwake(tag).catch(() => { });
    }
}
export default function SettingsScreen() {
    const colors = useColors();
    const insets = useSafeAreaInsets();
    const { resetAllData } = useAuth();
    const { records, knownTags, addTag, deleteTag, importRecords } = useRecords();
    const { settings, updateSettings } = useSettings();
    const isSnapshotTestBuild = Constants.expoConfig?.extra?.snapshotTestBuild === true;
    const canRecoverPreviousExpoGoData = Platform.OS === "android" && Constants.appOwnership === "expo";
    const advanceSnapshotTestDate = async (days: number) => {
        const current = settings.snapshotTestDate
            ? new Date(settings.snapshotTestDate)
            : new Date();
        current.setDate(current.getDate() + days);
        await updateSettings({ snapshotTestDate: current.toISOString() });
    };
    const handleResetSnapshotTestHistory = () => {
        if (!ensureSnapshotIdle())
            return;
        Alert.alert("Reset snapshot history?", "Every local snapshot and its vaulted snapshot media will be permanently deleted. Memories, tags, and settings will remain. This cannot be undone.", [
            { text: "Cancel", style: "cancel" },
            {
                text: "Reset history",
                style: "destructive",
                onPress: () => {
                    (async () => {
                        setSnapshotBusy(true);
                        try {
                            await resetSnapshotTestHistory();
                            await refreshLocalSnapshots();
                            DeviceEventEmitter.emit("localSnapshotChanged", { invalidateAutomaticCheck: true });
                            Alert.alert("Snapshot history reset", "The existing memories and settings were kept. Leave the Memories screen open for two quiet minutes, or use Create snapshot now.");
                        }
                        catch (error) {
                            Alert.alert("Snapshot history reset failed", String(error));
                        }
                        finally {
                            setSnapshotBusy(false);
                        }
                    })();
                },
            },
        ]);
    };
    const [importModalVisible, setImportModalVisible] = useState(false);
    const [importText, setImportText] = useState("");
    const [importing, setImporting] = useState(false);
    const [videoStorage, setVideoStorage] = useState<{
        bytes: number;
        fileCount: number;
    } | null>(null);
    const [recoveringPreviousData, setRecoveringPreviousData] = useState(false);
    const [completeBackupBusy, setCompleteBackupBusy] = useState(false);
    const [completeBackupProgress, setCompleteBackupProgress] = useState<CompleteBackupProgress | null>(null);
    const [completeBackupOperation, setCompleteBackupOperation] = useState<"backup" | "restore" | null>(null);
    const [completeBackupReminder, setCompleteBackupReminder] = useState<CompleteBackupReminderStatus | null>(null);
    const [localSnapshots, setLocalSnapshots] = useState<SnapshotSummary[]>([]);
    const [snapshotStatus, setSnapshotStatus] = useState<SnapshotStatus | null>(null);
    const [snapshotBusy, setSnapshotBusy] = useState(false);
    const [automaticSnapshotRunning, setAutomaticSnapshotRunning] = useState(isLocalSnapshotOperationActive);
    const [snapshotOperationProgress, setSnapshotOperationProgress] = useState<SnapshotProgress | null>(null);
    const [snapshotRestoreProgress, setSnapshotRestoreProgress] = useState<SnapshotProgress | null>(null);
    const settingsFocusedRef = React.useRef(false);
    useEffect(() => {
        const subscription = DeviceEventEmitter.addListener("localSnapshotOperationStatus", setAutomaticSnapshotRunning);
        return () => subscription.remove();
    }, []);
    useEffect(() => {
        DeviceEventEmitter.emit("localSnapshotAutomaticBlocked", snapshotBusy || completeBackupBusy || recoveringPreviousData || importing || importModalVisible);
        return () => { DeviceEventEmitter.emit("localSnapshotAutomaticBlocked", false); };
    }, [snapshotBusy, completeBackupBusy, recoveringPreviousData, importing, importModalVisible]);
    useFocusEffect(useCallback(() => {
        let cancelled = false;
        getVideoStorageSize().then((result) => {
            if (!cancelled)
                setVideoStorage(result);
        }).catch(() => { });
        return () => { cancelled = true; };
    }, []));
    const refreshLocalSnapshots = useCallback(async () => {
        try {
            const status = await getSnapshotStatus();
            setSnapshotStatus(status);
        }
        catch (error) {
            console.warn("[LocalSnapshots] status failed:", error);
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        try {
            setLocalSnapshots(await listLocalSnapshots());
        }
        catch (error) {
            console.warn("[LocalSnapshots] history failed:", error);
        }
    }, []);
    const refreshCompleteBackupReminder = useCallback(async () => {
        try {
            setCompleteBackupReminder(await getCompleteBackupReminderStatus(records.length));
        }
        catch (error) {
            console.warn("[CompleteBackupReminder] status failed:", error);
        }
    }, [records.length]);
    const refreshSnapshotStatus = useCallback(async () => {
        try {
            setSnapshotStatus(await getSnapshotStatus());
        }
        catch (error) {
            console.warn("[LocalSnapshots] status failed:", error);
        }
    }, []);
    useEffect(() => {
        const subscription = DeviceEventEmitter.addListener("localSnapshotChanged", () => {
            if (settingsFocusedRef.current) {
                refreshLocalSnapshots().catch(() => { });
            }
            else {
                refreshSnapshotStatus().catch(() => { });
            }
        });
        return () => subscription.remove();
    }, [refreshLocalSnapshots, refreshSnapshotStatus]);
    useFocusEffect(useCallback(() => {
        settingsFocusedRef.current = true;
        refreshLocalSnapshots().catch(() => { });
        refreshCompleteBackupReminder().catch(() => { });
        return () => {
            settingsFocusedRef.current = false;
        };
    }, [refreshCompleteBackupReminder, refreshLocalSnapshots]));
    const [tagsCollapsed, setTagsCollapsed] = useState(true);
    const [newTagDraft, setNewTagDraft] = useState("");
    const ensureSnapshotIdle = () => {
        if (!snapshotBusy && !isLocalSnapshotOperationActive())
            return true;
        Alert.alert("Snapshot work is running", "Please wait for snapshot verification to finish before starting another backup, restore, import, or cleanup. You can still create and edit memories.");
        return false;
    };
    const handleExport = async () => {
        if (!ensureSnapshotIdle())
            return;
        try {
            const now = new Date();
            const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
            const filename = `memory-records-backup-${stamp}.json`;
            const payload = JSON.stringify({ records, tags: knownTags }, null, 2);
            if (Platform.OS === "android") {
                const perm = await StorageAccessFramework.requestDirectoryPermissionsAsync();
                if (!perm.granted)
                    return;
                const fileUri = await StorageAccessFramework.createFileAsync(perm.directoryUri, filename, "application/json");
                await StorageAccessFramework.writeAsStringAsync(fileUri, payload);
                Alert.alert("Export saved", `${filename} was saved to the folder you selected.`);
            }
            else {
                const fileUri = (FileSystem.cacheDirectory ?? "") + filename;
                await FileSystem.writeAsStringAsync(fileUri, payload);
                const canShare = await Sharing.isAvailableAsync();
                if (canShare) {
                    await Sharing.shareAsync(fileUri, {
                        mimeType: "application/json",
                        dialogTitle: "Save Memory Records Backup",
                        UTI: "public.json",
                    });
                }
                else {
                    await Share.share({ message: payload, title: "Memory Records Backup" });
                }
            }
        }
        catch (e) {
            Alert.alert("Export Error", String(e));
        }
    };
    const handleCreateCompleteBackup = async () => {
        if (!ensureSnapshotIdle())
            return;
        if (Platform.OS === "web") {
            Alert.alert("Use the mobile app", "Complete backups with media are available in the Android and iPhone app. JSON backups do not include media.");
            return;
        }
        setCompleteBackupBusy(true);
        setCompleteBackupOperation("backup");
        try {
            let parentUri: string | null = null;
            if (Platform.OS === "android") {
                const permission = await StorageAccessFramework.requestDirectoryPermissionsAsync();
                if (!permission.granted)
                    return;
                parentUri = permission.directoryUri;
            }
            const result = await createCompleteBackup(parentUri, records, knownTags, settings, setCompleteBackupProgress);
            const confirmSaved = async () => {
                try {
                    await markCompleteBackupSuccessful();
                    await refreshCompleteBackupReminder();
                }
                catch (error) {
                    Alert.alert("Backup Reminder", `Your archive was not changed, but the backup reminder could not be updated: ${String(error)}`);
                }
            };
            if (result.delivery === "saved")
                await confirmSaved();
            await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => { });
            Alert.alert(result.delivery === "shared" ? "Did You Save the Backup?" : "Complete Backup Saved", `${result.filename} was created with ${records.length} record${records.length !== 1 ? "s" : ""} and ${result.mediaCount} media file${result.mediaCount !== 1 ? "s" : ""}.` +
                (result.skippedThumbnailCount > 0
                    ? `\n\n${result.skippedThumbnailCount} inaccessible video thumbnail${result.skippedThumbnailCount !== 1 ? "s were" : " was"} skipped. The video itself is included and will show a play-icon placeholder after restore.`
                    : "") +
                (result.delivery === "shared"
                    ? "\n\nIf you chose Save to Files, check that the .mrbak file is in your chosen folder. Closing the share sheet alone does not save a backup."
                    : ""), result.delivery === "shared"
                ? [
                    { text: "Not Saved", style: "cancel" },
                    { text: "I Saved It", onPress: () => { void confirmSaved(); } },
                ]
                : undefined);
        }
        catch (error) {
            Alert.alert("Complete Backup Failed", `${String(error)}\n\nYour original records and media were not changed. No backup was marked as saved.`);
        }
        finally {
            setCompleteBackupBusy(false);
            setCompleteBackupProgress(null);
            setCompleteBackupOperation(null);
        }
    };
    const performCompleteRestore = async (inspection: CompleteBackupInspection) => {
        if (!ensureSnapshotIdle()) {
            if (Platform.OS === "ios") {
                await FileSystem.deleteAsync(inspection.archiveUri, { idempotent: true }).catch(() => { });
            }
            setCompleteBackupBusy(false);
            setCompleteBackupProgress(null);
            setCompleteBackupOperation(null);
            return;
        }
        setCompleteBackupBusy(true);
        setCompleteBackupOperation("restore");
        let stagedRestore: Awaited<ReturnType<typeof restoreCompleteBackup>> | null = null;
        let recordsCommitted = false;
        try {
            stagedRestore = await restoreCompleteBackup(inspection, setCompleteBackupProgress);
            await importRecords(stagedRestore.records, stagedRestore.tags);
            recordsCommitted = true;
            await requireCompleteBackupAfterRestore();
            await refreshCompleteBackupReminder();
            let settingsWarning = "";
            try {
                await updateSettings(stagedRestore.settings);
            }
            catch (settingsError) {
                settingsWarning = `\n\nRecords and media were restored, but settings could not be restored: ${String(settingsError)}`;
            }
            await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => { });
            Alert.alert("Complete Restore Finished", `${stagedRestore.records.length} record${stagedRestore.records.length !== 1 ? "s were" : " was"} restored with ${stagedRestore.mediaCount} media file${stagedRestore.mediaCount !== 1 ? "s" : ""}. Existing unrelated records were kept.${settingsWarning}`);
        }
        catch (error) {
            if (stagedRestore && !recordsCommitted)
                await discardCompleteRestore(stagedRestore);
            if (recordsCommitted) {
                Alert.alert("Restore Completed with a Warning", `Records and media were restored, but a later non-data step failed: ${String(error)}`);
            }
            else {
                Alert.alert("Complete Restore Failed", `${String(error)}\n\nThe backup was not imported and existing records were not changed.`);
            }
        }
        finally {
            if (Platform.OS === "ios") {
                await FileSystem.deleteAsync(inspection.archiveUri, { idempotent: true }).catch(() => { });
            }
            setCompleteBackupBusy(false);
            setCompleteBackupProgress(null);
            setCompleteBackupOperation(null);
        }
    };
    const handleRestoreCompleteBackup = async () => {
        if (!ensureSnapshotIdle())
            return;
        if (Platform.OS === "web") {
            Alert.alert("Use the mobile app", "Complete backup restore is available in the Android and iPhone app.");
            return;
        }
        setCompleteBackupBusy(true);
        setCompleteBackupOperation("restore");
        let cachedArchiveUri: string | null = null;
        let awaitingConfirmation = false;
        const releasePickedArchive = async () => {
            if (cachedArchiveUri) {
                await FileSystem.deleteAsync(cachedArchiveUri, { idempotent: true }).catch(() => { });
            }
            setCompleteBackupBusy(false);
            setCompleteBackupProgress(null);
            setCompleteBackupOperation(null);
        };
        try {
            const picked = await DocumentPicker.getDocumentAsync({
                type: ["application/zip", "application/octet-stream", "*/*"],
                multiple: false,
                copyToCacheDirectory: Platform.OS === "ios",
            });
            if (picked.canceled || picked.assets.length === 0)
                return;
            if (Platform.OS === "ios")
                cachedArchiveUri = picked.assets[0].uri;
            const inspection = await inspectCompleteBackup(picked.assets[0].uri);
            const { manifest } = inspection;
            Alert.alert("Restore Complete Backup?", `Backup created ${new Date(manifest.createdAt).toLocaleString()}.\n\n${manifest.records.length} record${manifest.records.length !== 1 ? "s" : ""} and ${manifest.media.length} media file${manifest.media.length !== 1 ? "s" : ""} will be restored. Records with matching IDs return to the backup version; unrelated current records are kept.`, [
                { text: "Cancel", style: "cancel", onPress: () => { void releasePickedArchive(); } },
                {
                    text: "Restore",
                    onPress: () => {
                        performCompleteRestore(inspection).catch(() => { });
                    },
                },
            ], { cancelable: false });
            awaitingConfirmation = true;
        }
        catch (error) {
            Alert.alert("Invalid Complete Backup", String(error));
        }
        finally {
            if (!awaitingConfirmation)
                await releasePickedArchive();
        }
    };
    const performPreviousDataRecovery = async (candidates: ExpoRecoveryCandidate[]) => {
        if (!ensureSnapshotIdle())
            return;
        setRecoveringPreviousData(true);
        try {
            const recoveredById = new Map<string, MemoryRecord>();
            const recoveredTags = new Set<string>();
            let mediaCopied = 0;
            let mediaMissing = 0;
            for (const candidate of candidates) {
                const result = await recoverPreviousExpoData(candidate);
                for (const record of result.records) {
                    if (!recoveredById.has(record.id))
                        recoveredById.set(record.id, record);
                }
                for (const tag of result.tags)
                    recoveredTags.add(tag);
                mediaCopied += result.mediaCopied;
                mediaMissing += result.mediaMissing;
            }
            const currentById = new Map(records.map((record) => [record.id, record]));
            const isCopiedRecoveryUri = (uri: string | undefined, category: string) => Boolean(uri?.includes(`/recovered/${category}/`));
            const recoveredRecords = Array.from(recoveredById.values()).map((recovered) => {
                const current = currentById.get(recovered.id);
                if (!current)
                    return recovered;
                return {
                    ...current,
                    imageUri: isCopiedRecoveryUri(recovered.imageUri, "images")
                        ? recovered.imageUri
                        : current.imageUri,
                    videoUri: isCopiedRecoveryUri(recovered.videoUri, "videos")
                        ? recovered.videoUri
                        : current.videoUri,
                    videoThumbnailUri: isCopiedRecoveryUri(recovered.videoThumbnailUri, "thumbnails")
                        ? recovered.videoThumbnailUri
                        : current.videoThumbnailUri,
                    audioUri: isCopiedRecoveryUri(recovered.audioUri, "audio")
                        ? recovered.audioUri
                        : current.audioUri,
                };
            });
            await importRecords(recoveredRecords, Array.from(recoveredTags));
            await requireCompleteBackupAfterRestore();
            await refreshCompleteBackupReminder();
            if (Platform.OS !== "web") {
                await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            }
            const mediaSummary = mediaCopied > 0
                ? ` ${mediaCopied} attached media file${mediaCopied !== 1 ? "s were" : " was"} copied.`
                : "";
            const missingSummary = mediaMissing > 0
                ? ` ${mediaMissing} referenced media file${mediaMissing !== 1 ? "s were" : " was"} no longer available.`
                : "";
            Alert.alert("Recovery Complete", `${recoveredRecords.length} memor${recoveredRecords.length === 1 ? "y was" : "ies were"} restored or repaired.${mediaSummary}${missingSummary}\n\nPlease create a complete backup now.`);
        }
        catch (error) {
            Alert.alert("Recovery Failed", String(error));
        }
        finally {
            setRecoveringPreviousData(false);
        }
    };
    const handlePreviousDataRecovery = async () => {
        if (Platform.OS === "web") {
            Alert.alert("Android only", "Open this tool inside Expo Go on the phone that held your memories.");
            return;
        }
        setRecoveringPreviousData(true);
        try {
            const candidates = await scanPreviousExpoData();
            setRecoveringPreviousData(false);
            if (candidates.length === 0) {
                Alert.alert("No Previous Data Found", "No older Memory Records files were visible to this Expo Go session. Do not uninstall Expo Go; an existing JSON or Complete backup may still restore your notes.");
                return;
            }
            const uniqueIds = new Set(candidates.flatMap((candidate) => candidate.records.map((record) => record.id)));
            Alert.alert("Previous Data Found", `${uniqueIds.size} memor${uniqueIds.size === 1 ? "y" : "ies"} found in ${candidates.length} previous app storage ${candidates.length === 1 ? "folder" : "folders"}.\n\nRecovery will copy them into this version and keep any current records. The old data will not be deleted.`, [
                { text: "Cancel", style: "cancel" },
                {
                    text: "Recover",
                    onPress: () => {
                        performPreviousDataRecovery(candidates).catch(() => { });
                    },
                },
            ]);
        }
        catch (error) {
            setRecoveringPreviousData(false);
            Alert.alert("Scan Failed", String(error));
        }
    };
    const processImportText = async (text: string) => {
        const parsed = JSON.parse(text);
        const rawRecords = Array.isArray(parsed) ? parsed : parsed?.records;
        if (!Array.isArray(rawRecords))
            throw new Error("JSON does not contain a valid records array.");
        const incoming = rawRecords.filter((r: unknown): r is MemoryRecord => !!r && typeof r === "object" && typeof (r as MemoryRecord).id === "string" && typeof (r as MemoryRecord).note === "string");
        if (!incoming.length)
            throw new Error("No valid records found in the backup.");
        const incomingTags = Array.isArray(parsed?.tags) ? parsed.tags.filter((t: unknown): t is string => typeof t === "string") : [];
        await importRecords(incoming, incomingTags);
        if (Platform.OS !== "web")
            await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        return incoming.length;
    };
    const handleImportConfirm = async () => {
        if (!ensureSnapshotIdle())
            return;
        Keyboard.dismiss();
        setImporting(true);
        try {
            const count = await processImportText(importText.trim());
            setImportModalVisible(false);
            setImportText("");
            Alert.alert("Import Complete", `${count} record${count !== 1 ? "s" : ""} restored.`);
        }
        catch (e) {
            Alert.alert("Import Failed", `Could not parse the pasted content:\n${String(e)}`);
        }
        finally {
            setImporting(false);
        }
    };
    const handlePickJsonFile = async () => {
        if (!ensureSnapshotIdle())
            return;
        try {
            const result = await DocumentPicker.getDocumentAsync({
                type: ["application/json", "text/plain", "text/json", "*/*"],
                multiple: false,
                copyToCacheDirectory: true,
            });
            if (result.canceled || result.assets.length === 0)
                return;
            setImporting(true);
            const content = await readFileContent(result.assets[0].uri);
            const count = await processImportText(content.trim());
            setImportModalVisible(false);
            setImportText("");
            Alert.alert("Import Complete", `${count} record${count !== 1 ? "s" : ""} restored.`);
        }
        catch (e) {
            Alert.alert("Import Failed", `Could not read the file:\n${String(e)}`);
        }
        finally {
            setImporting(false);
        }
    };
    const readFileContent = async (uri: string): Promise<string> => {
        try {
            return await FileSystem.readAsStringAsync(uri, {
                encoding: FileSystem.EncodingType.UTF8,
            });
        }
        catch {
            const res = await fetch(uri);
            if (!res.ok)
                throw new Error(`HTTP ${res.status}`);
            return await res.text();
        }
    };
    const handleLanguageSelect = async (lang: VoiceLanguage) => {
        if (Platform.OS !== "web")
            await Haptics.selectionAsync();
        await updateSettings({ voiceLanguage: lang });
    };
    const handleDeleteTag = (tag: string) => {
        Alert.alert(`Delete tag "#${tag}"?`, "This removes it from the tag list. Existing records that use it are not affected.", [
            { text: "Cancel", style: "cancel" },
            { text: "Delete", style: "destructive", onPress: () => deleteTag(tag) },
        ]);
    };
    const handleRestoreLocalSnapshot = (snapshot: SnapshotSummary) => {
        if (!ensureSnapshotIdle())
            return;
        Alert.alert("Restore local snapshot?", `${new Date(snapshot.createdAt).toLocaleString()}\n\n${snapshot.recordCount} records and ${snapshot.mediaCount} media files will be staged and verified. Matching IDs will be replaced; unrelated current records stay.`, [
            { text: "Cancel", style: "cancel" },
            {
                text: "Restore",
                onPress: () => {
                    (async () => {
                        setSnapshotBusy(true);
                        setSnapshotRestoreProgress({ stage: "Preparing snapshot restore", current: 0, total: 0 });
                        let staged: Awaited<ReturnType<typeof stageLocalSnapshotRestore>> | null = null;
                        let committed = false;
                        try {
                            staged = await stageLocalSnapshotRestore(snapshot.id, setSnapshotRestoreProgress);
                            setSnapshotRestoreProgress({
                                stage: "Restoring memories and tags",
                                current: 0,
                                total: staged.records.length,
                            });
                            await importRecords(staged.records, staged.tags);
                            committed = true;
                            await requireCompleteBackupAfterRestore();
                            await refreshCompleteBackupReminder();
                            setSnapshotRestoreProgress({
                                stage: "Restoring settings",
                                current: staged.records.length,
                                total: staged.records.length,
                            });
                            const restoredSettings = isSnapshotTestBuild
                                ? { ...staged.settings, snapshotTestDate: settings.snapshotTestDate }
                                : staged.settings;
                            await updateSettings(restoredSettings);
                            await refreshLocalSnapshots();
                            Alert.alert("Snapshot restored", "Matching memories were replaced and unrelated memories were kept.\n\nCreate a fresh complete backup now to protect the restored library outside this device.", [
                                {
                                    text: "Remind Me Later",
                                    onPress: () => {
                                        snoozeCompleteBackupReminder()
                                            .then(refreshCompleteBackupReminder)
                                            .catch(() => { });
                                    },
                                },
                                {
                                    text: "Create Backup",
                                    onPress: () => {
                                        handleCreateCompleteBackup().catch(() => { });
                                    },
                                },
                            ]);
                        }
                        catch (error) {
                            if (staged && !committed)
                                await discardLocalSnapshotRestore(staged);
                            Alert.alert(committed ? "Restore completed with a warning" : "Snapshot restore failed", String(error));
                        }
                        finally {
                            setSnapshotRestoreProgress(null);
                            setSnapshotBusy(false);
                        }
                    })().catch(() => { });
                },
            },
        ]);
    };
    const handleCreateLocalSnapshot = async () => {
        if (!ensureSnapshotIdle())
            return;
        setSnapshotBusy(true);
        setSnapshotOperationProgress({ stage: "Preparing local snapshot", current: 0, total: records.length });
        try {
            await withSnapshotWakeLock(() => createLocalSnapshot(records, knownTags, settings, setSnapshotOperationProgress));
            await refreshLocalSnapshots();
            DeviceEventEmitter.emit("localSnapshotChanged", { invalidateAutomaticCheck: true });
            Alert.alert("Snapshot created", "A verified device-only snapshot is ready. This does not replace a portable Complete backup.");
        }
        catch (error) {
            Alert.alert("Could not create snapshot", String(error));
        }
        finally {
            setSnapshotOperationProgress(null);
            setSnapshotBusy(false);
        }
    };
    const handleDeleteLocalSnapshot = (snapshot: SnapshotSummary) => {
        if (!ensureSnapshotIdle())
            return;
        Alert.alert("Delete local snapshot?", `${new Date(snapshot.createdAt).toLocaleString()}\n\nThis restore point will be removed. Other retained snapshots are not affected.`, [
            { text: "Cancel", style: "cancel" },
            {
                text: "Delete",
                style: "destructive",
                onPress: () => {
                    (async () => {
                        setSnapshotBusy(true);
                        setSnapshotOperationProgress({ stage: "Checking snapshot history", current: 0, total: 0 });
                        try {
                            await withSnapshotWakeLock(() => deleteLocalSnapshot(snapshot.id, setSnapshotOperationProgress));
                            await refreshLocalSnapshots();
                            DeviceEventEmitter.emit("localSnapshotChanged", { invalidateAutomaticCheck: true });
                        }
                        catch (error) {
                            Alert.alert("Could not delete snapshot", String(error));
                        }
                        finally {
                            setSnapshotOperationProgress(null);
                            setSnapshotBusy(false);
                        }
                    })().catch(() => { });
                },
            },
        ]);
    };
    const handleAddTag = async () => {
        const normalized = newTagDraft.trim();
        if (!normalized)
            return;
        await addTag(normalized);
        setNewTagDraft("");
        Keyboard.dismiss();
    };
    const handleStorageDiagnostic = async () => {
        try {
            const rawRecords = await AsyncStorage.getItem("mr_records");
            const rawTags = await AsyncStorage.getItem("mr_tags");
            const rawSettings = await AsyncStorage.getItem("mr_settings");
            let recordCount = 0;
            let firstRecordDate = "—";
            if (rawRecords) {
                try {
                    const arr = JSON.parse(rawRecords);
                    recordCount = arr.length;
                    if (arr.length > 0)
                        firstRecordDate = arr[arr.length - 1].date ?? "unknown";
                }
                catch { }
            }
            const tagCount = rawTags ? (() => { try {
                return JSON.parse(rawTags).length;
            }
            catch {
                return 0;
            } })() : 0;
            const hasSettings = !!rawSettings;
            Alert.alert("Storage Diagnostic", `Records in storage: ${recordCount}` +
                (recordCount > 0 ? `\nOldest record date: ${firstRecordDate}` : "\n⚠️ No records found in storage") +
                `\n\nTags saved: ${tagCount}` +
                `\nSettings present: ${hasSettings ? "yes" : "no"}`);
        }
        catch (e) {
            Alert.alert("Diagnostic Error", String(e));
        }
    };
    const handleResetAllData = () => {
        if (!ensureSnapshotIdle())
            return;
        Alert.alert("Reset All Data", "This will permanently delete all records, tags, and settings. This cannot be undone.", [
            { text: "Cancel", style: "cancel" },
            {
                text: "Reset Everything",
                style: "destructive",
                onPress: async () => {
                    await resetAllData();
                    Alert.alert("Done", "All data has been cleared.");
                },
            },
        ]);
    };
    const s = StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        header: {
            paddingTop: Platform.OS === "web" ? 67 : insets.top + 16,
            paddingHorizontal: 20,
            paddingBottom: 16,
            backgroundColor: colors.background,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
        },
        title: {
            fontSize: 24,
            fontFamily: "Inter_700Bold",
            color: colors.foreground,
        },
        scroll: { flex: 1 },
        section: {
            paddingHorizontal: 20,
            paddingTop: 24,
        },
        sectionTitle: {
            fontSize: 12,
            fontFamily: "Inter_600SemiBold",
            color: colors.mutedForeground,
            textTransform: "uppercase",
            letterSpacing: 0.8,
            marginBottom: 12,
        },
        card: {
            backgroundColor: colors.card,
            borderRadius: colors.radius,
            borderWidth: 1,
            borderColor: colors.border,
            overflow: "hidden",
        },
        row: {
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 16,
            paddingVertical: 14,
            gap: 12,
        },
        rowBorder: {
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
        },
        rowLabel: {
            fontSize: 14,
            fontFamily: "Inter_500Medium",
            color: colors.foreground,
            flex: 1,
        },
        rowValue: {
            fontSize: 14,
            fontFamily: "Inter_400Regular",
            color: colors.mutedForeground,
        },
        snapshotRow: {
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 14,
            paddingVertical: 12,
            gap: 8,
        },
        snapshotAction: {
            width: 34,
            height: 34,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 17,
            backgroundColor: colors.surface,
        },
        label: {
            fontSize: 13,
            fontFamily: "Inter_500Medium",
            color: colors.foreground,
            marginBottom: 6,
        },
        input: {
            backgroundColor: colors.card,
            borderRadius: colors.radius,
            borderWidth: 1,
            borderColor: colors.border,
            paddingHorizontal: 14,
            paddingVertical: 12,
            fontSize: 15,
            fontFamily: "Inter_400Regular",
            color: colors.foreground,
            marginBottom: 12,
        },
        saveBtn: {
            backgroundColor: colors.primary,
            borderRadius: colors.radius,
            paddingVertical: 14,
            alignItems: "center",
            marginTop: 4,
        },
        saveBtnText: {
            fontSize: 15,
            fontFamily: "Inter_600SemiBold",
            color: colors.primaryForeground,
        },
        collapsibleHeader: {
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 12,
        },
        tagCloud: {
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 8,
        },
        addTagRow: {
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            marginBottom: 12,
        },
        addTagInput: {
            flex: 1,
            minHeight: 38,
            paddingHorizontal: 12,
            borderRadius: colors.radius,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.card,
            color: colors.foreground,
            fontSize: 14,
            fontFamily: "Inter_400Regular",
        },
        addTagButton: {
            minHeight: 38,
            paddingHorizontal: 12,
            borderRadius: colors.radius,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.primary,
        },
        addTagButtonText: {
            color: colors.primaryForeground,
            fontSize: 13,
            fontFamily: "Inter_600SemiBold",
        },
        tagPill: {
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 14,
            backgroundColor: colors.card,
            borderWidth: 1,
            borderColor: colors.border,
        },
        tagPillText: {
            fontSize: 13,
            fontFamily: "Inter_500Medium",
            color: colors.foreground,
        },
        snapshotTestActions: {
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 8,
            marginTop: 6,
        },
        snapshotTestButton: {
            minHeight: 36,
            paddingHorizontal: 11,
            borderRadius: colors.radius,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.primary,
        },
        snapshotTestButtonText: {
            color: colors.primaryForeground,
            fontSize: 12,
            fontFamily: "Inter_600SemiBold",
        },
        infoBox: {
            backgroundColor: colors.surface,
            borderRadius: colors.radius,
            padding: 14,
            gap: 6,
        },
        infoTitle: {
            fontSize: 13,
            fontFamily: "Inter_600SemiBold",
            color: colors.accent,
        },
        infoText: {
            fontSize: 13,
            fontFamily: "Inter_400Regular",
            color: colors.mutedForeground,
            lineHeight: 18,
        },
        destructiveRow: {
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            padding: 14,
        },
        destructiveText: {
            fontSize: 15,
            fontFamily: "Inter_500Medium",
            color: colors.destructive,
        },
        status: {
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
        },
        statusDot: {
            width: 8,
            height: 8,
            borderRadius: 4,
        },
        langRow: {
            flexDirection: "row",
            gap: 10,
        },
        langChip: {
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            paddingVertical: 12,
            borderRadius: colors.radius,
            borderWidth: 1.5,
            borderColor: colors.border,
            backgroundColor: colors.card,
        },
        langChipActive: {
            borderColor: colors.primary,
            backgroundColor: colors.primary + "18",
        },
        langFlag: {
            fontSize: 18,
        },
        langLabel: {
            fontSize: 13,
            fontFamily: "Inter_500Medium",
            color: colors.mutedForeground,
        },
        langLabelActive: {
            color: colors.primary,
            fontFamily: "Inter_600SemiBold",
        },
        langCheck: {
            position: "absolute",
            top: 6,
            right: 6,
        },
        modalOverlay: {
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.45)",
            justifyContent: "flex-end",
        },
        progressOverlay: {
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.6)",
            alignItems: "center",
            justifyContent: "center",
            padding: 28,
        },
        progressCard: {
            width: "100%",
            maxWidth: 360,
            borderRadius: 18,
            padding: 24,
            alignItems: "center",
            gap: 12,
            backgroundColor: colors.card,
            borderWidth: 1,
            borderColor: colors.border,
        },
        progressTitle: {
            fontSize: 18,
            fontFamily: "Inter_600SemiBold",
            color: colors.foreground,
            textAlign: "center",
        },
        progressLabel: {
            fontSize: 14,
            fontFamily: "Inter_400Regular",
            color: colors.mutedForeground,
            textAlign: "center",
        },
        progressTrack: {
            width: "100%",
            height: 8,
            borderRadius: 4,
            overflow: "hidden",
            backgroundColor: colors.border,
        },
        progressFill: {
            height: "100%",
            borderRadius: 4,
            backgroundColor: colors.primary,
        },
        progressHint: {
            fontSize: 12,
            fontFamily: "Inter_400Regular",
            color: colors.mutedForeground,
            textAlign: "center",
        },
        modalSheet: {
            backgroundColor: colors.background,
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            padding: 20,
            paddingTop: 12,
            gap: 12,
        },
        modalHandle: {
            width: 36,
            height: 4,
            borderRadius: 2,
            backgroundColor: colors.border,
            alignSelf: "center",
            marginBottom: 4,
        },
        modalTitle: {
            fontSize: 17,
            fontFamily: "Inter_600SemiBold",
            color: colors.foreground,
        },
        modalHint: {
            fontSize: 13,
            fontFamily: "Inter_400Regular",
            color: colors.mutedForeground,
            lineHeight: 18,
        },
        importInput: {
            borderWidth: 1,
            borderRadius: colors.radius,
            padding: 12,
            fontFamily: "Inter_400Regular",
            fontSize: 13,
            minHeight: 140,
            backgroundColor: colors.surface,
        },
        modalActions: {
            flexDirection: "row",
            gap: 10,
        },
        modalBtn: {
            flex: 1,
            paddingVertical: 13,
            borderRadius: colors.radius,
            alignItems: "center",
        },
        modalBtnText: {
            fontSize: 15,
            fontFamily: "Inter_600SemiBold",
        },
    });
    return (<View style={s.container}>
      <Modal visible={completeBackupBusy} transparent animationType="fade" statusBarTranslucent onRequestClose={() => { }}>
        <View style={s.progressOverlay} accessibilityRole="progressbar" accessibilityLabel={completeBackupOperation === "restore"
            ? "Complete restore in progress"
            : "Complete backup in progress"}>
          <View style={s.progressCard}>
            <ActivityIndicator size="large" color={colors.primary}/>
            <Text style={s.progressTitle}>
              {completeBackupOperation === "restore"
            ? "Restoring complete backup"
            : "Creating complete backup"}
            </Text>
            <Text style={s.progressLabel}>
              {completeBackupProgress?.label ?? "Preparing…"}
              {completeBackupProgress && completeBackupProgress.total > 0
            ? `  ${completeBackupProgress.current}/${completeBackupProgress.total}`
            : ""}
            </Text>
            {completeBackupProgress && completeBackupProgress.total > 0 && (<View style={s.progressTrack}>
                <View style={[
                s.progressFill,
                {
                    width: `${Math.min(100, Math.max(0, (completeBackupProgress.current / completeBackupProgress.total) * 100))}%`,
                },
            ]}/>
              </View>)}
            <Text style={s.progressHint}>
              Keep Memory Records open until this finishes.
            </Text>
          </View>
        </View>
      </Modal>

      <Modal visible={snapshotRestoreProgress !== null} transparent animationType="fade" statusBarTranslucent onRequestClose={() => { }}>
        <View style={s.progressOverlay} accessibilityRole="progressbar" accessibilityLabel="Local snapshot restore in progress">
          <View style={s.progressCard}>
            <ActivityIndicator size="large" color={colors.primary}/>
            <Text style={s.progressTitle}>Restoring local snapshot</Text>
            <Text style={s.progressLabel}>
              {snapshotRestoreProgress?.stage ?? "Preparing…"}
              {snapshotRestoreProgress && snapshotRestoreProgress.total > 0
            ? `  ${snapshotRestoreProgress.current}/${snapshotRestoreProgress.total}`
            : ""}
            </Text>
            {snapshotRestoreProgress && snapshotRestoreProgress.total > 0 && (<View style={s.progressTrack}>
                <View style={[
                s.progressFill,
                {
                    width: `${Math.min(100, Math.max(0, (snapshotRestoreProgress.current / snapshotRestoreProgress.total) * 100))}%`,
                },
            ]}/>
              </View>)}
            <Text style={s.progressHint}>
              Keep Memory Records open until the restore finishes.
            </Text>
          </View>
        </View>
      </Modal>

      
      <Modal visible={importModalVisible} animationType="slide" transparent onRequestClose={() => setImportModalVisible(false)}>
        <Pressable style={s.modalOverlay} onPress={() => { Keyboard.dismiss(); setImportModalVisible(false); }}>
          <Pressable style={[s.modalSheet, { paddingBottom: insets.bottom + 16 }]} onPress={() => { }}>
            <View style={s.modalHandle}/>
            <Text style={s.modalTitle}>Import Backup</Text>
            <Text style={s.modalHint}>
              Pick your JSON backup file, or paste JSON below. Records are merged, nothing is deleted.
            </Text>

            
            <Pressable style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            backgroundColor: colors.primary,
            borderRadius: colors.radius,
            paddingVertical: 12,
            opacity: importing ? 0.6 : 1,
        }} onPress={handlePickJsonFile} disabled={importing}>
              <Feather name="file" size={16} color={colors.primaryForeground}/>
              <Text style={{ fontSize: 15, fontFamily: "Inter_600SemiBold", color: colors.primaryForeground }}>
                {importing ? "Importing…" : "Pick JSON file"}
              </Text>
            </Pressable>

            
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ flex: 1, height: 1, backgroundColor: colors.border }}/>
              <Text style={{ fontSize: 12, fontFamily: "Inter_400Regular", color: colors.mutedForeground }}>
                or paste text
              </Text>
              <View style={{ flex: 1, height: 1, backgroundColor: colors.border }}/>
            </View>

            <TextInput style={[s.importInput, { color: colors.foreground, borderColor: colors.border }]} placeholder={"Paste JSON backup here…"} placeholderTextColor={colors.mutedForeground} value={importText} onChangeText={setImportText} multiline autoCorrect={false} autoCapitalize="none" textAlignVertical="top"/>
            <View style={s.modalActions}>
              <Pressable style={[s.modalBtn, { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1 }]} onPress={() => setImportModalVisible(false)}>
                <Text style={[s.modalBtnText, { color: colors.foreground }]}>Cancel</Text>
              </Pressable>
              <Pressable style={[s.modalBtn, { backgroundColor: colors.primary, opacity: (importing || importText.trim().length === 0) ? 0.4 : 1 }]} onPress={handleImportConfirm} disabled={importing || importText.trim().length === 0}>
                <Text style={[s.modalBtnText, { color: colors.primaryForeground }]}>
                  {importing ? "Importing…" : "Import text"}
                </Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      

      <View style={s.header}>
        <Text style={s.title}>Settings</Text>
      </View>

      <KeyboardAwareScrollView style={s.scroll} contentContainerStyle={{
            paddingBottom: Platform.OS === "web" ? 100 : insets.bottom + 80,
        }}>
        
        <View style={s.section}>
          <Text style={s.sectionTitle}>Voice-to-Text Language</Text>
          <View style={s.langRow}>
            {VOICE_LANGUAGES.map((lang) => {
            const active = settings.voiceLanguage === lang.code;
            return (<Pressable key={lang.code} style={[s.langChip, active && s.langChipActive]} onPress={() => handleLanguageSelect(lang.code)}>
                  <Text style={s.langFlag}>{lang.flag}</Text>
                  <Text style={[s.langLabel, active && s.langLabelActive]}>
                    {lang.label}
                  </Text>
                  {active && (<View style={s.langCheck}>
                      <Feather name="check" size={11} color={colors.primary}/>
                    </View>)}
                </Pressable>);
        })}
          </View>
          <View style={{ height: 6 }}/>
          <View style={s.infoBox}>
            <Text style={[s.infoText, { fontSize: 12 }]}>
              Selected language is used for speech recognition when recording voice notes. Default: Français.
            </Text>
          </View>
        </View>

        
        <View style={s.section}>
          <Pressable style={s.collapsibleHeader} onPress={() => setTagsCollapsed((v) => !v)} hitSlop={6}>
            <Text style={s.sectionTitle}>Tags{knownTags.length > 0 ? ` (${knownTags.length})` : ""}</Text>
            <Feather name={tagsCollapsed ? "chevron-down" : "chevron-up"} size={14} color={colors.mutedForeground}/>
          </Pressable>
          {!tagsCollapsed && (<>
              <View style={s.addTagRow}>
                <TextInput style={s.addTagInput} value={newTagDraft} onChangeText={setNewTagDraft} placeholder="new tag" placeholderTextColor={colors.mutedForeground} autoCapitalize="none" autoCorrect={false} returnKeyType="done" onSubmitEditing={handleAddTag} maxLength={30}/>
                <Pressable style={s.addTagButton} onPress={handleAddTag}>
                  <Text style={s.addTagButtonText}>Add</Text>
                </Pressable>
              </View>
              {knownTags.length === 0 ? (<View style={s.infoBox}>
                  <Text style={s.infoText}>No tags yet. Add your first tag above.</Text>
                </View>) : (<View style={s.tagCloud}>
                  {knownTags.map((tag) => (<View key={tag} style={s.tagPill}>
                      <Text style={s.tagPillText}>#{tag}</Text>
                      <Pressable onPress={() => handleDeleteTag(tag)} hitSlop={8}>
                        <Feather name="x" size={12} color={colors.mutedForeground}/>
                      </Pressable>
                    </View>))}
                </View>)}
            </>)}
        </View>

        
        <View style={s.section}>
          <Text style={s.sectionTitle}>App Security</Text>
          <AppLockSettings />
        </View>

        
        <View style={s.section}>
          <Text style={s.sectionTitle}>Local Snapshot History</Text>
          {isSnapshotTestBuild ? (<View style={[s.infoBox, { borderWidth: 1, borderColor: colors.primary }]}>
              <Text style={s.infoTitle}>Snapshot test build</Text>
              <Text style={s.infoText}>
                Simulated date: {new Date(settings.snapshotTestDate ?? Date.now()).toLocaleString()}{"\n"}
                Snapshot logic v{SNAPSHOT_CHANGE_LOGIC_VERSION} — date changes ignored{"\n"}
                Retention cleanup: {snapshotStatus
                ? snapshotStatus.cleanupBlocked
                    ? "BLOCKED — incomplete inventory was detected; no snapshots will be deleted"
                    : "active"
                : "checking…"}
              </Text>
              <View style={s.snapshotTestActions}>
                <Pressable style={s.snapshotTestButton} onPress={() => advanceSnapshotTestDate(1)}>
                  <Text style={s.snapshotTestButtonText}>Advance 1 day</Text>
                </Pressable>
                <Pressable style={s.snapshotTestButton} onPress={() => advanceSnapshotTestDate(7)}>
                  <Text style={s.snapshotTestButtonText}>Advance 7 days</Text>
                </Pressable>
                <Pressable style={s.snapshotTestButton} onPress={() => updateSettings({ snapshotTestDate: undefined })}>
                  <Text style={s.snapshotTestButtonText}>Use real time</Text>
                </Pressable>
                <Pressable style={[s.snapshotTestButton, { backgroundColor: colors.destructive }]} onPress={handleResetSnapshotTestHistory} disabled={snapshotBusy}>
                  <Text style={s.snapshotTestButtonText}>Reset snapshot history</Text>
                </Pressable>
              </View>
            </View>) : null}
          <View style={s.infoBox}>
            <Text style={s.infoTitle}>Balanced device-only protection</Text>
            <Text style={s.infoText}>
              Automatic snapshots run at most once per local calendar day, only after records, tags, or settings change. They wait for two quiet minutes on the Memories screen and do not start during capture, import, restore, or export. Retention keeps 7 daily, 4 weekly, and 3 monthly restore points. Snapshots stay on this device; media is deduplicated in a verified local vault.
            </Text>
          </View>
          <View style={[s.card, { marginTop: 10 }]}>
            <Pressable style={[s.row, s.rowBorder]} onPress={() => updateSettings({ automaticSnapshotsEnabled: !settings.automaticSnapshotsEnabled })} disabled={snapshotBusy}>
              <Feather name={settings.automaticSnapshotsEnabled ? "check-circle" : "circle"} size={18} color={settings.automaticSnapshotsEnabled ? colors.success : colors.mutedForeground}/>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={s.rowLabel}>Automatic snapshots</Text>
                <Text style={[s.rowValue, { fontSize: 12 }]}>
                  {settings.automaticSnapshotsEnabled ? "Enabled after two quiet minutes on the Memories screen" : "Disabled"}
                </Text>
              </View>
            </Pressable>
            <View style={[s.row, s.rowBorder]}>
              <Feather name="shield" size={17} color={colors.primary}/>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={s.rowLabel}>Last successful snapshot</Text>
                <Text style={[s.rowValue, { fontSize: 12 }]}>
                  {snapshotStatus?.lastSuccessAt
            ? new Date(snapshotStatus.lastSuccessAt).toLocaleString()
            : snapshotStatus
                ? "No verified snapshot yet"
                : "Checking snapshot status…"}
                </Text>
                {snapshotStatus?.lastError ? (<Text style={[s.rowValue, { fontSize: 11, color: colors.destructive }]}>
                    Last attempt failed: {snapshotStatus.lastError}
                  </Text>) : null}
              </View>
            </View>
            <Pressable style={s.row} onPress={handleCreateLocalSnapshot} disabled={snapshotBusy || automaticSnapshotRunning || Platform.OS === "web"} accessibilityLabel="Create local snapshot now" testID="create-local-snapshot-now">
              <Feather name="save" size={17} color={colors.primary}/>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={s.rowLabel}>Create snapshot now</Text>
                <Text style={[s.rowValue, { fontSize: 12 }]}>
                  {automaticSnapshotRunning ? "An automatic snapshot is running" : "Create a verified device-only restore point without waiting"}
                </Text>
              </View>
            </Pressable>
          </View>
          {snapshotOperationProgress ? (<View style={[s.infoBox, { marginTop: 10 }]} accessibilityRole="progressbar">
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <ActivityIndicator size="small" color={colors.primary}/>
                <Text style={[s.infoTitle, { flex: 1 }]}>{snapshotOperationProgress.stage}</Text>
              </View>
              {snapshotOperationProgress.total > 0 ? (<>
                  <Text style={s.infoText}>
                    {snapshotOperationProgress.unit === "bytes"
                    ? `${formatBytes(snapshotOperationProgress.current)} of ${formatBytes(snapshotOperationProgress.total)}`
                    : `${snapshotOperationProgress.current} of ${snapshotOperationProgress.total}`}
                  </Text>
                  <View style={s.progressTrack}>
                    <View style={[s.progressFill, {
                        width: `${Math.min(100, Math.max(0, snapshotOperationProgress.current / snapshotOperationProgress.total * 100))}%`,
                    }]}/>
                  </View>
                </>) : null}
              <Text style={s.infoText}>Keep the app open. You can continue using Memory Records.</Text>
            </View>) : null}
          <View style={{ height: 10 }}/>
          {localSnapshots.length === 0 ? (<View style={s.infoBox}>
              <Text style={s.infoText}>No retained snapshots yet. Leave the Memories screen open for two quiet minutes after a change, or use Create snapshot now.</Text>
            </View>) : (<View style={s.card}>
              {localSnapshots.map((snapshot, index) => (<View key={snapshot.id} style={[s.snapshotRow, index < localSnapshots.length - 1 && s.rowBorder]}>
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={s.rowLabel}>{new Date(snapshot.createdAt).toLocaleString()}</Text>
                    <Text style={[s.rowValue, { fontSize: 12 }]}>
                      {snapshot.status === "verified" ? "Verified" : "Invalid"} · {snapshot.recordCount} records · {snapshot.mediaCount} media
                    </Text>
                  </View>
                  <Pressable style={s.snapshotAction} onPress={() => handleRestoreLocalSnapshot(snapshot)} disabled={snapshotBusy || snapshot.status !== "verified"} accessibilityLabel="Restore local snapshot">
                    <Feather name="rotate-ccw" size={16} color={snapshot.status === "verified" ? colors.primary : colors.mutedForeground}/>
                  </Pressable>
                  <Pressable style={s.snapshotAction} onPress={() => handleDeleteLocalSnapshot(snapshot)} disabled={snapshotBusy} accessibilityLabel="Delete local snapshot">
                    <Feather name="trash-2" size={16} color={colors.destructive}/>
                  </Pressable>
                </View>))}
            </View>)}
        </View>

        
        
        <View style={s.section}>
          <Text style={s.sectionTitle}>Backup & Restore</Text>
          {completeBackupReminder?.due && (<View style={{
                backgroundColor: colors.card,
                borderWidth: 1,
                borderColor: colors.primary,
                borderRadius: colors.radius,
                padding: 14,
                gap: 10,
                marginBottom: 12,
            }}>
              <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}>
                <Feather name="alert-triangle" size={19} color={colors.primary}/>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={s.rowLabel}>Complete backup recommended</Text>
                  <Text style={s.rowValue}>
                    {completeBackupReminder.reason === "never-backed-up"
                ? "Your memories and attached media have not yet been saved in a portable complete backup."
                : completeBackupReminder.reason === "restore"
                    ? "Your data was restored or recovered. Create a fresh complete backup of the current library."
                    : completeBackupReminder.reason === "changes"
                        ? `${completeBackupReminder.changedRecordCount} memories have been created or edited since your last complete backup.`
                        : `Your last complete backup was ${completeBackupReminder.lastSuccessfulBackupAt
                            ? new Date(completeBackupReminder.lastSuccessfulBackupAt).toLocaleDateString()
                            : "more than 30 days ago"}.`}
                  </Text>
                </View>
              </View>
              <View style={{ flexDirection: "row", gap: 10 }}>
                <Pressable style={[s.modalBtn, { backgroundColor: colors.primary }]} onPress={handleCreateCompleteBackup} disabled={completeBackupBusy}>
                  <Text style={[s.modalBtnText, { color: colors.primaryForeground }]}>
                    Create Backup
                  </Text>
                </Pressable>
                <Pressable style={[s.modalBtn, { backgroundColor: colors.muted }]} onPress={() => {
                snoozeCompleteBackupReminder()
                    .then(refreshCompleteBackupReminder)
                    .catch(() => { });
            }}>
                  <Text style={[s.modalBtnText, { color: colors.foreground }]}>
                    Remind Me Later
                  </Text>
                </Pressable>
              </View>
            </View>)}
          <View style={s.infoBox}>
            <Text style={s.infoText}>
              <Text style={{ fontFamily: "Inter_600SemiBold" }}>Complete backup</Text> creates one portable .mrbak archive containing records, settings, photos, videos, and thumbnails. On Android, choose a folder. On iPhone, choose Save to Files in the share sheet and confirm that you saved it. Restore by selecting the .mrbak file in the file picker.{"\n\n"}
              <Text style={{ fontFamily: "Inter_600SemiBold" }}>JSON backup</Text> remains available as a small, portable records-and-tags backup, but it does not contain media files. Import merges a backup without deleting unrelated records.{"\n\n"}
              
            </Text>
          </View>
          <View style={s.card}>
            <Pressable style={[s.row, s.rowBorder, completeBackupBusy && { opacity: 0.55 }]} onPress={handleCreateCompleteBackup} disabled={completeBackupBusy}>
              <Feather name="archive" size={18} color={colors.primary}/>
              <View style={{ flex: 1 }}>
                <Text style={s.rowLabel}>
                  {completeBackupProgress
            ? `${completeBackupProgress.label} ${completeBackupProgress.current}/${completeBackupProgress.total}`
            : "Create complete backup"}
                </Text>
                <Text style={s.rowValue}>Records, settings, and all accessible media</Text>
              </View>
              <Feather name="chevron-right" size={18} color={colors.mutedForeground}/>
            </Pressable>
            <Pressable style={[s.row, s.rowBorder, completeBackupBusy && { opacity: 0.55 }]} onPress={handleRestoreCompleteBackup} disabled={completeBackupBusy}>
              <Feather name="folder-plus" size={18} color={colors.primary}/>
              <View style={{ flex: 1 }}>
                <Text style={s.rowLabel}>Restore complete backup</Text>
                <Text style={s.rowValue}>Select a .mrbak archive</Text>
              </View>
              <Feather name="chevron-right" size={18} color={colors.mutedForeground}/>
            </Pressable>
            {canRecoverPreviousExpoGoData && (<Pressable style={[s.row, s.rowBorder, recoveringPreviousData && { opacity: 0.55 }]} onPress={handlePreviousDataRecovery} disabled={recoveringPreviousData}>
                <Feather name="rotate-ccw" size={18} color={colors.primary}/>
                <View style={{ flex: 1 }}>
                  <Text style={s.rowLabel}>
                    {recoveringPreviousData ? "Scanning previous app data…" : "Recover previous Expo Go data"}
                  </Text>
                  <Text style={s.rowValue}>One-time recovery after an SDK or project update</Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.mutedForeground}/>
              </Pressable>)}
            <Pressable style={[s.row, s.rowBorder]} onPress={handleExport}>
              <Feather name="upload" size={18} color={colors.primary}/>
              <Text style={s.rowLabel}>Export JSON backup</Text>
              <Text style={s.rowValue}>{records.length} record{records.length !== 1 ? "s" : ""}</Text>
            </Pressable>
            <Pressable style={[s.row, s.rowBorder]} onPress={() => { setImportText(""); setImportModalVisible(true); }}>
              <Feather name="download" size={18} color={colors.primary}/>
              <Text style={s.rowLabel}>Import from JSON backup</Text>
              <Feather name="chevron-right" size={16} color={colors.mutedForeground}/>
            </Pressable>
            
            
          </View>
        </View>

        
        <View style={s.section}>
          <Text style={s.sectionTitle}>Storage</Text>
          <View style={s.card}>
            <View style={[s.row, s.rowBorder]}>
              <Feather name="video" size={18} color={colors.primary}/>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={s.rowLabel}>Saved videos</Text>
                <Text style={[s.rowValue, { fontSize: 12 }]}>
                  {videoStorage === null
            ? "Calculating…"
            : videoStorage.fileCount === 0
                ? "No videos saved"
                : `${videoStorage.fileCount} file${videoStorage.fileCount !== 1 ? "s" : ""}`}
                </Text>
              </View>
              <Text style={[s.rowValue, { fontFamily: "Inter_600SemiBold", color: colors.foreground }]}>
                {videoStorage === null ? "—" : formatBytes(videoStorage.bytes)}
              </Text>
            </View>
            <View style={s.row}>
              <Feather name="hard-drive" size={18} color={colors.mutedForeground}/>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[s.rowLabel, { color: colors.mutedForeground }]}>Total records</Text>
                <Text style={[s.rowValue, { fontSize: 12 }]}>Stored in app documents folder</Text>
              </View>
              <Text style={s.rowValue}>{records.length}</Text>
            </View>
          </View>
          {videoStorage !== null && videoStorage.bytes > 0 && (<View style={[s.infoBox, { marginTop: 10 }]}>
              <Text style={s.infoText}>
                Videos are saved privately in the app's documents folder. Delete individual records to free up space.
              </Text>
            </View>)}
        </View>

        
        <View style={s.section}>
          <Text style={s.sectionTitle}>About</Text>
          <View style={s.card}>
            <View style={[s.row, s.rowBorder]}>
              <Feather name="info" size={18} color={colors.primary}/>
              <Text style={s.rowLabel}>Memory Records Free</Text>
              <Text style={s.rowValue}>v{Constants.expoConfig?.version ?? "Unknown"} · Free</Text>
            </View>
            <Pressable style={[s.row, s.rowBorder]} onPress={() => router.push("/help")}>
              <Feather name="help-circle" size={18} color={colors.primary}/>
              <Text style={s.rowLabel}>Help & features guide</Text>
              <Feather name="chevron-right" size={16} color={colors.mutedForeground}/>
            </Pressable>
            <Pressable style={s.row} onPress={handleStorageDiagnostic}>
              <Feather name="database" size={18} color={colors.mutedForeground}/>
              <Text style={[s.rowLabel, { color: colors.mutedForeground }]}>Storage diagnostic</Text>
              <Feather name="chevron-right" size={16} color={colors.mutedForeground}/>
            </Pressable>
          </View>
        </View>

        
        <View style={s.section}>
          <Text style={s.sectionTitle}>Danger Zone</Text>
          <View style={s.card}>
            <Pressable style={s.destructiveRow} onPress={handleResetAllData}>
              <Feather name="trash-2" size={16} color={colors.destructive}/>
              <Text style={s.destructiveText}>Reset All Data</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAwareScrollView>
    </View>);
}
