import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectRpcClient } from "../../../lib/rpc/typed";
import { useBusSubscription } from "../../../hooks/useBusSubscription";

interface UseContentEditorOptions {
  rpc: ProjectRpcClient;
  projectId: string;
  filePath: string;
  content: string | null;
  setContent: (content: string) => void;
}

export function useContentEditor({
  rpc,
  projectId,
  filePath,
  content,
  setContent,
}: UseContentEditorOptions) {
  const [isEditing, setIsEditing] = useState(false);
  const [editedContent, setEditedContent] = useState("");
  const [editBaseline, setEditBaseline] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const isDirty = isEditing && editedContent !== editBaseline;

  useEffect(() => {
    setIsEditing(false);
    setConflict(false);
    setSaveError(null);
    setShowCancelConfirm(false);
  }, [filePath]);

  const enterEdit = () => {
    setEditedContent(content ?? "");
    setEditBaseline(content ?? "");
    setSaveError(null);
    setConflict(false);
    setIsEditing(true);
  };

  const cancelEdit = () => {
    if (isDirty) {
      setShowCancelConfirm(true);
    } else {
      setIsEditing(false);
      setSaveError(null);
      setConflict(false);
    }
  };

  const confirmCancel = () => {
    setShowCancelConfirm(false);
    setIsEditing(false);
    setSaveError(null);
    setConflict(false);
  };

  const save = useCallback(async () => {
    if (!isDirty || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await rpc.call("content.save", { path: filePath, content: editedContent });
      setContent(editedContent);
      setEditBaseline(editedContent);
      setIsEditing(false);
      setConflict(false);
    } catch (err) {
      setSaveError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }, [rpc, filePath, editedContent, isDirty, saving, setContent]);

  const reloadFromDisk = async () => {
    try {
      const data = await rpc.call("content.read", { path: filePath });
      setContent(data.content);
      setEditedContent(data.content);
      setEditBaseline(data.content);
      setSaveError(null);
      setConflict(false);
    } catch (err) {
      setSaveError((err as Error).message);
    }
  };

  useEffect(() => {
    if (!isEditing) return;
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "s") {
        event.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isEditing, save]);

  const isEditingRef = useRef(isEditing);
  useEffect(() => {
    isEditingRef.current = isEditing;
  }, [isEditing]);

  const filePathRef = useRef(filePath);
  useEffect(() => {
    filePathRef.current = filePath;
  }, [filePath]);

  useBusSubscription(projectId, "fs-watch", (_type, payload) => {
    if (!isEditingRef.current) return;
    const changedPath = (payload as { path?: string } | null)?.path?.replace(/\\/g, "/");
    if (changedPath !== filePathRef.current.replace(/\\/g, "/")) return;
    setConflict(true);
  });

  return {
    isEditing,
    editedContent,
    setEditedContent,
    saving,
    saveError,
    conflict,
    setConflict,
    showCancelConfirm,
    setShowCancelConfirm,
    isDirty,
    enterEdit,
    cancelEdit,
    confirmCancel,
    save,
    reloadFromDisk,
  };
}
