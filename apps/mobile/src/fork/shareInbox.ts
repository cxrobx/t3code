import { File, Paths, UploadType } from "expo-file-system";
import * as Schema from "effect/Schema";

import type { DraftComposerImageAttachment } from "../lib/composerImages";
import { uuidv4 } from "../lib/uuid";
import { forkInboxUrl } from "./serviceUrls";

// Client for the T3 Inbox service (~/Projects/t3-inbox/inbox.py), which the old shortcuts also use.

const Project = Schema.Struct({ key: Schema.String, title: Schema.String });
export type InboxProject = typeof Project.Type;

const Destinations = Schema.Struct({
  environmentId: Schema.String,
  projects: Schema.Array(Project),
});
export type InboxDestinations = typeof Destinations.Type;

const Preview = Schema.Struct({
  project: Schema.String,
  reason: Schema.String,
  title: Schema.String,
  source: Schema.String,
  item: Schema.Struct({ url: Schema.String, title: Schema.String, excerpt: Schema.String }),
});
export type InboxPreview = typeof Preview.Type;

const Sent = Schema.Struct({
  environmentId: Schema.String,
  thread: Schema.Struct({
    threadId: Schema.optional(Schema.String),
    id: Schema.optional(Schema.String),
  }),
});
const Uploaded = Schema.Struct({ image: Schema.String });
const Refused = Schema.Struct({ message: Schema.String });
const isRefused = Schema.is(Refused);
const decodeDestinations = Schema.decodeUnknownSync(Destinations);
const decodePreview = Schema.decodeUnknownSync(Preview);
const decodeSent = Schema.decodeUnknownSync(Sent);
const decodeUploaded = Schema.decodeUnknownSync(Uploaded);

/** The service answered and said no. Anything else means it may not have been reached. */
export class InboxRefusedError extends Schema.TaggedError<InboxRefusedError>()(
  "InboxRefusedError",
  { message: Schema.String },
) {}

async function request<A>(
  path: string,
  decode: (value: unknown) => A,
  timeoutMs: number,
  body?: Readonly<Record<string, unknown>>,
): Promise<A> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${forkInboxUrl()}${path}`, {
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
      signal: controller.signal,
    });
    const value: unknown = await response.json();
    if (!response.ok) {
      throw new InboxRefusedError({
        message: isRefused(value) ? value.message : `HTTP ${response.status}`,
      });
    }
    return decode(value);
  } finally {
    clearTimeout(timer);
  }
}

export const isInboxRefused = Schema.is(InboxRefusedError);

export interface InboxItem {
  readonly content: string;
  readonly images: ReadonlyArray<string>;
  readonly prompt: string;
}

export type InboxChoice =
  | { readonly thread: string }
  | {
      readonly project: string;
      readonly title?: string;
      readonly source?: string;
      readonly reason?: string;
    };

export const readDestinations = () => request("/projects", decodeDestinations, 10_000);

export const previewItem = (item: InboxItem) =>
  request("/preview", decodePreview, 90_000, { ...item });

/** With no choice the service routes the item itself, as the shortcuts do. */
export async function sendItem(
  item: InboxItem,
  choice: InboxChoice | null,
): Promise<{ readonly environmentId: string; readonly threadId: string | null }> {
  const sent = await request("/send", decodeSent, 150_000, {
    ...item,
    ...choice,
  });
  return {
    environmentId: sent.environmentId,
    threadId: sent.thread.threadId ?? sent.thread.id ?? null,
  };
}

/** Uploads the image as a file, since React Native turns a binary fetch body into base64. */
export async function uploadImage(attachment: DraftComposerImageAttachment): Promise<string> {
  const stored = attachment.fileUri;
  const file = stored ? new File(stored) : new File(Paths.cache, `cx-share-${uuidv4()}`);
  try {
    if (!stored) {
      const dataUrl = attachment.dataUrl ?? attachment.previewUri;
      file.create();
      await file.write(dataUrl.slice(dataUrl.indexOf(",") + 1), { encoding: "base64" });
    }
    const result = await file.upload(`${forkInboxUrl()}/upload`, {
      httpMethod: "POST",
      uploadType: UploadType.BINARY_CONTENT,
      headers: { "Content-Type": attachment.mimeType },
    });
    if (result.status !== 200) throw new InboxRefusedError({ message: `HTTP ${result.status}` });
    return decodeUploaded(JSON.parse(result.body)).image;
  } finally {
    if (!stored && file.exists) file.delete();
  }
}
