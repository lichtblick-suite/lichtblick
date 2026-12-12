// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { useTheme } from "@mui/material";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";

import Logger from "@lichtblick/log";
import { Time } from "@lichtblick/rostime";
import { SessionExtensionContext, SessionSectionSlot } from "@lichtblick/suite";
import ErrorBoundary from "@lichtblick/suite-base/components/ErrorBoundary";
import Stack from "@lichtblick/suite-base/components/Stack";
import {
  ExtensionCatalog,
  ExtensionCatalogContext,
  RegisteredSessionSection,
} from "@lichtblick/suite-base/context/ExtensionCatalogContext";
import { usePlayerSelection } from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { PlayerPresence, PlayerSourceFile } from "@lichtblick/suite-base/players/types";

const log = Logger.getLogger(__filename);

const EMPTY_SECTIONS: readonly RegisteredSessionSection[] = Object.freeze([]);

const selectSessionSections = (catalog: ExtensionCatalog) => catalog.installedSessionSections;

type SessionExtensionSlotProps = {
  slot: SessionSectionSlot;
  sourceFiles: readonly PlayerSourceFile[];
  selectedFile?: PlayerSourceFile;
  startTime: Time | undefined;
  endTime: Time | undefined;
  profile: string | undefined;
  presence: PlayerPresence;
};

type SectionHostProps = {
  section: RegisteredSessionSection;
  sessionData: Omit<SessionExtensionContext, "element">;
};

function SectionHost({ section, sessionData }: Readonly<SectionHostProps>): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(ReactNull);
  const [mountError, setMountError] = useState<Error | undefined>(undefined);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) {
      return;
    }

    setMountError(undefined);
    let cleanup: (() => void) | void;
    try {
      cleanup = section.registration.initSection({
        ...sessionData,
        element,
      });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      log.error(
        `Session extension "${section.extensionName}.${section.registration.id}" failed to initialize`,
        error,
      );
      setMountError(error);
    }

    return () => {
      if (typeof cleanup === "function") {
        try {
          cleanup();
        } catch (err) {
          log.error(
            `Session extension "${section.extensionName}.${section.registration.id}" cleanup failed`,
            err,
          );
        }
      }
      element.replaceChildren();
    };
  }, [section, sessionData]);

  if (mountError) {
    throw mountError;
  }

  return (
    <div
      ref={containerRef}
      data-testid={`session-extension-${section.registration.slot}-${section.registration.id}`}
    />
  );
}

function SessionExtensionSlotInner(
  props: Readonly<
    SessionExtensionSlotProps & {
      sections: readonly RegisteredSessionSection[];
    }
  >,
): React.JSX.Element | ReactNull {
  const { slot, sections, sourceFiles, selectedFile, startTime, endTime, profile, presence } =
    props;
  const theme = useTheme();
  const { selectSource } = usePlayerSelection();

  const matchingSections = useMemo(() => {
    const filtered: RegisteredSessionSection[] = [];
    for (const section of sections) {
      if (section.registration.slot === slot) {
        filtered.push(section);
      }
    }
    filtered.sort((a, b) => (a.registration.order ?? 0) - (b.registration.order ?? 0));
    return filtered;
  }, [sections, slot]);

  const openSession = useCallback(
    ({ urls }: { urls: string[] }) => {
      if (urls.length === 0) {
        return;
      }
      selectSource("remote-file", {
        type: "connection",
        params: { url: urls.join(",") },
      });
    },
    [selectSource],
  );

  const colorScheme = theme.palette.mode === "dark" ? "dark" : "light";

  const sessionData = useMemo<Omit<SessionExtensionContext, "element">>(
    () => ({
      colorScheme,
      sourceFiles,
      selectedFile,
      startTime,
      endTime,
      profile,
      presence,
      openSession,
    }),
    [colorScheme, endTime, openSession, presence, profile, selectedFile, sourceFiles, startTime],
  );

  if (matchingSections.length === 0) {
    return ReactNull;
  }

  return (
    <Stack gap={1.5} data-testid={`session-extension-slot-${slot}`}>
      {matchingSections.map((section) => (
        <ErrorBoundary
          key={`${section.extensionNamespace ?? ""}:${section.extensionId}:${section.registration.id}`}
        >
          <SectionHost section={section} sessionData={sessionData} />
        </ErrorBoundary>
      ))}
    </Stack>
  );
}

function ConnectedSessionExtensionSlot(
  props: Readonly<
    SessionExtensionSlotProps & {
      store: NonNullable<React.ContextType<typeof ExtensionCatalogContext>>;
    }
  >,
): React.JSX.Element | ReactNull {
  const { store, ...rest } = props;
  const sections = useStore(store, selectSessionSections);
  return <SessionExtensionSlotInner {...rest} sections={sections} />;
}

/**
 * Renders `.foxe` session sections registered via `ExtensionContext.registerSessionSection`.
 * Renders nothing when no ExtensionCatalogContext is present or no sections match `slot`.
 */
export function SessionExtensionSlot(
  props: Readonly<SessionExtensionSlotProps>,
): React.JSX.Element | ReactNull {
  const store = useContext(ExtensionCatalogContext);
  if (!store) {
    return <SessionExtensionSlotInner {...props} sections={EMPTY_SECTIONS} />;
  }
  return <ConnectedSessionExtensionSlot {...props} store={store} />;
}
