import AsyncStorage from "@react-native-async-storage/async-storage";

export interface EditDraft {
  recordId: string;
  note: string;
  year?: number;
  tags: string[];
  emotion: string;
  audioUri?: string;
  yearInputActive: boolean;
  yearInputText: string;
}

const KEY = "mr_active_edit_draft_v1";
// Serialize writes and deletion so a late autosave cannot resurrect a saved draft.
let pending: Promise<unknown> = Promise.resolve();
function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const next = pending.then(operation, operation);
  pending = next.catch(() => {});
  return next;
}

export function saveEditDraft(draft: EditDraft): Promise<void> {
  return enqueue(() => AsyncStorage.setItem(KEY, JSON.stringify(draft)));
}

export function readEditDraft(): Promise<EditDraft | null> {
  return enqueue(async () => {
    const value = await AsyncStorage.getItem(KEY);
    if (!value) return null;
    const draft: unknown = JSON.parse(value);
    if (!draft || typeof draft !== "object") throw new Error("Invalid edit draft");
    const d = draft as EditDraft;
    if (typeof d.recordId !== "string" || typeof d.note !== "string" ||
        !Array.isArray(d.tags) || !d.tags.every((tag) => typeof tag === "string") ||
        typeof d.emotion !== "string" || typeof d.yearInputActive !== "boolean" ||
        typeof d.yearInputText !== "string" ||
        (d.year !== undefined && !Number.isInteger(d.year)) ||
        (d.audioUri !== undefined && typeof d.audioUri !== "string")) {
      throw new Error("Invalid edit draft");
    }
    return d;
  });
}

export function clearEditDraft(recordId: string): Promise<void> {
  return enqueue(async () => {
    const value = await AsyncStorage.getItem(KEY);
    if (value && JSON.parse(value).recordId === recordId) {
      await AsyncStorage.removeItem(KEY);
    }
  });
}
