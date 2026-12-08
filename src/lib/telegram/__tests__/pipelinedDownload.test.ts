import { describe, expect, it, vi } from "vitest";
import { Api } from "telegram";
import { errors } from "telegram";
import bigInt from "big-integer";
import { iteratePipelinedDownloadParts } from "../pipelinedDownload";

function makeFakeDocMedia(size: number, dcId = 2): Api.MessageMediaDocument {
  return new Api.MessageMediaDocument({
    document: new Api.Document({
      id: bigInt(987654),
      accessHash: bigInt(111222),
      fileReference: Buffer.from([1, 2, 3, 4]),
      date: 1700000000,
      mimeType: "application/octet-stream",
      size: bigInt(size),
      dcId,
      attributes: [],
    }),
  });
}

describe("iteratePipelinedDownloadParts", () => {
  it("checks the network gate before the sequential fallback requests bytes", async () => {
    const fetch = vi.fn();
    const client = { async *iterDownload() { fetch(); yield new Uint8Array([1]); } };
    const parts = iteratePipelinedDownloadParts({
      client, media: {}, waitWhilePaused: async () => false,
    });
    await expect(parts.next()).resolves.toMatchObject({ done: true });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects an early EOF for a document of known size", async () => {
    const size = 1024 * 1024;
    const client = {
      getSender: vi.fn(async () => ({})),
      invokeWithSender: vi.fn(async () => ({ bytes: Buffer.alloc(1024) })),
    };
    const parts = iteratePipelinedDownloadParts({
      client, media: makeFakeDocMedia(size), fileSize: size, concurrency: 1,
    });
    await expect(parts.next()).rejects.toThrow("Incomplete Telegram download");
  });

  it("downloads native Telegram photos and honors byte ranges", async () => {
    const media={photo:{id:123}};
    const client={downloadMedia:vi.fn(async()=>new Uint8Array([10,20,30,40,50]))};
    const chunks:Uint8Array[]=[];
    for await(const chunk of iteratePipelinedDownloadParts({client,media,startOffset:1,endOffset:3}))chunks.push(chunk);
    expect([...Buffer.concat(chunks)]).toEqual([20,30,40]);
    expect(client.downloadMedia).toHaveBeenCalledWith(media,{});
  });

  it("pipelines up to 3 concurrent GetFile requests and emits bytes strictly in order", async () => {
    const partSize = 512 * 1024;
    const totalSize = partSize * 3 + 100_000;
    const payload = new Uint8Array(totalSize);
    for (let i = 0; i < totalSize; i += 997) {
      payload[i] = (i * 13) & 0xff;
    }

    let inFlight = 0;
    let maxInFlight = 0;
    const delaysByPart = new Map<number, number>([
      [0, 45], // part 0 finishes slower than parts 1 & 2!
      [1, 15],
      [2, 5],
      [3, 5],
    ]);

    const client = {
      getSender: vi.fn(async (dcId: number) => ({ dcId })),
      invokeWithSender: vi.fn(async (req: Api.upload.GetFile) => {
        const offset = Number(req.offset.toString());
        const limit = Number(req.limit);
        const partIdx = Math.floor(offset / partSize);
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, delaysByPart.get(partIdx) ?? 1));
        inFlight--;
        const end = Math.min(offset + limit, totalSize);
        return new Api.upload.File({
          type: new Api.storage.FileUnknown(),
          mtime: 1700000000,
          bytes: Buffer.from(payload.subarray(offset, end)),
        });
      }),
    };

    const collected: Uint8Array[] = [];
    for await (const chunk of iteratePipelinedDownloadParts({
      client,
      media: makeFakeDocMedia(totalSize),
      fileSize: totalSize,
      concurrency: 3,
      requestSize: partSize,
    })) {
      collected.push(chunk);
    }

    expect(maxInFlight).toBe(3);
    const out = Buffer.concat(collected);
    expect(out.length).toBe(totalSize);
    expect(new Uint8Array(out)).toEqual(payload);
  }, 15_000);

  it("switches DC on FileMigrateError and preserves exact byte-range slices across part boundaries", async () => {
    const partSize = 512 * 1024;
    const totalSize = partSize * 2 + 50_000;
    const payload = new Uint8Array(totalSize);
    for (let i = 0; i < totalSize; i++) {
      payload[i] = i & 0xff;
    }

    let migrated = false;
    const dcsSeen: number[] = [];
    const client = {
      getSender: vi.fn(async (dcId: number) => ({ dcId })),
      invokeWithSender: vi.fn(async (req: Api.upload.GetFile, sender: { dcId: number }) => {
        dcsSeen.push(sender.dcId);
        if (!migrated && sender.dcId === 2) {
          migrated = true;
          throw new errors.FileMigrateError({ capture: 4 });
        }
        const offset = Number(req.offset.toString());
        const limit = Number(req.limit);
        const end = Math.min(offset + limit, totalSize);
        return new Api.upload.File({
          type: new Api.storage.FileUnknown(),
          mtime: 1700000000,
          bytes: Buffer.from(payload.subarray(offset, end)),
        });
      }),
    };

    // Range spanning end of part 0 into middle of part 1
    const startOffset = partSize - 1024;
    const endOffset = partSize + 2047;
    const chunks: Uint8Array[] = [];
    for await (const c of iteratePipelinedDownloadParts({
      client,
      media: makeFakeDocMedia(totalSize, 2),
      fileSize: totalSize,
      startOffset,
      endOffset,
      concurrency: 2,
      requestSize: partSize,
    })) {
      chunks.push(c);
    }

    const out = new Uint8Array(Buffer.concat(chunks));
    expect(out.length).toBe(endOffset - startOffset + 1);
    expect(out).toEqual(payload.subarray(startOffset, endOffset + 1));
    expect(dcsSeen).toContain(4);
  });

  it("drops concurrency to 1 after FLOOD_WAIT and stops scheduling on early abort", async () => {
    const partSize = 512 * 1024;
    const totalSize = partSize * 8;
    let calls = 0;
    let sawFlood = false;
    let maxInFlightAfterFlood = 0;
    let inFlightLaterParts = 0;

    const ac = new AbortController();

    const client = {
      getSender: vi.fn(async (dcId: number) => ({ dcId })),
      invokeWithSender: vi.fn(async (req: Api.upload.GetFile) => {
        calls++;
        const offset = Number(req.offset.toString());
        const partIdx = Math.floor(offset / partSize);
        if (calls === 1 && !sawFlood) {
          sawFlood = true;
          throw new errors.FloodWaitError({ capture: 0 });
        }
        if (partIdx >= 3) {
          inFlightLaterParts++;
          maxInFlightAfterFlood = Math.max(maxInFlightAfterFlood, inFlightLaterParts);
        }
        await new Promise((r) => setTimeout(r, 8));
        if (partIdx >= 3) {
          inFlightLaterParts--;
        }
        return new Api.upload.File({
          type: new Api.storage.FileUnknown(),
          mtime: 1700000000,
          bytes: Buffer.alloc(partSize, 7),
        });
      }),
    };

    const got: Uint8Array[] = [];
    for await (const chunk of iteratePipelinedDownloadParts({
      client,
      media: makeFakeDocMedia(totalSize),
      fileSize: totalSize,
      concurrency: 3,
      requestSize: partSize,
      signal: ac.signal,
    })) {
      got.push(chunk);
      if (got.length === 5) {
        ac.abort();
        break;
      }
    }

    expect(got).toHaveLength(5);
    expect(calls).toBeLessThan(8);
    expect(maxInFlightAfterFlood).toBe(1);
  });
});

it("stops native-photo range requests after pause without scheduling another block",async()=>{
 const size=512*1024*3,controller=new AbortController();
 const media={photo:{id:bigInt(11),accessHash:bigInt(22),fileReference:Buffer.from([1]),dcId:2,sizes:[{className:"PhotoSize",type:"x",size}]}};
 const client={getSender:vi.fn(async()=>({})),downloadMedia:vi.fn(),invokeWithSender:vi.fn(async(req:Api.upload.GetFile)=>{expect(req.location).toBeInstanceOf(Api.InputPhotoFileLocation);controller.abort();return {bytes:Buffer.alloc(512*1024)};})};
 const iterator=iteratePipelinedDownloadParts({client,media,fileSize:size,concurrency:1,signal:controller.signal,requireChunkedPhoto:true});
 await expect(iterator.next()).rejects.toMatchObject({name:"AbortError"});
 expect(client.invokeWithSender).toHaveBeenCalledTimes(1);expect(client.downloadMedia).not.toHaveBeenCalled();
});
it("resumes a photo range at the saved offset",async()=>{
 const size=512*1024*2,media={photo:{id:bigInt(11),accessHash:bigInt(22),fileReference:Buffer.from([1]),dcId:2,sizes:[{className:"PhotoSizeProgressive",type:"x",sizes:[100,size]}]}};
 const client={getSender:vi.fn(async()=>({})),invokeWithSender:vi.fn(async(req:Api.upload.GetFile)=>{expect(Number(req.offset.toString())).toBe(512*1024);return {bytes:Buffer.alloc(512*1024,7)};})};
 const iterator=iteratePipelinedDownloadParts({client,media,fileSize:size,startOffset:512*1024,concurrency:1,requireChunkedPhoto:true});
 expect((await iterator.next()).value).toEqual(Buffer.alloc(512*1024,7));await iterator.return(undefined);
});
it("never falls back to whole-photo transfers in the prefetch worker",async()=>{
 const client={downloadMedia:vi.fn()};
 await expect(iteratePipelinedDownloadParts({client,media:{photo:{id:1}},requireChunkedPhoto:true}).next()).rejects.toThrow("Photo range metadata unavailable");
 expect(client.downloadMedia).not.toHaveBeenCalled();
});
