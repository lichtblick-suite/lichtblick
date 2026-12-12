// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { useSnackbar } from "notistack";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { usePlayerSelection } from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { useWorkspaceActions } from "@lichtblick/suite-base/context/Workspace/useWorkspaceActions";
import { PlayerSourceFile } from "@lichtblick/suite-base/players/types";
import { updateAppURLState } from "@lichtblick/suite-base/util/appURLState";
import { openLocalFilesInNewTab } from "@lichtblick/suite-base/util/sessionTransfer";

export type SessionActions = {
  canMutateFiles: boolean;
  canAddLocalFiles: boolean;
  acceptedFileTypes: string | undefined;
  canReload: boolean;
  canClose: boolean;
  addLocalFiles: (added: FileList | readonly File[]) => void;
  removeFileIds: (ids: ReadonlySet<string>) => void;
  openAsNewSession: (ids: ReadonlySet<string>) => void;
  copyFileLinks: (ids: ReadonlySet<string>) => void;
  reloadSession: () => void;
  closeSession: () => void;
  openDataSourceDialog: () => void;
};

function parseIndexFromId(id: string): number | undefined {
  const dash = id.lastIndexOf("-");
  if (dash < 0) {
    return undefined;
  }
  const num = Number(id.slice(dash + 1));
  return Number.isInteger(num) && num >= 0 ? num : undefined;
}

export function useSessionActions(sourceFiles: readonly PlayerSourceFile[]): SessionActions {
  const { selectSource, clearSource, selectedSource, selectedSourceArgs } = usePlayerSelection();
  const { dialogActions } = useWorkspaceActions();
  const { enqueueSnackbar } = useSnackbar();
  const { t } = useTranslation("appSettings");

  const isLocalFileSession =
    selectedSource != undefined &&
    selectedSourceArgs?.type === "file" &&
    selectedSourceArgs.files != undefined;

  const isRemoteUrlSession =
    selectedSource != undefined &&
    selectedSourceArgs?.type === "connection" &&
    selectedSourceArgs.params?.url != undefined;

  const canMutateFiles = isLocalFileSession || isRemoteUrlSession;
  const canAddLocalFiles = isLocalFileSession && selectedSource.supportsMultiFile === true;
  const acceptedFileTypes = selectedSource?.supportedFileTypes?.join(",");
  const canReload = selectedSource != undefined && selectedSourceArgs != undefined;
  const canClose = clearSource != undefined;

  const addLocalFiles = useCallback(
    (added: FileList | readonly File[]) => {
      if (!selectedSource || selectedSourceArgs?.type !== "file" || !selectedSourceArgs.files) {
        return;
      }
      const merged: File[] = [...selectedSourceArgs.files];
      for (const file of Array.from(added)) {
        merged.push(file);
      }
      selectSource(selectedSource.id, { type: "file", files: merged });
    },
    [selectSource, selectedSource, selectedSourceArgs],
  );

  const removeFileIds = useCallback(
    (ids: ReadonlySet<string>) => {
      if (!selectedSource || !selectedSourceArgs || ids.size === 0) {
        return;
      }
      if (selectedSourceArgs.type === "file" && selectedSourceArgs.files) {
        const remaining: File[] = [];
        for (let i = 0; i < selectedSourceArgs.files.length; i++) {
          if (!ids.has(`file-${i}`)) {
            remaining.push(selectedSourceArgs.files[i]!);
          }
        }
        if (remaining.length === 0) {
          clearSource?.();
        } else {
          selectSource(selectedSource.id, { type: "file", files: remaining });
        }
        return;
      }
      if (selectedSourceArgs.type === "connection" && selectedSourceArgs.params?.url != undefined) {
        const urls = selectedSourceArgs.params.url.split(",");
        const remaining: string[] = [];
        for (let i = 0; i < urls.length; i++) {
          if (!ids.has(`url-${i}`)) {
            remaining.push(urls[i]!);
          }
        }
        if (remaining.length === 0) {
          clearSource?.();
        } else {
          selectSource(selectedSource.id, {
            type: "connection",
            params: { ...selectedSourceArgs.params, url: remaining.join(",") },
            sourceMetadata: selectedSourceArgs.sourceMetadata,
          });
        }
      }
    },
    [clearSource, selectSource, selectedSource, selectedSourceArgs],
  );

  const openAsNewSession = useCallback(
    (ids: ReadonlySet<string>) => {
      if (ids.size === 0) {
        return;
      }
      // Prefer opening a new browser tab via deep-link URL when selected files have remote URLs.
      const remoteUrls: string[] = [];
      for (const file of sourceFiles) {
        if (ids.has(file.id) && file.location != undefined && /^https?:\/\//i.test(file.location)) {
          remoteUrls.push(file.location);
        }
      }
      if (remoteUrls.length > 0) {
        const nextUrl = updateAppURLState(new URL(window.location.href), {
          ds: selectedSource?.id ?? "remote-file",
          dsParamsArray: { urls: remoteUrls },
          time: undefined,
        });
        const opened = window.open(nextUrl.href, "_blank", "noopener");
        if (!opened) {
          enqueueSnackbar(t("sessionPopupBlocked"), { variant: "warning" });
        }
        return;
      }

      if (selectedSource && selectedSourceArgs?.type === "file" && selectedSourceArgs.files) {
        const subset: File[] = [];
        for (const id of ids) {
          const idx = parseIndexFromId(id);
          const file = idx != undefined ? selectedSourceArgs.files[idx] : undefined;
          if (file) {
            subset.push(file);
          }
        }
        if (subset.length > 0) {
          const opened = openLocalFilesInNewTab(selectedSource.id, subset);
          if (!opened) {
            enqueueSnackbar(t("sessionPopupBlocked"), { variant: "warning" });
          }
        }
      }
    },
    [enqueueSnackbar, selectedSource, selectedSourceArgs, sourceFiles, t],
  );

  const copyFileLinks = useCallback(
    (ids: ReadonlySet<string>) => {
      const links: string[] = [];
      for (const file of sourceFiles) {
        if (ids.has(file.id)) {
          links.push(file.location ?? file.name);
        }
      }
      if (links.length === 0) {
        return;
      }
      void navigator.clipboard.writeText(links.join("\n")).then(
        () => {
          enqueueSnackbar(
            links.length === 1
              ? t("sessionCopiedOneLink")
              : `${t("sessionCopiedLinks")} (${links.length})`,
            { variant: "success" },
          );
        },
        () => {
          enqueueSnackbar(t("sessionCopyFailed"), { variant: "error" });
        },
      );
    },
    [enqueueSnackbar, sourceFiles, t],
  );

  const reloadSession = useCallback(() => {
    if (selectedSource && selectedSourceArgs) {
      selectSource(selectedSource.id, selectedSourceArgs);
    }
  }, [selectSource, selectedSource, selectedSourceArgs]);

  const closeSession = useCallback(() => {
    clearSource?.();
  }, [clearSource]);

  const openDataSourceDialog = useCallback(() => {
    dialogActions.preferences.close();
    dialogActions.dataSource.open("start");
  }, [dialogActions]);

  return {
    canMutateFiles,
    canAddLocalFiles,
    acceptedFileTypes,
    canReload,
    canClose,
    addLocalFiles,
    removeFileIds,
    openAsNewSession,
    copyFileLinks,
    reloadSession,
    closeSession,
    openDataSourceDialog,
  };
}
