// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { useSnackbar } from "notistack";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { usePlayerSelection } from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { useWorkspaceActions } from "@lichtblick/suite-base/context/Workspace/useWorkspaceActions";
import { PlayerSourceFile } from "@lichtblick/suite-base/players/types";
import { updateAppURLState } from "@lichtblick/suite-base/util/appURLState";
import { getBaseAppUrl, openLocalFilesInNewTab } from "@lichtblick/suite-base/util/sessionTransfer";

export type SessionActions = {
  canMutateFiles: boolean;
  canCopySessionLink: boolean;
  canReload: boolean;
  canClose: boolean;
  removeFileIds: (ids: ReadonlySet<string>) => void;
  openAsNewSession: (ids: ReadonlySet<string>) => void;
  copySessionLink: (ids: ReadonlySet<string>) => void;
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

function buildRemoteSessionUrl(remoteUrls: string[], sourceId: string): URL {
  const baseUrl = getBaseAppUrl();
  // Strip mcap-bundle so the new tab / shared link opens only the selected files instead of the full bundle.
  baseUrl.searchParams.delete("mcap-bundle");
  return updateAppURLState(baseUrl, {
    ds: sourceId,
    dsParamsArray: { urls: remoteUrls },
    time: undefined,
  });
}

function collectSelectedRemoteUrls(
  sourceFiles: readonly PlayerSourceFile[],
  ids: ReadonlySet<string>,
): string[] {
  const remoteUrls: string[] = [];
  for (const file of sourceFiles) {
    if (ids.has(file.id) && file.location != undefined && /^https?:\/\//i.test(file.location)) {
      remoteUrls.push(file.location);
    }
  }
  return remoteUrls;
}

function filterRemainingFiles(files: readonly File[], ids: ReadonlySet<string>): File[] {
  const remaining: File[] = [];
  for (let i = 0; i < files.length; i++) {
    if (!ids.has(`file-${i}`)) {
      remaining.push(files[i]!);
    }
  }
  return remaining;
}

function filterRemainingUrls(urlParam: string, ids: ReadonlySet<string>): string[] {
  const urls = urlParam.split(",");
  const remaining: string[] = [];
  for (let i = 0; i < urls.length; i++) {
    if (!ids.has(`url-${i}`)) {
      remaining.push(urls[i]!);
    }
  }
  return remaining;
}

function collectSelectedLocalFiles(files: readonly File[], ids: ReadonlySet<string>): File[] {
  const subset: File[] = [];
  for (const id of ids) {
    const idx = parseIndexFromId(id);
    const file = idx != undefined ? files[idx] : undefined;
    if (file) {
      subset.push(file);
    }
  }
  return subset;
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
  const canCopySessionLink = isRemoteUrlSession;
  const canReload = selectedSource != undefined && selectedSourceArgs != undefined;
  const canClose = clearSource != undefined;

  const removeFileIds = useCallback(
    (ids: ReadonlySet<string>) => {
      if (!selectedSource || !selectedSourceArgs || ids.size === 0) {
        return;
      }
      if (selectedSourceArgs.type === "file" && selectedSourceArgs.files) {
        const remaining = filterRemainingFiles(selectedSourceArgs.files, ids);
        if (remaining.length === 0) {
          clearSource?.();
        } else {
          selectSource(selectedSource.id, { type: "file", files: remaining });
        }
        return;
      }
      if (selectedSourceArgs.type === "connection" && selectedSourceArgs.params?.url != undefined) {
        const remaining = filterRemainingUrls(selectedSourceArgs.params.url, ids);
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
      const remoteUrls = collectSelectedRemoteUrls(sourceFiles, ids);
      if (remoteUrls.length > 0) {
        const nextUrl = buildRemoteSessionUrl(remoteUrls, selectedSource?.id ?? "remote-file");
        window.open(nextUrl.href, "_blank", "noopener");
        return;
      }

      if (selectedSource && selectedSourceArgs?.type === "file" && selectedSourceArgs.files) {
        const subset = collectSelectedLocalFiles(selectedSourceArgs.files, ids);
        if (subset.length > 0 && !openLocalFilesInNewTab(selectedSource.id, subset)) {
          enqueueSnackbar(t("sessionPopupBlocked"), { variant: "warning" });
        }
      }
    },
    [enqueueSnackbar, selectedSource, selectedSourceArgs, sourceFiles, t],
  );

  const copySessionLink = useCallback(
    (ids: ReadonlySet<string>) => {
      const remoteUrls = collectSelectedRemoteUrls(sourceFiles, ids);
      if (remoteUrls.length === 0) {
        return;
      }
      const sessionUrl = buildRemoteSessionUrl(remoteUrls, selectedSource?.id ?? "remote-file");
      void navigator.clipboard.writeText(sessionUrl.href).then(
        () => {
          enqueueSnackbar(
            remoteUrls.length === 1
              ? t("sessionCopiedSessionLink")
              : `${t("sessionCopiedSessionLink")} (${remoteUrls.length})`,
            { variant: "success" },
          );
        },
        () => {
          enqueueSnackbar(t("sessionCopyFailed"), { variant: "error" });
        },
      );
    },
    [enqueueSnackbar, selectedSource, sourceFiles, t],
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
    canCopySessionLink,
    canReload,
    canClose,
    removeFileIds,
    openAsNewSession,
    copySessionLink,
    reloadSession,
    closeSession,
    openDataSourceDialog,
  };
}
