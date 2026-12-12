/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createInstance } from "i18next";
import { SnackbarProvider } from "notistack";
import { I18nextProvider } from "react-i18next";

import { useMessagePipeline } from "@lichtblick/suite-base/components/MessagePipeline";
import { downloadFiles } from "@lichtblick/suite-base/util/download";

import { AttachmentList, MetadataList } from "./McapRecords";

jest.mock("@lichtblick/suite-base/components/MessagePipeline", () => ({
  useMessagePipeline: jest.fn(),
}));
jest.mock("@lichtblick/suite-base/util/download");

describe("MCAP sidebar tabs", () => {
  it("uses the active locale for empty states, timestamps and downloads", async () => {
    const i18n = createInstance();
    await i18n.init({
      lng: "de",
      resources: {
        de: {
          dataSourceInfo: {
            noMetadata: "Keine Metadaten",
            noAttachments: "Keine Anhänge",
            attachmentLogTime: "Aufgezeichnet um {{time}}",
            attachmentCreationTime: "Erstellt um {{time}}",
            downloadAttachment: "{{fileName}} herunterladen",
            downloadAttachmentError: "Download von {{fileName}} fehlgeschlagen ({{error}})",
          },
        },
      },
    });
    const attachment = {
      name: "map.bin",
      mediaType: "",
      size: 0,
      logTime: { sec: 1, nsec: 0 },
      createTime: { sec: 2, nsec: 0 },
      getData: jest.fn().mockRejectedValue(new Error("offline")),
    };
    const attachments: (typeof attachment)[] = [];
    (useMessagePipeline as jest.Mock).mockImplementation((select) =>
      select({ getMetadata: () => [], playerState: { activeData: { attachments } } }),
    );
    const { rerender } = render(
      <>
        <MetadataList />
        <AttachmentList />
      </>,
      {
        wrapper: ({ children }) => (
          <I18nextProvider i18n={i18n}>
            <SnackbarProvider>{children}</SnackbarProvider>
          </I18nextProvider>
        ),
      },
    );
    expect(screen.getByText("Keine Metadaten")).toBeDefined();
    expect(screen.getByText("Keine Anhänge")).toBeDefined();

    attachments.push(attachment);
    rerender(<AttachmentList />);
    expect(screen.getByText("Aufgezeichnet um 1.000000000")).toBeDefined();
    expect(screen.getByText("Erstellt um 2.000000000")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "map.bin herunterladen" }));
    expect(
      await screen.findByText("Download von map.bin fehlgeschlagen (Error: offline)"),
    ).toBeDefined();
  });

  it("keeps same-named metadata records separate", () => {
    (useMessagePipeline as jest.Mock).mockImplementation((select) =>
      select({
        getMetadata: () => [
          { name: "vehicle", metadata: { model: "rover" } },
          { name: "vehicle", metadata: { model: "truck" } },
        ],
      }),
    );
    render(<MetadataList />);
    expect(screen.getAllByText("vehicle")).toHaveLength(2);
    expect(screen.getByText("rover")).toBeDefined();
    expect(screen.getByText("truck")).toBeDefined();
  });

  it("preserves each same-named record's row when the source order changes", () => {
    const records = [
      { name: "vehicle", metadata: { model: "rover" } },
      { name: "vehicle", metadata: { model: "truck" } },
    ];
    const attachment = {
      name: "map.bin",
      mediaType: "",
      size: 0,
      createTime: { sec: 0, nsec: 0 },
      logTime: { sec: 0, nsec: 0 },
      getData: jest.fn(),
    };
    const attachments = [attachment, { ...attachment }];
    (useMessagePipeline as jest.Mock).mockImplementation((select) =>
      select({
        getMetadata: () => records,
        playerState: { activeData: { attachments } },
      }),
    );
    const tabs = () => (
      <>
        <MetadataList />
        <AttachmentList />
      </>
    );
    const { rerender } = render(tabs());
    const rover = screen.getByText("rover");
    const firstDownload = screen.getAllByRole("button")[0];
    records.reverse();
    attachments.reverse();
    rerender(tabs());
    expect(screen.getByText("rover")).toBe(rover);
    expect(screen.getAllByRole("button")[1]).toBe(firstDownload);
  });

  it("downloads only the selected attachment on request", async () => {
    const blob = new Blob(["selected"]);
    const getData = jest.fn().mockResolvedValue(blob);
    const otherData = jest.fn();
    const attachment = {
      name: "map.bin",
      mediaType: "application/octet-stream",
      size: 8,
      logTime: { sec: 1, nsec: 0 },
      createTime: { sec: 0, nsec: 0 },
    };
    (useMessagePipeline as jest.Mock).mockImplementation((select) =>
      select({
        playerState: {
          activeData: {
            attachments: [
              { ...attachment, getData: otherData },
              { ...attachment, getData },
            ],
          },
        },
      }),
    );
    render(<AttachmentList />);
    expect(getData).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "Download map.bin" })[1]!);
    await waitFor(() => {
      expect(downloadFiles).toHaveBeenCalledWith([{ blob, fileName: "map.bin" }]);
    });
    expect(otherData).not.toHaveBeenCalled();
  });
});
