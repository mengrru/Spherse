import { createContext, useContext } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import type { CreatingState, CreateAction, TreeItem } from "./tree-model";

export interface FileTreeContextValue {
  projectId: string;
  rpc: ProjectRpcClient;
  selectedFilePath?: string;
  expandedPaths: ReadonlySet<string>;
  creating: CreatingState | null;
  renaming: TreeItem | null;
  selectFile: (filePath: string) => void;
  toggleDir: (path: string) => void;
  requestCreate: (item: TreeItem, action: CreateAction) => void;
  submitCreate: (parentPath: string, action: CreateAction, name: string) => void;
  cancelCreate: () => void;
  requestDelete: (item: TreeItem) => void;
  requestRename: (item: TreeItem) => void;
  submitRename: (name: string) => void;
  cancelRename: () => void;
  pickUploadFiles?: (dirPath: string) => void;
  onFloatFile?: (filePath: string) => void;
  floatedFilePaths?: Set<string>;
  onSplitFile?: (filePath: string) => void;
  splitFilePath?: string | null;
  readOnly?: boolean;
  dropFiles?: (dirPath: string, files: File[]) => void;
  dropTargetDir: string | null;
  setDropTargetDir: Dispatch<SetStateAction<string | null>>;
}

const FileTreeContext = createContext<FileTreeContextValue | null>(null);

export function FileTreeProvider({
  value,
  children,
}: {
  value: FileTreeContextValue;
  children: ReactNode;
}) {
  return <FileTreeContext.Provider value={value}>{children}</FileTreeContext.Provider>;
}

export function useFileTreeCtx(): FileTreeContextValue {
  const ctx = useContext(FileTreeContext);
  if (!ctx) {
    throw new Error("useFileTreeCtx must be used within FileTreeProvider");
  }
  return ctx;
}
