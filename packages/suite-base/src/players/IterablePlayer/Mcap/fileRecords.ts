// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import {
  MCAP_MAGIC,
  McapByteReader,
  McapIndexedReader,
  McapTypes,
  Opcode,
  parseRecord,
} from "@mcap/core";

type Location = { offset: bigint; length: bigint };

async function readBytes(
  readable: McapTypes.IReadable,
  offset: bigint,
  length: bigint,
): Promise<McapByteReader> {
  const bytes = await readable.read(offset, length);
  return new McapByteReader(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

export async function readFileRecord(
  readable: McapTypes.IReadable,
  entry: Location,
): Promise<McapTypes.TypedMcapRecord | undefined> {
  return parseRecord(await readBytes(readable, entry.offset, entry.length), true);
}

async function readAttachmentIndex(
  readable: McapTypes.IReadable,
  { offset, length }: Location,
): Promise<McapTypes.AttachmentIndex> {
  let position = offset + 9n;
  const readHeader = async (size: bigint) => {
    if (position + size > offset + length - 4n) {
      throw new Error(`Truncated attachment header at offset ${offset}`);
    }
    const bytes = await readBytes(readable, position, size);
    position += size;
    return bytes;
  };
  const times = await readHeader(16n);
  const readString = async () => {
    const size = (await readHeader(4n)).uint32();
    return new TextDecoder().decode((await readHeader(BigInt(size))).u8ArrayBorrow(size));
  };
  const name = await readString();
  const mediaType = await readString();
  const dataSize = (await readHeader(8n)).uint64();
  if (position + dataSize + 4n > offset + length) {
    throw new Error(`Invalid attachment size at offset ${offset}`);
  }
  return {
    offset,
    length,
    logTime: times.uint64(),
    createTime: times.uint64(),
    name,
    mediaType,
    dataSize,
  };
}

async function* dataRecordHeaders(
  reader: McapIndexedReader,
  readable: McapTypes.IReadable,
): AsyncGenerator<Location & { opcode: number }> {
  const end = reader.footer.summaryStart;
  const chunks = new Map(
    reader.chunkIndexes.map((chunk) => [
      chunk.chunkStartOffset,
      chunk.chunkLength + chunk.messageIndexLength,
    ]),
  );
  for (let offset = BigInt(MCAP_MAGIC.length); offset < end; ) {
    const chunkLength = chunks.get(offset);
    if (chunkLength != undefined && chunkLength > 0n) {
      offset += chunkLength;
      continue;
    }
    const prefix = await readBytes(readable, offset, 9n);
    const opcode = prefix.uint8();
    const length = 9n + prefix.uint64();
    if (offset + length > end) {
      throw new Error(`Invalid MCAP record length at offset ${offset}`);
    }
    if (opcode === Opcode.DATA_END) {
      break;
    }
    yield { offset, length, opcode };
    offset += length;
  }
}

// The summary can omit an entire index group. Walk top-level record headers in that case,
// skipping chunk payloads and reading just the variable-length header of each attachment.
export async function getFileRecordIndexes(
  reader: McapIndexedReader,
  readable: McapTypes.IReadable,
): Promise<{
  metadata: readonly Location[];
  attachments: readonly McapTypes.AttachmentIndex[];
}> {
  const stats = reader.statistics;
  const needMetadata = stats
    ? stats.metadataCount !== reader.metadataIndexes.length
    : reader.metadataIndexes.length === 0;
  const needAttachments = stats
    ? stats.attachmentCount !== reader.attachmentIndexes.length
    : reader.attachmentIndexes.length === 0;
  if (!needMetadata && !needAttachments) {
    return {
      metadata: reader.metadataIndexes,
      attachments: reader.attachmentIndexes,
    };
  }

  const metadata: Location[] = [];
  const attachments: McapTypes.AttachmentIndex[] = [];
  for await (const header of dataRecordHeaders(reader, readable)) {
    if (needMetadata && header.opcode === Opcode.METADATA) {
      metadata.push(header);
    } else if (needAttachments && header.opcode === Opcode.ATTACHMENT) {
      attachments.push(await readAttachmentIndex(readable, header));
    }
  }
  return {
    metadata: needMetadata ? metadata : reader.metadataIndexes,
    attachments: needAttachments ? attachments : reader.attachmentIndexes,
  };
}
